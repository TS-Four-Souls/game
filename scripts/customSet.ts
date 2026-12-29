/**
 * Custom set tool, until the card maker exists (CUSTOM_CARDS_PLAN.md M7).
 *
 *   bun run custom-set example <folder>          writes a sample set (manifest.json + placeholder images)
 *   bun run custom-set build <folder> [out]      zips <folder> into a .fscards file and runs the server's checks
 *
 * A set folder holds manifest.json and images/<cardId>/<lang>.<png|jpg|webp>.
 */
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { zipSync } from "fflate";
import sharp from "sharp";
import { readCustomSetArchive } from "@/shared/customSetArchive";
import { findEffectTextNumbers } from "@/shared/effectTextNumbers";
import { convertCardImage } from "@/models/customSetImages";
import { validateCustomSet } from "@/models/customSets";
import { CUSTOM_SET_FILE_EXTENSION, customCardOrientation, type CustomSetIssue } from "@/shared/customCards";
import { englishMessage } from "@/utils/englishMessages";

const TEXT_TOP = 0.617;
const TEXT_BOTTOM = 0.067;
/** `n` boxes splitting the text area of a portrait card from top to bottom. */
function boxes(n: number) {
  const height = (1 - TEXT_TOP - TEXT_BOTTOM) / Math.max(n, 1);
  return Array.from({ length: n }, (_, i) => ({
    top: +(TEXT_TOP + i * height).toFixed(3),
    bottom: +(1 - TEXT_TOP - (i + 1) * height).toFixed(3),
    left: 0.089,
    right: 0.081,
  }));
}

/** Placeholder number boxes: one per number of each text region, side by side in that region. */
function numberBoxes(lines: string[]) {
  const regions = boxes(lines.length);
  return lines.flatMap((line, r) => {
    const numbers = findEffectTextNumbers([line]);
    return numbers.map((n, j) => {
      const left = +(0.1 + (0.8 * j) / numbers.length).toFixed(3);
      return { ...regions[r]!, left, right: +(1 - left - 0.05).toFixed(3), type: "effect" as const, value: n.value };
    });
  });
}

const ROLL = "Roll-\n1-2: Gain 1¢.\n3-4: Loot 1.\n5-6: Gain 3¢.";

const EXAMPLE = {
  formatVersion: 1,
  id: "example1",
  name: "Example Set",
  author: "Four Souls Online",
  languages: ["en", "fr"],
  cards: [
    { id: "zap", type: "loot", count: 3, effectOutcome: ["Deal 1 damage to a Monster or Player."], names: ["Zap!", "Zap !"] },
    { id: "lucky_roll", type: "loot", count: 2, effectOutcome: [ROLL], names: ["Lucky Roll", "Coup de chance"], regions: 3 },
    { id: "sack", type: "treasure", subtype: "atreasure", effectOutcome: ["[Tap Effect] Loot 1."], names: ["Old Sack", "Vieux sac"] },
    {
      id: "wanderer", type: "character", stats: { healthPoints: 2, attackPoints: 1 }, eternalCard: "compass",
      effectOutcome: ["[Tap Effect] Play an additional loot card this turn."], names: ["The Wanderer", "Le Vagabond"],
    },
    { id: "compass", type: "eternal", effectOutcome: ["[Tap Effect] Loot 1."], names: ["Compass", "Boussole"] },
    {
      id: "blob", type: "monster", subtype: "bmonster", stats: { healthPoints: 3, attackPoints: 1, evasionPoints: 3 },
      rewards: { coin: 3 }, effectOutcome: [], names: ["Blob", "Blob"],
    },
  ],
};

const escapeXml = (text: string) => text.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]!);

