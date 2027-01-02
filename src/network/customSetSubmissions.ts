/**
 * Custom sets sent from the card maker to be added to the official game (CUSTOM_CARDS_PLAN.md §10, M10).
 *
 * A submission is checked like an upload (archive, schema, engine, images: their headers only, nothing is
 * converted), then its file is kept on disk and its details in the database, for the admins to review. An admin
 * downloads it, and imports it into the data repo with scripts/importCustomSet.ts.
 */
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AdminCustomSetSubmission, CustomSetSubmissionStatus, SerializedTranslation } from "@/shared/api";
import { readCustomSetArchive } from "@/shared/customSetArchive";
import {
  CUSTOM_CARD_LIMITS,
  customCardOrientation,
  customIssue,
  type CustomSetIssue,
  type CustomSetManifest,
  type CustomSetSubmitResponse,
} from "@/shared/customCards";
import { checkCardImage } from "@/models/customSetImages";
import { customManifestHash, validateCustomSet } from "@/models/customSets";
import { inQueue } from "./customSets";
import { SlidingWindowLimiter } from "./rateLimit";

const L = CUSTOM_CARD_LIMITS.submission;

/* Store */

export interface NewSubmission {
  manifest: CustomSetManifest;
  message: string;
  email: string | null;
  contentHash: string;
  archive: Uint8Array;
}

export interface SubmissionStore {
  add(submission: NewSubmission, now?: Date): number;
  list(): AdminCustomSetSubmission[];
  /** The submitted archive, as it was sent. */
  file(id: number): { setId: string; bytes: Uint8Array } | undefined;
  setStatus(id: number, status: CustomSetSubmissionStatus): boolean;
  hasContent(contentHash: string): boolean;
  storedBytes(): number;
}

interface Row {
  id: number;
  created_at: string;
  set_id: string;
  set_name: string;
  author: string | null;
  card_count: number;
  languages: string;
  message: string;
  email: string | null;
  file: string;
  bytes: number;
  status: CustomSetSubmissionStatus;
}

const toSubmission = (row: Row): AdminCustomSetSubmission => ({
  id: row.id,
  createdAt: row.created_at,
  setId: row.set_id,
  setName: row.set_name,
  author: row.author,
  cardCount: row.card_count,
  languages: JSON.parse(row.languages) as string[],
  message: row.message,
  email: row.email,
  bytes: row.bytes,
  status: row.status,
});

/** A store in `db`, with the files in `dir`. Tests give an in-memory database and a temporary folder. */
export function createSubmissionStore(db: Database, dir: string): SubmissionStore {
  db.run(`
    CREATE TABLE IF NOT EXISTS custom_set_submissions(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      set_id TEXT NOT NULL,
      set_name TEXT NOT NULL,
      author TEXT,
      card_count INTEGER NOT NULL,
      languages TEXT NOT NULL,
      message TEXT NOT NULL,
      email TEXT,
      file TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      content_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'new'
    )`);
  db.run(`CREATE INDEX IF NOT EXISTS custom_set_submissions_content ON custom_set_submissions(content_hash)`);

  return {
    add({ manifest, message, email, contentHash, archive }, now = new Date()) {
      mkdirSync(dir, { recursive: true });
      // The file is named by its id: nothing the submitter wrote ends up in a path.
      const id = db.transaction(() => {
        db.run(
          `INSERT INTO custom_set_submissions(created_at, set_id, set_name, author, card_count, languages, message, email, file, bytes, content_hash)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)`,
          [
            now.toISOString(),
            manifest.id,
            manifest.name,
            manifest.author ?? null,
            manifest.cards.length,
            JSON.stringify(manifest.languages),
            message,
            email,
            archive.byteLength,
            contentHash,
          ],
        );
        const inserted = Number((db.prepare(`SELECT last_insert_rowid() AS id`).get() as { id: number }).id);
        const file = `${inserted}.fscards`;
        writeFileSync(join(dir, file), archive);
        db.run(`UPDATE custom_set_submissions SET file = ? WHERE id = ?`, [file, inserted]);
        return inserted;
      })();
      return id;
    },
    list() {
      return (db.prepare(`SELECT * FROM custom_set_submissions ORDER BY id DESC`).all() as Row[]).map(toSubmission);
    },
    file(id) {
      const row = db.prepare(`SELECT set_id, file FROM custom_set_submissions WHERE id = ?`).get(id) as Pick<Row, "set_id" | "file"> | null;
      if (!row || row.file === "") return undefined;
      try {
        return { setId: row.set_id, bytes: new Uint8Array(readFileSync(join(dir, row.file))) };
      } catch {
        return undefined;
      }
    },
    setStatus(id, status) {
      return db.run(`UPDATE custom_set_submissions SET status = ? WHERE id = ?`, [status, id]).changes > 0;
    },
    hasContent(contentHash) {
      return db.prepare(`SELECT 1 FROM custom_set_submissions WHERE content_hash = ?`).get(contentHash) !== null;
    },
    storedBytes() {
      return (db.prepare(`SELECT COALESCE(SUM(bytes), 0) AS total FROM custom_set_submissions`).get() as { total: number }).total;
    },
  };
}

let defaultStore: SubmissionStore | undefined;
/** The server's store: db/db.sqlite, files in db/custom-submissions. Opened on first use. */
export function submissionStore(): SubmissionStore {
  return (defaultStore ??= createSubmissionStore(new Database("db/db.sqlite", { create: true }), "db/custom-submissions"));
}

