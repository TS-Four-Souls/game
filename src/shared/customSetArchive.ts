/**
 * Reads and writes a `.fscards` archive (CUSTOM_CARDS_PLAN.md §1): a zip holding
 *   manifest.json
 *   images/<cardId>/<lang>.<png|jpg|webp>
 * The server reads uploads with it, the card maker reads the files it opens: the same checks on both sides.
 * Sizes are checked before anything is inflated, and fflate inflates a file into a buffer of its declared size, never
 * more, so a "zip bomb" is refused. Only these names are read: nothing is ever written to disk or run.
 *
 * Shared between the game server and the client, like api.ts: keep the copy in front-astro/src/shared/ identical.
 * It must only depend on fflate and customCards.ts (and api.ts's types). Its messages are customIssues (customCards.ts).
 */
import { unzipSync, zipSync } from "fflate";
import type { SerializedTranslation } from "./api";
import {
  CUSTOM_CARD_LIMITS,
  customIssue,
  validateCustomSetManifest,
  type CustomLanguage,
  type CustomSetIssue,
  type CustomSetManifest,
} from "./customCards";

const L = CUSTOM_CARD_LIMITS;
/** Images are already compressed: inflated content can't be much bigger than the archive. */
const MAX_INFLATED_BYTES = L.setFileMaxBytes * 2;
const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
const MAX_ENTRIES = L.cardsPerSet * 4 + 1;
const IMAGE_PATH = /^images\/([a-z0-9_]{1,40})\/(en|fr|es|pt)\.(png|jpg|jpeg|webp)$/;

export interface ArchiveImage {
  cardId: string;
  lang: CustomLanguage;
  bytes: Uint8Array;
}

export type ReadArchiveResult =
  | { success: true; manifest: CustomSetManifest; images: ArchiveImage[] }
  | { success: false; issues: CustomSetIssue[] };

const fail = (message: SerializedTranslation, path = "archive"): { success: false; issues: CustomSetIssue[] } => ({ success: false, issues: [{ path, message }] });
const MB = 1024 * 1024;

/** An archive that can't be written (writeCustomSetArchive): `issue` says why, as a message. */
export class CustomSetArchiveError extends Error {
  constructor(readonly issue: SerializedTranslation) {
    super(issue.key);
    this.name = "CustomSetArchiveError";
  }
}

type Unzipped = { success: true; files: Record<string, Uint8Array>; json: unknown; issues: CustomSetIssue[] } | { success: false; issues: CustomSetIssue[] };

/** The archive's files, read within the limits, and its manifest's JSON (not checked yet). */
function unzipChecked(archive: Uint8Array): Unzipped {
  if (archive.byteLength > L.setFileMaxBytes)
    return fail(customIssue("customIssues.file.tooLarge", { max: L.setFileMaxBytes / MB }));

  const issues: CustomSetIssue[] = [];
  let entries = 0;
  let inflated = 0;
  let files: Record<string, Uint8Array>;
  /** Why the filter stopped reading the archive. */
  let refused: SerializedTranslation | undefined;
  const refuse = (message: SerializedTranslation): never => {
    refused = message;
    throw new Error(message.key);
  };
  try {
    files = unzipSync(archive, {
      filter(file) {
        if (file.name.endsWith("/")) return false; // folders
        entries++;
        inflated += file.originalSize;
        if (entries > MAX_ENTRIES) refuse(customIssue("customIssues.archive.tooManyFiles", { max: MAX_ENTRIES }));
        if (inflated > MAX_INFLATED_BYTES) refuse(customIssue("customIssues.archive.tooLargeUncompressed"));
        if (file.name === "manifest.json") {
          if (file.originalSize > MAX_MANIFEST_BYTES) refuse(customIssue("customIssues.archive.manifestTooLarge"));
          return true;
        }
        if (!IMAGE_PATH.test(file.name)) {
          issues.push({ path: file.name, message: customIssue("customIssues.archive.unexpectedFile") });
          return false;
        }
        if (file.originalSize > L.image.maxBytes) {
          issues.push({ path: file.name, message: customIssue("customIssues.archive.imageTooLarge", { max: L.image.maxBytes / MB }) });
          return false;
        }
        return true;
      },
    });
  } catch (error) {
    if (refused) return fail(refused);
    // fflate's own error, in English, but for a file that isn't a zip at all.
    return fail(error instanceof Error && !error.message.includes("invalid zip") ? customIssue("customIssues.archive.unreadable", { error: error.message }) : customIssue("customIssues.archive.invalid"));
  }
  // Sizes in the zip headers are declared by the archive itself: check what was really inflated.
  const real = Object.values(files).reduce((total, bytes) => total + bytes.byteLength, 0);
  if (real > MAX_INFLATED_BYTES) return fail(customIssue("customIssues.archive.tooLargeUncompressed"));

  const manifestBytes = files["manifest.json"];
  if (manifestBytes === undefined) return fail(customIssue("customIssues.archive.manifestMissing"));
  try {
    return { success: true, files, json: JSON.parse(new TextDecoder().decode(manifestBytes)), issues };
  } catch {
    return fail(customIssue("customIssues.archive.manifestNotJson"), "manifest.json");
  }
}

