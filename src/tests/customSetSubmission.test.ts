import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test";
import { Database } from "bun:sqlite";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { archive, cardImage, characterCards, lootCard, manifest } from "./customSetFixtures";

// Keep the real sqlite DB untouched.
mock.module("@/utils/db", () => ({
  insertReport: () => {},
  updateReportStatus: () => {},
  getAdminMessages: () => [],
  getAdminMessageById: () => null,
  updateReportReply: () => {},
  insertGameRecord: () => {},
  getOpenGameRecord: () => null,
  recordGameEndReached: () => {},
  finalizeGameRecord: () => {},
  getHourlyGameStats: () => [],
}));

const { createSubmissionStore, resetSubmissionRateLimits, submitCustomSet, useSubmissionStore, SUBMISSIONS_PER_HOUR_TOTAL } = await import(
  "@/network/customSetSubmissions"
);
const { handleCustomSetRequest } = await import("@/network/customSetHttp");
const { registerAdminSocket } = await import("@/network/admins");
const { enterAdminStep } = await import("@/network/adminStep");
const { customSetPaths, CUSTOM_CARD_LIMITS } = await import("@/shared/customCards");
const { validateCustomSet } = await import("@/models/customSets");
const { mergeJsonText, planCustomSetImport, readDataRepo, writeImportToDataRepo, writeImportToFolder, DATA_LANGUAGES } = await import(
  "@/models/customSetImport"
);

process.env.FRONT_API_KEY = "test-key";

const temp = mkdtempSync(join(tmpdir(), "fos-submissions-"));
afterAll(() => {
  useSubmissionStore(undefined);
  rmSync(temp, { recursive: true, force: true });
});

let storeCounter = 0;
/** A store in memory, with its files in a folder of its own: never the server's db/db.sqlite. */
function memoryStore() {
  const dir = join(temp, `store-${++storeCounter}`);
  const store = createSubmissionStore(new Database(":memory:"), dir);
  useSubmissionStore(store);
  return { store, dir };
}

const form = (extra: Partial<{ message: string; email: string; consent: boolean }> = {}) => ({
  message: "My first set: cards and art by me.",
  email: "",
  consent: true,
  ...extra,
});

let addressCounter = 0;
const address = () => `10.0.0.${++addressCounter}`;

const goodSet = () => archive(manifest("goodset", [lootCard("zap"), ...characterCards()]));

beforeEach(() => resetSubmissionRateLimits());

