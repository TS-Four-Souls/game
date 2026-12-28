/**
 * Reads a `.fscards` archive (CUSTOM_CARDS_PLAN.md §1): a zip holding
 *   manifest.json
 *   images/<cardId>/<lang>.<png|jpg|webp>
 * Sizes are checked before anything is inflated, so a "zip bomb" is refused.
 */
import { unzipSync } from "fflate";
import {
  CUSTOM_CARD_LIMITS,
  validateCustomSetManifest,
  type CustomLanguage,
  type CustomSetIssue,
  type CustomSetManifest,
} from "@/shared/customCards";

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

const fail = (message: string, path = "archive"): ReadArchiveResult => ({ success: false, issues: [{ path, message }] });

export function readCustomSetArchive(archive: Uint8Array): ReadArchiveResult {
  if (archive.byteLength > L.setFileMaxBytes)
    return fail(`The file is larger than ${L.setFileMaxBytes / 1024 / 1024} MB.`);

  const issues: CustomSetIssue[] = [];
  let entries = 0;
  let inflated = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(archive, {
      filter(file) {
        if (file.name.endsWith("/")) return false; // folders
        entries++;
        inflated += file.originalSize;
        if (entries > MAX_ENTRIES) throw new Error(`The archive holds more than ${MAX_ENTRIES} files.`);
        if (inflated > MAX_INFLATED_BYTES) throw new Error("The archive's content is too large once uncompressed.");
        if (file.name === "manifest.json") {
          if (file.originalSize > MAX_MANIFEST_BYTES) throw new Error("manifest.json is too large.");
          return true;
        }
        if (!IMAGE_PATH.test(file.name)) {
          issues.push({ path: file.name, message: "Unexpected file: only manifest.json and images/<cardId>/<lang>.<png|jpg|webp> are allowed." });
          return false;
        }
        if (file.originalSize > L.image.maxBytes) {
          issues.push({ path: file.name, message: `Image larger than ${L.image.maxBytes / 1024 / 1024} MB.` });
          return false;
        }
        return true;
      },
    });
  } catch (error) {
    return fail(error instanceof Error && !error.message.includes("invalid zip") ? error.message : "The file is not a valid .fscards archive.");
  }
  // Sizes in the zip headers are declared by the archive itself: check what was really inflated.
  const real = Object.values(files).reduce((total, bytes) => total + bytes.byteLength, 0);
  if (real > MAX_INFLATED_BYTES) return fail("The archive's content is too large once uncompressed.");

  const manifestBytes = files["manifest.json"];
  if (manifestBytes === undefined) return fail("manifest.json is missing.");
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(manifestBytes));
  } catch {
    return fail("manifest.json is not valid JSON.", "manifest.json");
  }
  const validated = validateCustomSetManifest(json);
  if (!validated.success) return { success: false, issues: [...issues, ...validated.issues] };
  const manifest = validated.manifest;

  // Exactly one image per card and declared language.
  const images: ArchiveImage[] = [];
  const seen = new Set<string>();
  const cardIds = new Set(manifest.cards.map((c) => c.id));
  for (const [name, bytes] of Object.entries(files)) {
    const match = IMAGE_PATH.exec(name);
    if (!match) continue;
    const [, cardId, lang] = match as unknown as [string, string, CustomLanguage];
    const key = `${cardId}/${lang}`;
    if (!cardIds.has(cardId)) issues.push({ path: name, message: `No card "${cardId}" in manifest.json.` });
    else if (!manifest.languages.includes(lang)) issues.push({ cardId, path: name, message: `Language "${lang}" is not declared by the set.` });
    else if (seen.has(key)) issues.push({ cardId, path: name, message: `Two images for language "${lang}".` });
    else {
      seen.add(key);
      images.push({ cardId, lang, bytes });
    }
  }
  for (const card of manifest.cards)
    for (const lang of manifest.languages)
      if (!seen.has(`${card.id}/${lang}`) && !issues.some((i) => i.path.startsWith(`images/${card.id}/${lang}.`)))
        issues.push({ cardId: card.id, path: `images/${card.id}/${lang}`, message: `Missing image for language "${lang}".` });

  return issues.length === 0 ? { success: true, manifest, images } : { success: false, issues };
}