/** For tests: makes submissionStore() return this store (or the server's again, with undefined). */
export function useSubmissionStore(store: SubmissionStore | undefined): void {
  defaultStore = store;
}

/** Removes a store's files: tests only. */
export function removeSubmissionFiles(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

/* Rate limits */

const HOUR = 60 * 60_000;
/** More than that, from all addresses together, in an hour, is refused. */
export const SUBMISSIONS_PER_HOUR_TOTAL = 30;
/** Submissions of the last hour, by address, and from all addresses together (someone can send from many). */
const byAddress = new SlidingWindowLimiter(L.perAddressPerHour, HOUR);
const fromAll = new SlidingWindowLimiter(SUBMISSIONS_PER_HOUR_TOTAL, HOUR);
const ALL = "all";

/**
 * Counts a submission as it begins, or returns false when it is over a limit. Those still being checked count: several
 * sent at once can't all pass before the first is kept. One that isn't kept is given back (releaseSubmission).
 */
function takeSubmission(address: string, now: number): boolean {
  if (!byAddress.allows(address, now) || !fromAll.allows(ALL, now)) return false;
  byAddress.record(address, now);
  fromAll.record(ALL, now);
  return true;
}

function releaseSubmission(address: string, now: number): void {
  byAddress.release(address, now);
  fromAll.release(ALL, now);
}

/** For tests: forgets the submissions of the last hour. */
export function resetSubmissionRateLimits(): void {
  byAddress.clear();
  fromAll.clear();
}

/* Submit */

export interface SubmissionForm {
  message: string;
  email: string;
  consent: boolean;
}

type Failure = Extract<CustomSetSubmitResponse, { error: unknown }>;
const failure = (status: Failure["status"], error: SerializedTranslation, issues?: CustomSetIssue[]): Failure =>
  issues === undefined ? { status, error } : { status, error, issues };
const HAS_ERRORS = customIssue("customIssues.set.hasErrors");

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

/** The same content gives the same hash, whatever zip settings wrote the archive. */
function contentHash(manifest: CustomSetManifest, images: readonly { cardId: string; lang: string; bytes: Uint8Array }[]): string {
  const hash = createHash("sha256").update(customManifestHash(manifest));
  for (const image of [...images].sort((a, b) => `${a.cardId}/${a.lang}`.localeCompare(`${b.cardId}/${b.lang}`)))
    hash.update(`\n${image.cardId}/${image.lang}:`).update(createHash("sha256").update(image.bytes).digest("hex"));
  return hash.digest("hex");
}

/** Checks a submitted set and keeps it for review. `address` is the sender's, for the rate limit. */
export async function submitCustomSet(
  archive: Uint8Array,
  form: SubmissionForm,
  address: string,
  store: SubmissionStore = submissionStore(),
  now = Date.now(),
): Promise<CustomSetSubmitResponse> {
  const message = form.message.trim();
  const email = form.email.trim();
  if (!form.consent) return failure(400, customIssue("customIssues.submit.consent"));
  if (message.length === 0) return failure(400, customIssue("customIssues.submit.messageRequired"));
  if (message.length > L.messageLength) return failure(400, customIssue("customIssues.submit.messageTooLong", { max: L.messageLength }));
  if (email !== "" && !EMAIL.test(email)) return failure(400, customIssue("customIssues.submit.invalidEmail"));
  if (archive.byteLength > CUSTOM_CARD_LIMITS.setFileMaxBytes)
    return failure(413, customIssue("customIssues.file.tooLarge", { max: CUSTOM_CARD_LIMITS.setFileMaxBytes / 1024 / 1024 }));
  if (!takeSubmission(address, now)) return failure(429, customIssue("customIssues.submit.tooMany"));

  // Only a submission kept counts: a refused one is given back.
  let kept = false;
  try {
    const checked = await inQueue(() => checkSubmission(archive));
    if (checked === "busy") return failure(503, customIssue("customIssues.server.busy"));
    if ("error" in checked) return checked;
    if (store.hasContent(checked.contentHash)) return failure(409, customIssue("customIssues.submit.alreadySent"));
    if (store.storedBytes() + archive.byteLength > L.storedBytesTotal) return failure(503, customIssue("customIssues.submit.serverFull"));

    const id = store.add({ manifest: checked.manifest, message, email: email === "" ? null : email, contentHash: checked.contentHash, archive }, new Date(now));
    kept = true;
    return { status: 200, id };
  } finally {
    if (!kept) releaseSubmission(address, now);
  }
}

async function checkSubmission(archive: Uint8Array): Promise<{ manifest: CustomSetManifest; contentHash: string } | Failure> {
  const read = readCustomSetArchive(archive);
  if (!read.success) return failure(400, HAS_ERRORS, read.issues);
  const validated = validateCustomSet(read.manifest);
  if (!validated.success) return failure(400, HAS_ERRORS, validated.issues);
  const issues: CustomSetIssue[] = [];
  for (const image of read.images) {
    const card = read.manifest.cards.find((c) => c.id === image.cardId)!;
    const result = await checkCardImage(image.bytes, customCardOrientation(card));
    if (!result.success) issues.push({ cardId: card.id, path: `images/${card.id}/${image.lang}`, message: result.error });
  }
  if (issues.length > 0) return failure(400, HAS_ERRORS, issues);
  return { manifest: read.manifest, contentHash: contentHash(read.manifest, read.images) };
}
