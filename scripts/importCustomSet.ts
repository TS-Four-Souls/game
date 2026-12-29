/**
 * Imports a submitted custom set into the official cards (CUSTOM_CARDS_PLAN.md §10, M10).
 *
 *   bun run import:custom <set.fscards> --origin <origin> [--data <data repo>] [--out <folder>]
 *
 * --data alone      adds the cards to that data repo checkout (new files, entries at the end of the shared ones)
 * --out             writes them in the data repo's layout in an empty folder instead, with IMPORT.md, to copy by hand;
 *                   with --data too, the data repo is only read (slugs already taken, known origins)
 * neither           --out ./import-<set id>
 *
 * Nothing is written when the set has errors or a slug is taken. Review the result, then follow IMPORT.md.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { importNotes, planCustomSetImport, readDataRepo, writeImportToDataRepo, writeImportToFolder } from "@/models/customSetImport";

function usage(message?: string): never {
  if (message) console.error(message);
  console.error("Usage: bun run import:custom <set.fscards> --origin <origin> [--data <data repo>] [--out <folder>]");
  process.exit(1);
}

const args = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  if (i === -1) return undefined;
  const value = args[i + 1];
  if (value === undefined || value.startsWith("--")) usage(`--${name} needs a value.`);
  args.splice(i, 2);
  return value;
};
const origin = option("origin");
const dataDir = option("data");
let outDir = option("out");
if (args.length !== 1) usage();
if (origin === undefined) usage("--origin is required: the set the cards join (b2, fsp2…) or a new one.");

const archive = new Uint8Array(readFileSync(args[0]!));
const repo = dataDir !== undefined ? readDataRepo(dataDir) : undefined;
const result = await planCustomSetImport(archive, { origin, ...repo });
if (!result.success) {
  console.error(`The set can't be imported:\n${result.errors.map((e) => `  - ${e}`).join("\n")}`);
  process.exit(1);
}
const { plan } = result;

if (dataDir !== undefined && outDir === undefined) {
  const files = writeImportToDataRepo(plan, dataDir);
  console.log(`Added ${plan.cards.length} cards to ${path.resolve(dataDir)} (${files.length} files written).\n`);
  console.log(importNotes(plan, "data"));
} else {
  outDir ??= `import-${plan.manifest.id}`;
  const files = writeImportToFolder(plan, outDir);
  console.log(`Wrote ${plan.cards.length} cards to ${path.resolve(outDir)} (${files.length} files): see IMPORT.md there.`);
  if (plan.manual.length > 0) console.log(`\nBy hand:\n${plan.manual.map((m) => `  - ${m}`).join("\n")}`);
  if (plan.warnings.length > 0) console.log(`\nWarnings:\n${plan.warnings.map((w) => `  - ${w}`).join("\n")}`);
}
