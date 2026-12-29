/**
 * Turns a submitted custom set into official cards: the files of the data repo (CUSTOM_CARDS_PLAN.md §10, M10).
 * Used by scripts/importCustomSet.ts.
 *
 *   json/<slug>.json                      the card, as the engine reads it (2 spaces, no newline at the end)
 *   images/front/<lang>/<slug>.png         962×1312 (1312×962 for a room), for every language of the data repo
 *   boxes/<lang>.json, number-boxes/<lang>.json, translations/<lang>.json (cardNames)
 *
 * A card's slug is `<origin>-<cardId>`. Languages the set doesn't declare get its main language's image, boxes and name
 * (its first language): the data repo has every card in every language. Everything is checked as the server checks an upload first.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readCustomSetArchive } from "@/shared/customSetArchive";
import {
  customCardOrientation,
  customMainLanguage,
  type CustomCard,
  type CustomLanguage,
  type CustomSetManifest,
} from "@/shared/customCards";
import { englishMessage } from "@/utils/englishMessages";
import { cardImageToOfficialPng } from "./customSetImages";
import { customCardToEngineJson, validateCustomSet } from "./customSets";

/** The languages of the data repo: every card has an image, boxes and a name in each. */
export const DATA_LANGUAGES = ["en", "fr", "es", "pt"] as const;
export type DataLanguage = (typeof DATA_LANGUAGES)[number];
/** Languages whose translations may lack keys (data/checks.ts: translated in bulk, English is shown meanwhile). */
const BULK_TRANSLATED: readonly DataLanguage[] = ["es", "pt"];
/** data/types.ts CardOrigin, when the data repo isn't given. */
export const DATA_ORIGINS = ["b2", "fsp2", "g2", "r", "box", "rwz"] as const;

type Box = CustomCard["boxes"][CustomLanguage] & {};
type NumberBoxes = NonNullable<CustomCard["numberBoxes"]>[CustomLanguage] & {};

export interface ImportOptions {
  /** The cards' set in the data repo: their slugs start with it (b2, fsp2, … or a new one). */
  origin: string;
  /** Slugs already in the data repo (json/). */
  existingSlugs?: ReadonlySet<string>;
  /** The data repo's origins (data/types.ts). */
  knownOrigins?: readonly string[];
}

export interface ImportPlan {
  manifest: CustomSetManifest;
  origin: string;
  /** Card files, in the set's order. */
  cards: { slug: string; cardId: string; json: Record<string, unknown> }[];
  images: { slug: string; lang: DataLanguage; png: Uint8Array }[];
  boxes: Record<DataLanguage, Record<string, Box>>;
  numberBoxes: Record<DataLanguage, Record<string, NumberBoxes>>;
  /** translations/<lang>.json cardNames. A bulk-translated language without a name gets none. */
  cardNames: Record<DataLanguage, Record<string, string>>;
  /** Fine to import, but worth a look. */
  warnings: string[];
  /** Changes to make by hand before the cards can be played (a new origin). */
  manual: string[];
}

export type ImportResult = { success: true; plan: ImportPlan } | { success: false; errors: string[] };

const ORIGIN = /^[a-z][a-z0-9]{0,9}$/;

const perLanguage = <T>(make: () => T): Record<DataLanguage, T> =>
  Object.fromEntries(DATA_LANGUAGES.map((l) => [l, make()])) as Record<DataLanguage, T>;

/** The language a card's image, boxes and name come from in `lang`: its own if the set declares it, else the set's main one. */
const sourceLanguage = (manifest: CustomSetManifest, lang: DataLanguage): CustomLanguage =>
  (manifest.languages as readonly string[]).includes(lang) ? lang : customMainLanguage(manifest.languages);

/** data/checks.ts reads the numbers of a card's abilities with this. */
function dataCheckNumbers(effectOutcome: readonly string[]): number[] {
  const circled: Record<string, number> = { "❶": 1, "❷": 2, "❸": 3, "❹": 4, "❺": 5, "❻": 6, "➀": 1, "➁": 2, "➂": 3, "➃": 4, "➄": 5, "➅": 6 };
  return effectOutcome.flatMap((e) => [...e.matchAll(/[0-9]+|[❶❷❸❹❺❻➀➁➂➃➄➅]/g)]).map((m) => circled[m[0]] ?? Number(m[0]));
}