/** Exactly one image per card and declared language. */
function archiveImages(files: Record<string, Uint8Array>, manifest: CustomSetManifest): { images: ArchiveImage[]; issues: CustomSetIssue[] } {
  const issues: CustomSetIssue[] = [];
  const images: ArchiveImage[] = [];
  const seen = new Set<string>();
  const cardIds = new Set(manifest.cards.map((c) => c.id));
  for (const [name, bytes] of Object.entries(files)) {
    const match = IMAGE_PATH.exec(name);
    if (!match) continue;
    const [, cardId, lang] = match as unknown as [string, string, CustomLanguage];
    const key = `${cardId}/${lang}`;
    if (!cardIds.has(cardId)) issues.push({ path: name, message: customIssue("customIssues.archive.noSuchCard", { cardId }) });
    else if (!manifest.languages.includes(lang)) issues.push({ cardId, path: name, message: customIssue("customIssues.archive.undeclaredLanguage", { lang }) });
    else if (seen.has(key)) issues.push({ cardId, path: name, message: customIssue("customIssues.archive.twoImages", { lang }) });
    else {
      seen.add(key);
      images.push({ cardId, lang, bytes });
    }
  }
  for (const card of manifest.cards)
    for (const lang of manifest.languages)
      if (!seen.has(`${card.id}/${lang}`) && !issues.some((i) => i.path.startsWith(`images/${card.id}/${lang}.`)))
        issues.push({ cardId: card.id, path: `images/${card.id}/${lang}`, message: customIssue("customIssues.archive.missingImage", { lang }) });
  return { images, issues };
}

/** Reads an archive to upload: anything wrong refuses it. */
export function readCustomSetArchive(archive: Uint8Array): ReadArchiveResult {
  const read = unzipChecked(archive);
  if (!read.success) return read;
  const validated = validateCustomSetManifest(read.json);
  if (!validated.success) return { success: false, issues: [...read.issues, ...validated.issues] };
  const { images, issues } = archiveImages(read.files, validated.manifest);
  const all = [...read.issues, ...issues];
  return all.length === 0 ? { success: true, manifest: validated.manifest, images } : { success: false, issues: all };
}

export type EditableArchiveResult =
  /** `manifest` is the file's JSON, checked only if `issues` is empty: the card maker shows the issues to fix. */
  | { success: true; manifest: unknown; images: ArchiveImage[]; issues: CustomSetIssue[] }
  | { success: false; issues: CustomSetIssue[] };

/**
 * Reads an archive to edit it in the card maker: the same limits, but a set with errors (an older one without number
 * boxes, say) is opened with its issues, so they can be fixed. Its images are read by their names alone.
 */
export function readCustomSetArchiveForEditing(archive: Uint8Array): EditableArchiveResult {
  const read = unzipChecked(archive);
  if (!read.success) return read;
  const validated = validateCustomSetManifest(read.json);
  if (validated.success) {
    const { images, issues } = archiveImages(read.files, validated.manifest);
    return { success: true, manifest: validated.manifest, images, issues: [...read.issues, ...issues] };
  }
  const images: ArchiveImage[] = [];
  for (const [name, bytes] of Object.entries(read.files)) {
    const match = IMAGE_PATH.exec(name);
    if (match && !images.some((i) => i.cardId === match[1] && i.lang === match[2]))
      images.push({ cardId: match[1]!, lang: match[2] as CustomLanguage, bytes });
  }
  return { success: true, manifest: read.json, images, issues: [...read.issues, ...validated.issues] };
}

/** The image formats an archive holds, by the extension of their name. */
export type ArchiveImageExtension = "png" | "jpg" | "jpeg" | "webp";

/** What a file's first bytes say it is: an image is named by its real format, whatever its file was called. */
export function imageExtension(bytes: Uint8Array): ArchiveImageExtension | undefined {
  const starts = (...b: number[]) => b.every((v, i) => bytes[i] === v);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "png";
  if (starts(0xff, 0xd8, 0xff)) return "jpg";
  // RIFF....WEBP
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "webp";
  return undefined;
}

/**
 * Writes a `.fscards` archive: the manifest, and each image under its card and language, named by its real format.
 * Images are stored as they are (already compressed); the manifest is deflated. The archive is read back with the
 * checks above, so a set that is written can be opened and uploaded. Throws a CustomSetArchiveError for an image that is
 * not a PNG, JPEG or WebP image.
 */
export function writeCustomSetArchive(manifest: CustomSetManifest, images: readonly ArchiveImage[]): Uint8Array {
  const files: Record<string, [Uint8Array, { level: 0 | 6 }]> = {
    "manifest.json": [new TextEncoder().encode(JSON.stringify(manifest, null, 2)), { level: 6 }],
  };
  for (const image of images) {
    const extension = imageExtension(image.bytes);
    if (extension === undefined) throw new CustomSetArchiveError(customIssue("customIssues.archive.notAnImage", { cardId: image.cardId, lang: image.lang }));
    files[`images/${image.cardId}/${image.lang}.${extension}`] = [image.bytes, { level: 0 }];
  }
  return zipSync(files);
}