describe("Custom set submissions", () => {
  it("keeps a valid set, its file and its details", async () => {
    const { store, dir } = memoryStore();
    const file = await goodSet();
    const response = await submitCustomSet(file, form({ email: " me@example.com " }), address(), store);
    expect(response).toEqual({ status: 200, id: 1 });
    const [entry] = store.list();
    expect(entry).toMatchObject({ id: 1, setId: "goodset", setName: "Set goodset", cardCount: 3, languages: ["en"], email: "me@example.com", status: "new", bytes: file.byteLength });
    // The file is named by its id alone.
    expect(readdirSync(dir)).toEqual(["1.fscards"]);
    expect(store.file(1)?.bytes).toEqual(file);
    expect(store.setStatus(1, "reviewed")).toBe(true);
    expect(store.setStatus(99, "reviewed")).toBe(false);
    expect(store.list()[0]!.status).toBe("reviewed");
    expect(store.storedBytes()).toBe(file.byteLength);
  });

  it("needs consent, a message, and a valid email if one is given", async () => {
    const { store } = memoryStore();
    const file = await goodSet();
    expect((await submitCustomSet(file, form({ consent: false }), address(), store)).status).toBe(400);
    expect((await submitCustomSet(file, form({ message: "   " }), address(), store)).status).toBe(400);
    expect((await submitCustomSet(file, form({ message: "x".repeat(CUSTOM_CARD_LIMITS.submission.messageLength + 1) }), address(), store)).status).toBe(400);
    expect((await submitCustomSet(file, form({ email: "not an email" }), address(), store)).status).toBe(400);
    expect(store.list()).toHaveLength(0);
  });

  it("refuses a set with errors, with its issues", async () => {
    const { store } = memoryStore();
    const bad = await archive(manifest("badset", [lootCard("zap", { effectOutcome: ["Summon a dragon."] })]));
    const response = await submitCustomSet(bad, form(), address(), store);
    expect(response.status).toBe(400);
    expect("issues" in response && response.issues!.length).toBeGreaterThan(0);
    const badImage = await archive(manifest("badimage", [lootCard("zap")]), { "images/zap/en.png": await cardImage("landscape") });
    const imageResponse = await submitCustomSet(badImage, form(), address(), store);
    expect(imageResponse.status).toBe(400);
    expect("issues" in imageResponse && imageResponse.issues![0]!.path).toBe("images/zap/en");
    expect(store.list()).toHaveLength(0);
  });

  it("refuses the same set twice, even zipped again", async () => {
    const { store } = memoryStore();
    expect((await submitCustomSet(await goodSet(), form(), address(), store)).status).toBe(200);
    expect((await submitCustomSet(await goodSet(), form({ message: "again" }), address(), store)).status).toBe(409);
    // Another image is another set.
    const other = await archive(manifest("goodset", [lootCard("zap"), ...characterCards()]), { "images/zap/en.png": await cardImage("portrait", 800) });
    expect((await submitCustomSet(other, form(), address(), store)).status).toBe(200);
  });

  it("limits submissions by address and in all, and the stored bytes", async () => {
    const { store } = memoryStore();
    const one = address();
    const sets = await Promise.all([1, 2, 3, 4].map((i) => archive(manifest(`limit${i}`, [lootCard("zap")]))));
    for (const set of sets.slice(0, 3)) expect((await submitCustomSet(set, form(), one, store)).status).toBe(200);
    expect((await submitCustomSet(sets[3]!, form(), one, store)).status).toBe(429);
    // An hour later, it can again.
    expect((await submitCustomSet(sets[3]!, form(), one, store, Date.now() + 61 * 60_000)).status).toBe(200);

    resetSubmissionRateLimits();
    const many = await Promise.all(Array.from({ length: SUBMISSIONS_PER_HOUR_TOTAL + 1 }, (_, i) => archive(manifest(`manyset${i}`, [lootCard("zap")]))));
    const statuses: number[] = [];
    for (const set of many) statuses.push((await submitCustomSet(set, form(), address(), store)).status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(SUBMISSIONS_PER_HOUR_TOTAL);
    expect(statuses.at(-1)).toBe(429);

    resetSubmissionRateLimits();
    // A set that would take the stored files past the limit is refused, with a message that sends the sender to Discord
    // (customIssues.submit.serverFull); one that just fits is kept.
    const fullSet = await archive(manifest("fullset", [lootCard("zap")]));
    const stored = store.list().length;
    const almostFull = { ...store, storedBytes: () => CUSTOM_CARD_LIMITS.submission.storedBytesTotal - fullSet.byteLength + 1 };
    const refused = await submitCustomSet(fullSet, form(), address(), almostFull);
    expect(refused.status).toBe(503);
    expect(JSON.stringify(refused)).toContain("customIssues.submit.serverFull");
    expect(store.list()).toHaveLength(stored);
    const justFits = { ...store, storedBytes: () => CUSTOM_CARD_LIMITS.submission.storedBytesTotal - fullSet.byteLength };
    expect((await submitCustomSet(fullSet, form(), address(), justFits)).status).toBe(200);
  });

  it("counts a submission as it begins: sent at once from an address, 3 are kept and the 4th refused", async () => {
    const { store } = memoryStore();
    const one = address();
    const sets = await Promise.all([1, 2, 3, 4].map((i) => archive(manifest(`atonce${i}`, [lootCard("zap")]))));
    // All sent before the first is checked (each waits in the upload queue): each counts already.
    const statuses = await Promise.all(sets.map((set) => submitCustomSet(set, form(), one, store).then((r) => r.status)));
    expect(statuses.toSorted()).toEqual([200, 200, 200, 429]);
    expect(store.list()).toHaveLength(3);
  });

  it("gives back a submission that isn't kept: refused ones don't count", async () => {
    const { store } = memoryStore();
    const one = address();
    const badImage = await archive(manifest("badimage", [lootCard("zap")]), { "images/zap/en.png": await cardImage("landscape") });
    for (let i = 0; i < 4; i++) expect((await submitCustomSet(badImage, form(), one, store)).status).toBe(400);
    const sets = await Promise.all([1, 2, 3].map((i) => archive(manifest(`after${i}`, [lootCard("zap")]))));
    for (const set of sets) expect((await submitCustomSet(set, form(), one, store)).status).toBe(200);
  });
});

class FakeSocket {
  static count = 0;
  id = `admin-sock-${++FakeSocket.count}`;
  listeners = new Map<string, ((...args: any[]) => any)[]>();
  emitted: { event: string; args: any[] }[] = [];
  on(event: string, fn: (...args: any[]) => any) {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), fn]);
    return this;
  }
  once(event: string, fn: (...args: any[]) => any) {
    return this.on(event, fn);
  }
  emit(event: string, ...args: any[]) {
    this.emitted.push({ event, args });
    return true;
  }
  call(event: string, ...args: any[]): Promise<any> {
    const list = this.listeners.get(event) ?? [];
    return new Promise((resolve) => list.forEach((fn) => fn(...args, resolve)));
  }
  lastAdmin(): any {
    return this.emitted.filter((e) => e.event === "on:admin:changed").at(-1)?.args[0];
  }
}