/** The engine's card, with its official slug and origin, keys in the order of the official files. */
function officialCardJson(manifest: CustomSetManifest, card: CustomCard, origin: string): Record<string, unknown> {
  const engine = customCardToEngineJson(manifest.id, card, customMainLanguage(manifest.languages)) as unknown as Record<string, unknown>;
  const { defaultCount, ...rest } = engine;
  const json: Record<string, unknown> = { ...rest, slug: `${origin}-${card.id}`, origin };
  if (card.type === "character" && card.eternalCard !== undefined)
    json.eternalCard = { type: "eternal", origin, slug: `${origin}-${card.eternalCard}` };
  // A room's `guppy: false` is how the engine reads rooms; official rooms have it too.
  if (defaultCount !== undefined && defaultCount !== 1) json.defaultCount = defaultCount;
  const order = ["type", "slug", "origin", "name", "subtype", "effectOutcome", "front", "back", "quote", "stats", "rewards", "minimumPlayers"];
  return Object.fromEntries([...order.filter((k) => k in json).map((k) => [k, json[k]]), ...Object.entries(json).filter(([k]) => !order.includes(k))]);
}

/** Box checks of data/checks.ts, as warnings: a set's boxes are its author's (CUSTOM_CARDS_PLAN.md §5). */
function boxWarnings(boxes: Box, hasStats: boolean): string[] {
  const warnings: string[] = [];
  boxes.forEach((box, i) => {
    if (i === 0) {
      if (hasStats && box.top < 0.66) warnings.push("the first box starts above 0.66 of the card, and the card has stats: `bun check` refuses it.");
      return;
    }
    const previous = boxes[i - 1]!;
    if (box.top < previous.top || (box.top === previous.top && box.left <= previous.left))
      warnings.push(`box ${i + 1} is above or left of box ${i}: \`bun check\` wants them top to bottom, then left to right.`);
  });
  return warnings;
}