/** A card-shaped image with its name, and one line of text per region, inside the region's box. */
async function placeholder(name: string, lines: string[], landscape: boolean, color: string): Promise<Buffer> {
  const [width, height] = landscape ? [1312, 962] : [962, 1312];
  const regions = boxes(lines.length);
  const texts = lines
    .map((line, i) => {
      const r = regions[i]!;
      const y = height * (r.top + (1 - r.top - r.bottom) / 2);
      return `<text x="50%" y="${y}" font-size="34" font-family="sans-serif" text-anchor="middle" dominant-baseline="middle" fill="#222">${escapeXml(line.slice(0, 48))}</text>`;
    })
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="100%" height="100%" rx="40" fill="${color}"/>
    <rect x="80" y="${height * TEXT_TOP}" width="${width - 160}" height="${height * (1 - TEXT_TOP - TEXT_BOTTOM)}" rx="20" fill="#f4ecd8"/>
    <text x="50%" y="12%" font-size="72" font-family="sans-serif" text-anchor="middle" fill="#fff">${escapeXml(name)}</text>
    ${texts}
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function example(folder: string): Promise<void> {
  const colors = ["#7a2e2e", "#2e4f7a", "#5a7a2e", "#6a2e7a", "#7a5a2e", "#2e7a6a"];
  const cards = [];
  for (const [i, { names, regions, ...card }] of EXAMPLE.cards.entries()) {
    const n = regions ?? card.effectOutcome.length;
    // One line per text region: a "roll-" ability shows its result lines.
    const lines = card.effectOutcome.flatMap((e) => (e.includes("\n") ? e.split("\n").slice(1) : [e]));
    const numbers = numberBoxes(lines);
    cards.push({
      ...card,
      boxes: { en: boxes(n), fr: boxes(n) },
      ...(numbers.length > 0 ? { numberBoxes: { en: numbers, fr: numbers } } : {}),
      i18n: { en: { name: names[0] }, fr: { name: names[1] } },
    });
    for (const [l, lang] of EXAMPLE.languages.entries()) {
      await mkdir(path.join(folder, "images", card.id), { recursive: true });
      await writeFile(path.join(folder, "images", card.id, `${lang}.png`), await placeholder(names[l]!, lines, false, colors[i % colors.length]!));
    }
  }
  await writeFile(path.join(folder, "manifest.json"), JSON.stringify({ ...EXAMPLE, cards }, null, 2));
  console.log(`Example set written to ${folder}. Build it with: bun run custom-set build ${folder}`);
}

async function filesOf(folder: string, prefix = ""): Promise<Record<string, Uint8Array>> {
  const files: Record<string, Uint8Array> = {};
  for (const entry of await readdir(path.join(folder, prefix))) {
    const relative = prefix ? `${prefix}/${entry}` : entry;
    if ((await stat(path.join(folder, relative))).isDirectory()) Object.assign(files, await filesOf(folder, relative));
    else if (!entry.startsWith(".")) files[relative] = new Uint8Array(await readFile(path.join(folder, relative)));
  }
  return files;
}

function report(issues: CustomSetIssue[]): void {
  for (const issue of issues) console.error(`  - ${issue.cardId ? `[${issue.cardId}] ` : ""}${issue.path ? `${issue.path}: ` : ""}${englishMessage(issue.message)}`);
}

async function build(folder: string, out?: string): Promise<void> {
  const archive = zipSync(await filesOf(folder));
  const target = out ?? `${folder.replace(/[\\/]$/, "")}${CUSTOM_SET_FILE_EXTENSION}`;
  // The same checks as the server: archive and schema, engine, images.
  const read = readCustomSetArchive(archive);
  if (!read.success) return fail(read.issues);
  const validated = validateCustomSet(read.manifest);
  if (!validated.success) return fail(validated.issues);
  const issues: CustomSetIssue[] = [];
  for (const image of read.images) {
    const card = read.manifest.cards.find((c) => c.id === image.cardId)!;
    const converted = await convertCardImage(image.bytes, customCardOrientation(card));
    if (!converted.success) issues.push({ cardId: card.id, path: `images/${card.id}/${image.lang}`, message: converted.error });
  }
  if (issues.length > 0) return fail(issues);
  await writeFile(target, archive);
  console.log(`OK: ${read.manifest.cards.length} cards, ${(archive.byteLength / 1024).toFixed(0)} KB → ${target}`);
}

function fail(issues: CustomSetIssue[]): void {
  console.error("The custom set has errors:");
  report(issues);
  process.exitCode = 1;
}

const [command, folder, out] = process.argv.slice(2);
if (command === "example" && folder) await example(folder);
else if (command === "build" && folder) await build(folder, out);
else {
  console.log("Usage:\n  bun run custom-set example <folder>\n  bun run custom-set build <folder> [out.fscards]");
  process.exitCode = 1;
}