function postForm(fields: Record<string, string | Blob>, apiKey = "test-key", ip = address()): Promise<Response> {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.append(k, v);
  return handleCustomSetRequest(
    new Request(`http://server${customSetPaths.submit}`, { method: "POST", body, headers: { "x-api-key": apiKey } }),
    () => ip,
  ) as Promise<Response>;
}

const getFile = (id: number, socketId?: string): Promise<Response> =>
  Promise.resolve(
    handleCustomSetRequest(new Request(`http://server${customSetPaths.submission(id)}`, { headers: socketId ? { "x-socket-id": socketId } : {} }))!,
  );

describe("Custom set submissions over HTTP and in the admin page", () => {
  it("takes a form, tells the admins, and gives the file to admins only", async () => {
    memoryStore();
    const admin = new FakeSocket();
    enterAdminStep(admin as any);
    expect(admin.lastAdmin().submissions).toEqual([]);
    const file = await goodSet();

    expect((await postForm({ file: new Blob([file]), message: "hi", consent: "yes" }, "wrong")).status).toBe(403);
    expect((await postForm({ message: "hi", consent: "yes" })).status).toBe(400);
    expect((await postForm({ file: new Blob([file]), message: "hi" })).status).toBe(400);

    const response = await postForm({ file: new Blob([file]), message: "My set", email: "", consent: "yes" });
    expect(response.status).toBe(200);
    const { id } = (await response.json()) as { id: number };
    expect(admin.lastAdmin().submissions).toMatchObject([{ id, setId: "goodset", message: "My set", email: null }]);

    expect((await getFile(id)).status).toBe(403);
    expect((await getFile(id, "someone")).status).toBe(403);
    const download = await getFile(id, admin.id);
    expect(download.status).toBe(200);
    expect(download.headers.get("content-disposition")).toContain(`goodset-${id}.fscards`);
    expect(Buffer.from(await download.arrayBuffer()).equals(Buffer.from(file))).toBe(true);
    expect((await getFile(id + 50, admin.id)).status).toBe(404);

    // Once disconnected, the socket id downloads nothing.
    const other = new FakeSocket();
    registerAdminSocket(other as any);
    expect((await getFile(id, other.id)).status).toBe(200);
    other.listeners.get("disconnect")!.forEach((fn) => fn());
    expect((await getFile(id, other.id)).status).toBe(403);
  });

  it("changes a submission's status", async () => {
    const { store } = memoryStore();
    await submitCustomSet(await goodSet(), form(), address(), store);
    const admin = new FakeSocket();
    enterAdminStep(admin as any);
    expect(await admin.call("adminChangeSubmissionStatus", { id: 1, status: "imported" })).toEqual({ status: 200 });
    expect(admin.lastAdmin().submissions[0].status).toBe("imported");
    expect((await admin.call("adminChangeSubmissionStatus", { id: 7, status: "imported" })).status).toBe(400);
    expect((await admin.call("adminChangeSubmissionStatus", { id: 1, status: "lost" })).status).toBe(400);
  });
});

/* Import */

const importSet = async (files: Record<string, Uint8Array | null> = {}, extra: Record<string, unknown> = {}) =>
  archive(
    manifest(
      "myset1",
      [
        lootCard("zap", { count: 3, i18n: { en: { name: "Zap", quote: "Bzz" }, fr: { name: "Zip", quote: "Bzz fr" } }, boxes: { en: [{ top: 0.62, bottom: 0.07, left: 0.09, right: 0.08 }], fr: [{ top: 0.63, bottom: 0.07, left: 0.09, right: 0.08 }] } }),
        ...characterCards().map((c) => ({ ...c, i18n: { ...c.i18n, fr: { name: `${c.i18n.en.name} fr` } }, boxes: { ...c.boxes, fr: c.boxes.en } })),
      ],
      { languages: ["en", "fr"], author: "Someone", ...extra },
    ),
    files,
  );