/** Reads and checks a submitted set, and makes its official files in memory. Nothing is written. */
export async function planCustomSetImport(archive: Uint8Array, options: ImportOptions): Promise<ImportResult> {
  const { origin } = options;
  if (!ORIGIN.test(origin)) return { success: false, errors: [`The origin "${origin}" must be a lowercase letter, then up to 9 lowercase letters or digits (b2, fsp2…).`] };
  if (origin === "custom") return { success: false, errors: ['The origin "custom" is the one of uploaded custom sets: pick another.'] };

  const read = readCustomSetArchive(archive);
  // For the admin's console: the issues in English.
  if (!read.success) return { success: false, errors: read.issues.map((i) => `${i.path}: ${englishMessage(i.message)}`) };
  const { manifest } = read;
  const validated = validateCustomSet(manifest);
  if (!validated.success) return { success: false, errors: validated.issues.map((i) => `${i.cardId ?? i.path}: ${englishMessage(i.message)}`) };

  const errors: string[] = [];
  const warnings: string[] = [];
  const manual: string[] = [];
  const known = options.knownOrigins ?? DATA_ORIGINS;
  if (!known.includes(origin))
    manual.push(
      `"${origin}" is a new origin. Add it to CardOrigin in data/types.ts (and game/src/types/cardTypes.ts), and give it a set toggle: ` +
        `a use…Cards parameter and its filter line in game/src/models/gameParameters.ts, its field in shared/api.ts, its icon (front-astro/src/icons/set-icon.tsx) ` +
        `and its name in the set row (start-step.tsx) and deck window (deck-config-popup.tsx). Until then, its cards can't be turned off.`,
    );

  const plan: ImportPlan = {
    manifest,
    origin,
    cards: [],
    images: [],
    boxes: perLanguage(() => ({})),
    numberBoxes: perLanguage(() => ({})),
    cardNames: perLanguage(() => ({})),
    warnings,
    manual,
  };

  const main = customMainLanguage(manifest.languages);
  const missing = DATA_LANGUAGES.filter((l) => sourceLanguage(manifest, l) !== l);
  if (missing.length > 0)
    warnings.push(`The set has no ${missing.join(", ")} version: those languages get its main language's (${main}) image, boxes and name.`);
  if (main !== "en")
    warnings.push(`The set's main language is ${main}: the card files' name and quote are in it, as is the English (en) image when the set has none.`);

  for (const card of manifest.cards) {
    const slug = `${origin}-${card.id}`;
    if (options.existingSlugs?.has(slug)) errors.push(`${slug}: the data repo already has a card with this slug. Use another origin, or rename the card's id in the set.`);
    const json = officialCardJson(manifest, card, origin);
    plan.cards.push({ slug, cardId: card.id, json });
    const hasStats = "stats" in card && card.stats !== undefined;
    /** Box warnings, and the languages they are about: written once per card. */
    const boxIssues = new Map<string, DataLanguage[]>();
    if (card.type === "character" && card.eternalCard !== undefined && !manifest.cards.some((c) => c.id === card.eternalCard))
      errors.push(`${slug}: its eternal card "${card.eternalCard}" is not in the set.`);
    for (const lang of DATA_LANGUAGES) {
      const from = sourceLanguage(manifest, lang);
      const boxes = card.boxes[from] ?? [];
      plan.boxes[lang][slug] = boxes.map((b) => ({ ...b }));
      for (const warning of boxWarnings(boxes, hasStats)) boxIssues.set(warning, [...(boxIssues.get(warning) ?? []), lang]);
      const numbers = card.numberBoxes?.[from] ?? [];
      if (numbers.length > 0) plan.numberBoxes[lang][slug] = numbers.map((b) => ({ ...b }));
      const name = card.i18n[lang]?.name;
      const mainName = card.i18n[main]!.name;
      if (name !== undefined) plan.cardNames[lang][slug] = name;
      else if (!BULK_TRANSLATED.includes(lang)) {
        // English and French must have every name (data/checks.ts).
        plan.cardNames[lang][slug] = mainName;
        warnings.push(`${slug}: no ${lang} name, the ${main} one ("${mainName}") is used: translate it in translations/${lang}.json.`);
      }
    }
    for (const [warning, langs] of boxIssues) warnings.push(`${slug} (${langs.join(", ")}): ${warning}`);
    const expected = dataCheckNumbers(card.effectOutcome);
    const found = (card.numberBoxes?.[main] ?? []).map((b) => b.value);
    if (expected.join(",") !== found.join(","))
      warnings.push(`${slug}: \`bun check\` reads the numbers ${JSON.stringify(expected)} in its abilities, and its number boxes say ${JSON.stringify(found)}.`);
    if (Object.entries(card.i18n).some(([lang, text]) => lang !== main && text?.quote !== undefined))
      warnings.push(`${slug}: the data repo keeps one quote, in the set's main language (${main}); the others are on the images.`);
  }
  if (errors.length > 0) return { success: false, errors };

  // Images last: converting them is the slow part.
  const orientationOf = new Map(manifest.cards.map((c) => [c.id, customCardOrientation(c)]));
  const converted = new Map<string, Uint8Array>();
  const upscaled = new Set<string>();
  for (const image of read.images) {
    const result = await cardImageToOfficialPng(image.bytes, orientationOf.get(image.cardId)!);
    if (!result.success) {
      errors.push(`images/${image.cardId}/${image.lang}: ${englishMessage(result.error)}`);
      continue;
    }
    converted.set(`${image.cardId}/${image.lang}`, result.png);
    if (result.upscaled) upscaled.add(image.cardId);
  }
  if (errors.length > 0) return { success: false, errors };
  if (upscaled.size > 0)
    warnings.push(`Images smaller than an official card, enlarged (they may look blurry): ${[...upscaled].map((id) => `${origin}-${id}`).join(", ")}.`);
  for (const card of plan.cards)
    for (const lang of DATA_LANGUAGES)
      plan.images.push({ slug: card.slug, lang, png: converted.get(`${card.cardId}/${sourceLanguage(manifest, lang)}`)! });

  return { success: true, plan };
}

/* Data repo */

/** Slugs and origins of a data repo checkout. */
export function readDataRepo(dataDir: string): { existingSlugs: Set<string>; knownOrigins: string[] } {
  const existingSlugs = new Set(readdirSync(join(dataDir, "json")).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -".json".length)));
  const types = readFileSync(join(dataDir, "types.ts"), "utf8");
  const enumBody = /enum CardOrigin\s*\{([^}]*)\}/.exec(types)?.[1] ?? "";
  const knownOrigins = [...enumBody.matchAll(/=\s*"([^"]+)"/g)].map((m) => m[1]!);
  return { existingSlugs, knownOrigins: knownOrigins.length > 0 ? knownOrigins : [...DATA_ORIGINS] };
}

/** The index of the `}` closing the object that opens at `open`, skipping strings. */
function closingBrace(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++;
    } else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") {
      depth--;
      if (depth === 0) return i;
    }
  }
  throw new Error("Unbalanced JSON.");
}

/** `value` as JSON with 2 spaces, every line after the first indented by `indent`. */
const indented = (value: unknown, indent: string): string => JSON.stringify(value, null, 2).replaceAll("\n", `\n${indent}`);

/**
 * Adds entries at the end of the object that opens at `open` in a JSON text, as text: the rest of the file keeps its
 * formatting (the data repo's files are partly hand-written). Entries are indented like the object's first key.
 */
function insertEntries(text: string, open: number, entries: Record<string, unknown>): string {
  const keys = Object.keys(entries);
  if (keys.length === 0) return text;
  const close = closingBrace(text, open);
  let end = close;
  while (end > open + 1 && /\s/.test(text[end - 1]!)) end--;
  const empty = end === open + 1;
  const openLine = text.slice(text.lastIndexOf("\n", open) + 1);
  const outer = /^[ \t]*/.exec(openLine)![0];
  const indent = (empty ? undefined : keyIndent(text, open)) ?? `${outer}  `;
  const added = keys.map((k) => `\n${indent}${JSON.stringify(k)}: ${indented(entries[k], indent)}`).join(",");
  return `${text.slice(0, end)}${empty ? "" : ","}${added}${empty ? `\n${outer}` : ""}${text.slice(end)}`;
}

/** The indentation of an object's keys: that of its first key, if it starts a line. */
function keyIndent(text: string, open: number): string | undefined {
  const firstKey = text.indexOf('"', open);
  const lineStart = text.lastIndexOf("\n", firstKey) + 1;
  const before = text.slice(lineStart, firstKey);
  return lineStart > open && /^[ \t]*$/.test(before) ? before : undefined;
}

/** Adds entries to a top-level object (boxes, number boxes), or to one of its objects (translations' cardNames). */
export function mergeJsonText(text: string, entries: Record<string, unknown>, key?: string): string {
  let open = text.indexOf("{");
  if (key !== undefined) {
    const at = new RegExp(`\\n\\s*${JSON.stringify(key).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:\\s*\\{`).exec(text);
    if (!at) throw new Error(`No "${key}" object.`);
    open = at.index + at[0].length - 1;
  }
  const merged = insertEntries(text, open, entries);
  // The result must say exactly what it said, plus the entries.
  const before = JSON.parse(text) as Record<string, Record<string, unknown>>;
  const target = key === undefined ? before : before[key]!;
  for (const k of Object.keys(entries)) if (k in target) throw new Error(`"${k}" is already there.`);
  Object.assign(target, entries);
  if (JSON.stringify(JSON.parse(merged)) !== JSON.stringify(before)) throw new Error("Merging changed the file's other entries.");
  return merged;
}

/** Writes a file, making its folder. */
function write(path: string, data: string | Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
}

const cardFileText = (json: Record<string, unknown>): string => JSON.stringify(json, null, 2);

/**
 * Adds the cards to a data repo checkout: new card files and images, and entries at the end of the boxes, number boxes
 * and translations. Checks everything first: nothing is written if a file exists or a merge fails.
 */