describe("Importing a submitted set into the data repo", () => {
  it("makes the official files of every card, in every language", async () => {
    const result = await planCustomSetImport(await importSet({ "images/relic/en.png": await cardImage("portrait", 700) }), { origin: "zz", existingSlugs: new Set(["b2-isaac"]) });
    if (!result.success) throw new Error(result.errors.join("\n"));
    const { plan } = result;
    expect(plan.cards.map((c) => c.slug)).toEqual(["zz-zap", "zz-hero", "zz-relic"]);
    const [zap, hero, relic] = plan.cards.map((c) => c.json);
    expect(zap).toMatchObject({ type: "loot", slug: "zz-zap", origin: "zz", name: "Zap", quote: "Bzz", defaultCount: 3, minimumPlayers: 1 });
    expect(Object.keys(zap!).slice(0, 4)).toEqual(["type", "slug", "origin", "name"]);
    expect(hero).toMatchObject({ type: "character", stats: { healthPoints: 2, attackPoints: 1 }, eternalCard: { type: "eternal", origin: "zz", slug: "zz-relic" } });
    expect("defaultCount" in relic!).toBe(false);

    // Every card has a 962×1312 PNG in each of the data repo's languages.
    expect(plan.images).toHaveLength(3 * DATA_LANGUAGES.length);
    for (const image of plan.images) {
      const meta = await sharp(Buffer.from(image.png)).metadata();
      expect([meta.format, meta.width, meta.height]).toEqual(["png", 962, 1312]);
    }
    // Languages the set doesn't have get the English image, boxes and name; es and pt are translated in bulk.
    const en = plan.images.find((i) => i.slug === "zz-zap" && i.lang === "en")!.png;
    expect(plan.images.find((i) => i.slug === "zz-zap" && i.lang === "es")!.png).toEqual(en);
    expect(plan.boxes.fr["zz-zap"]![0]!.top).toBe(0.63);
    expect(plan.boxes.pt["zz-zap"]![0]!.top).toBe(0.62);
    expect(plan.numberBoxes.en["zz-zap"]).toHaveLength(1);
    expect(plan.numberBoxes.en["zz-relic"]).toEqual([{ top: 0.7, bottom: 0.25, left: 0.5, right: 0.4, type: "effect", value: 1 }]);
    expect(plan.cardNames.en).toEqual({ "zz-zap": "Zap", "zz-hero": "Custom hero", "zz-relic": "Custom relic" });
    expect(plan.cardNames.fr["zz-zap"]).toBe("Zip");
    expect(plan.cardNames.es).toEqual({});

    expect(plan.manual.join()).toContain('"zz" is a new origin');
    const warnings = plan.warnings.join("\n");
    expect(warnings).toContain("The set has no es, pt version: those languages get its main language's (en) image");
    // The character's box starts at 0.62, above its stats.
    expect(warnings).toContain("zz-hero (en, fr, es, pt): the first box starts above 0.66");
    expect(warnings).toContain("enlarged (they may look blurry): zz-relic");
    expect(warnings).toContain("zz-zap: the data repo keeps one quote, in the set's main language (en)");
  });

  it("takes a set without English: its main language stands in for the languages it lacks", async () => {
    const box = { top: 0.62, bottom: 0.07, left: 0.09, right: 0.08 };
    const french = manifest("frset1", [lootCard("zap", { boxes: { fr: [box] }, i18n: { fr: { name: "Zip", quote: "Bzz" } } })], { languages: ["fr"] });
    // In a room, the engine names it in French.
    const validated = validateCustomSet(french as never);
    expect(validated.success && validated.cards[0]!.name).toBe("Zip");
    const result = await planCustomSetImport(await archive(french), { origin: "zz" });
    if (!result.success) throw new Error(result.errors.join("\n"));
    const { plan } = result;
    expect(plan.cards[0]!.json).toMatchObject({ name: "Zip", quote: "Bzz" });
    expect([plan.cardNames.en["zz-zap"], plan.cardNames.fr["zz-zap"], plan.cardNames.es["zz-zap"]]).toEqual(["Zip", "Zip", undefined]);
    const image = (lang: string) => plan.images.find((i) => i.lang === lang)!.png;
    expect(image("en")).toEqual(image("fr"));
    expect(plan.boxes.en["zz-zap"]).toEqual([box]);
    expect(plan.warnings.join("\n")).toContain("The set's main language is fr");
    expect(plan.warnings.join("\n")).toContain('zz-zap: no en name, the fr one ("Zip") is used');
  });

  it("refuses a slug the data repo has, a bad origin, and a set with errors", async () => {
    const file = await importSet();
    const taken = await planCustomSetImport(file, { origin: "b2", existingSlugs: new Set(["b2-hero"]), knownOrigins: ["b2"] });
    expect(taken.success === false && taken.errors.join()).toContain("b2-hero: the data repo already has a card with this slug");
    for (const origin of ["", "B2", "a-b", "custom", "toolongorigin"]) expect((await planCustomSetImport(file, { origin })).success).toBe(false);
    const bad = await planCustomSetImport(await archive(manifest("badset", [lootCard("zap", { effectOutcome: ["Summon a dragon."] })])), { origin: "zz" });
    expect(bad.success).toBe(false);
    const known = await planCustomSetImport(file, { origin: "b2", knownOrigins: ["b2"] });
    expect(known.success && known.plan.manual).toEqual([]);
  });

  it("adds entries to a hand-written JSON file without touching the rest", () => {
    const text = '{\n  "a": [\n    {\n      "top":0.5,"left":0.1\n    }\n  ],\n  "b": [],  \n  "cardNames": {\n    "x": "X"\n  }\n}';
    const merged = mergeJsonText(text, { c: [{ top: 0.7 }] });
    expect(merged.startsWith(text.slice(0, text.lastIndexOf("}")).trimEnd())).toBe(true);
    expect(JSON.parse(merged).c).toEqual([{ top: 0.7 }]);
    expect(merged).toContain('\n  "c": [\n    {\n      "top": 0.7\n    }\n  ]\n}');
    const names = mergeJsonText(text, { y: "Y" }, "cardNames");
    expect(names).toContain('"x": "X",\n    "y": "Y"\n  }\n}');
    expect(mergeJsonText("{}", { a: 1 })).toBe('{\n  "a": 1\n}');
    expect(() => mergeJsonText(text, { a: 1 })).toThrow("already there");
  });

  /** A small data repo: its files written as the real one's, partly by hand. */
  function miniDataRepo(): string {
    const dir = mkdtempSync(join(temp, "data-"));
    mkdirSync(join(dir, "json"));
    writeFileSync(join(dir, "json", "b2-isaac.json"), "{}");
    writeFileSync(join(dir, "types.ts"), 'export enum CardOrigin {\n  BaseGameV2 = "b2",\n  PlusV2 = "fsp2",\n}\n');
    for (const lang of DATA_LANGUAGES) {
      mkdirSync(join(dir, "images", "front", lang), { recursive: true });
      for (const folder of ["boxes", "number-boxes", "translations"]) mkdirSync(join(dir, folder), { recursive: true });
      writeFileSync(join(dir, "boxes", `${lang}.json`), '{\n  "b2-isaac": [\n    {\n      "top":0.7,"left":0.1,"right":0.1,"bottom":0.1\n    }\n  ]\n}');
      writeFileSync(join(dir, "number-boxes", `${lang}.json`), "{\n  \"b2-isaac\": []\n}");
      writeFileSync(join(dir, "translations", `${lang}.json`), `{\n  "common": { "ok": "OK" },\n  "cardNames": {\n    "b2-isaac": "Isaac"\n  },\n  "tags": {}\n}\n`);
    }
    return dir;
  }

  it("adds the cards to a data repo checkout, or writes them in a folder", async () => {
    const data = miniDataRepo();
    const repo = readDataRepo(data);
    expect(repo.knownOrigins).toEqual(["b2", "fsp2"]);
    expect([...repo.existingSlugs]).toEqual(["b2-isaac"]);
    const result = await planCustomSetImport(await importSet(), { origin: "fsp2", ...repo });
    if (!result.success) throw new Error(result.errors.join("\n"));
    const before = readFileSync(join(data, "translations", "fr.json"), "utf8");

    const written = writeImportToDataRepo(result.plan, data);
    expect(written).toContain("json/fsp2-zap.json");
    expect(written).toContain("images/front/pt/fsp2-relic.png");
    const card = readFileSync(join(data, "json", "fsp2-zap.json"), "utf8");
    expect(card.startsWith('{\n  "type": "loot",\n  "slug": "fsp2-zap"')).toBe(true);
    expect(card.endsWith("}")).toBe(true);
    const fr = readFileSync(join(data, "translations", "fr.json"), "utf8");
    expect(JSON.parse(fr).cardNames).toEqual({ "b2-isaac": "Isaac", "fsp2-zap": "Zip", "fsp2-hero": "Custom hero fr", "fsp2-relic": "Custom relic fr" });
    // The rest of the file is as it was, its newline at the end included.
    expect(fr.endsWith('  },\n  "tags": {}\n}\n')).toBe(true);
    expect(fr.slice(0, before.indexOf('"Isaac"') + 7)).toBe(before.slice(0, before.indexOf('"Isaac"') + 7));
    // Bulk-translated languages without a name get none: the site shows the English one.
    expect(JSON.parse(readFileSync(join(data, "translations", "es.json"), "utf8")).cardNames).toEqual({ "b2-isaac": "Isaac" });
    expect(Object.keys(JSON.parse(readFileSync(join(data, "boxes", "es.json"), "utf8")))).toEqual(["b2-isaac", "fsp2-zap", "fsp2-hero", "fsp2-relic"]);

    // Once there, the same cards can't be added again, and nothing is written.
    const again = await planCustomSetImport(await importSet(), { origin: "fsp2", ...readDataRepo(data) });
    expect(again.success).toBe(false);
    expect(() => writeImportToDataRepo(result.plan, data)).toThrow("already exists");
    expect(readFileSync(join(data, "translations", "fr.json"), "utf8")).toBe(fr);

    const out = join(temp, "out-1");
    const files = writeImportToFolder(result.plan, out);
    expect(files).toContain("IMPORT.md");
    expect(files).toContain("translations/fr.cardNames.json");
    const notes = readFileSync(join(out, "IMPORT.md"), "utf8");
    expect(notes).toContain('# Import of "Set myset1" by Someone');
    expect(notes).toContain("| Zap | `fsp2-zap` | loot | 3 |");
    expect(() => writeImportToFolder(result.plan, out)).toThrow("not empty");
  });

  /** The real data repo's shared files, copied: they are merged in the copy, never in the repo. */
  const realData = (() => {
    try {
      return join(realpathSync(join(process.cwd(), "data", "cards")), "..");
    } catch {
      return undefined;
    }
  })();
  it.skipIf(realData === undefined || !existsSync(join(realData ?? "", "boxes", "en.json")))("merges into copies of the real data repo's files", async () => {
    const copy = mkdtempSync(join(temp, "real-"));
    mkdirSync(join(copy, "json"));
    for (const folder of ["boxes", "number-boxes", "translations"]) cpSync(join(realData!, folder), join(copy, folder), { recursive: true });
    cpSync(join(realData!, "types.ts"), join(copy, "types.ts"));
    const result = await planCustomSetImport(await importSet(), { origin: "b2", ...readDataRepo(copy) });
    if (!result.success) throw new Error(result.errors.join("\n"));
    const originals = Object.fromEntries(
      DATA_LANGUAGES.flatMap((l) => ["boxes", "number-boxes", "translations"].map((f) => [`${f}/${l}.json`, readFileSync(join(copy, f, `${l}.json`), "utf8")])),
    );
    writeImportToDataRepo(result.plan, copy);
    for (const [path, text] of Object.entries(originals)) {
      const merged = readFileSync(join(copy, path), "utf8");
      const old = JSON.parse(text);
      const now = JSON.parse(merged);
      const target = path.startsWith("translations") ? now.cardNames : now;
      for (const card of result.plan.cards) if (path.startsWith("boxes")) expect(target[card.slug]).toBeDefined();
      if (path.startsWith("translations")) for (const card of result.plan.cards) delete now.cardNames[card.slug];
      else for (const card of result.plan.cards) delete now[card.slug];
      expect(now).toEqual(old);
      // Only lines were added: the file starts and ends as it did.
      expect(merged.endsWith("\n")).toBe(text.endsWith("\n"));
      // es and pt get no names (translated in bulk): their translations are unchanged.
      if (/translations\/(es|pt)/.test(path)) expect(merged).toBe(text);
      else expect(merged.length).toBeGreaterThan(text.length);
    }
  });
});