export function writeImportToDataRepo(plan: ImportPlan, dataDir: string): string[] {
  const files = new Map<string, string | Uint8Array>();
  for (const card of plan.cards) files.set(`json/${card.slug}.json`, cardFileText(card.json));
  for (const image of plan.images) files.set(`images/front/${image.lang}/${image.slug}.png`, image.png);
  for (const path of files.keys()) if (existsSync(join(dataDir, path))) throw new Error(`${path} already exists in the data repo.`);
  for (const lang of DATA_LANGUAGES) {
    const merge = (path: string, entries: Record<string, unknown>, key?: string) => {
      if (Object.keys(entries).length === 0) return;
      files.set(path, mergeJsonText(readFileSync(join(dataDir, path), "utf8"), entries, key));
    };
    merge(`boxes/${lang}.json`, plan.boxes[lang]);
    merge(`number-boxes/${lang}.json`, plan.numberBoxes[lang]);
    merge(`translations/${lang}.json`, plan.cardNames[lang], "cardNames");
  }
  for (const [path, data] of files) write(join(dataDir, path), data);
  return [...files.keys()];
}

/**
 * Writes the cards in the data repo's layout in an empty folder, to review or copy by hand: card files and images,
 * and for each language the entries to add to boxes, number boxes and translations (cardNames), in files of their own.
 */
export function writeImportToFolder(plan: ImportPlan, outDir: string): string[] {
  if (existsSync(outDir) && readdirSync(outDir).length > 0) throw new Error(`${outDir} is not empty.`);
  const written: string[] = [];
  const put = (path: string, data: string | Uint8Array) => {
    write(join(outDir, path), data);
    written.push(path);
  };
  for (const card of plan.cards) put(`json/${card.slug}.json`, cardFileText(card.json));
  for (const image of plan.images) put(`images/front/${image.lang}/${image.slug}.png`, image.png);
  for (const lang of DATA_LANGUAGES) {
    put(`boxes/${lang}.json`, JSON.stringify(plan.boxes[lang], null, 2));
    if (Object.keys(plan.numberBoxes[lang]).length > 0) put(`number-boxes/${lang}.json`, JSON.stringify(plan.numberBoxes[lang], null, 2));
    put(`translations/${lang}.cardNames.json`, `${JSON.stringify(plan.cardNames[lang], null, 2)}\n`);
  }
  put("IMPORT.md", importNotes(plan, "folder"));
  return written;
}

/** What was imported, what to check, and what's left to do. */
export function importNotes(plan: ImportPlan, mode: "folder" | "data"): string {
  const { manifest } = plan;
  const lines = [
    `# Import of "${manifest.name}"${manifest.author !== undefined ? ` by ${manifest.author}` : ""}`,
    "",
    `Set \`${manifest.id}\`, ${manifest.cards.length} cards, languages: ${manifest.languages.join(", ")}. Origin: \`${plan.origin}\`.`,
    "",
    "| Card | Slug | Type | Copies |",
    "| --- | --- | --- | --- |",
    ...plan.cards.map((c) => `| ${String(c.json.name).replaceAll("|", "\\|")} | \`${c.slug}\` | ${String(c.json.type)} | ${String(c.json.defaultCount ?? 1)} |`),
    "",
    "## Steps",
    "",
    ...(mode === "folder"
      ? [
          "1. Copy `json/` and `images/` into the data repo.",
          "2. Add the entries of `boxes/<lang>.json` and `number-boxes/<lang>.json` at the end of the data repo's files of the same name,",
          "   and those of `translations/<lang>.cardNames.json` at the end of `cardNames` in `translations/<lang>.json`.",
          "   (`bun run import:custom <file> --origin <origin> --data <data repo>` does steps 1 and 2.)",
        ]
      : ["1. The card files, images, boxes, number boxes and names were added to the data repo: review its `git diff`."]),
    `${mode === "folder" ? "3" : "2"}. In the data repo: \`bun check\`, \`bun run generate:front\` (the WebP images the site shows) and \`bun run generate:card-metadata\`.`,
    `${mode === "folder" ? "4" : "3"}. In the game: \`bun test\`, then start a game with the cards (the deck window lists them under their origin).`,
    "",
    "Copies are the card's `defaultCount` (the deck window's default), not separate files: official copies are separate cards (`-2`, `-3`).",
    "Their `front` and `back` are empty: the site shows cards by their slug.",
  ];
  if (plan.manual.length > 0) lines.push("", "## By hand", "", ...plan.manual.map((m) => `- ${m}`));
  if (plan.warnings.length > 0) lines.push("", "## Warnings", "", ...plan.warnings.map((w) => `- ${w}`));
  return `${lines.join("\n")}\n`;
}
