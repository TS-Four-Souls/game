/** Builds `.fscards` archives for tests: a manifest plus generated card images. */
import { zipSync } from "fflate";
import sharp from "sharp";

const box = { top: 0.62, bottom: 0.07, left: 0.09, right: 0.08 };

export async function cardImage(orientation: "portrait" | "landscape" = "portrait", width = 962): Promise<Uint8Array> {
  const height = Math.round(orientation === "portrait" ? (width * 1312) / 962 : (width * 962) / 1312);
  const png = await sharp({ create: { width, height, channels: 3, background: { r: 120, g: 40, b: 40 } } }).png().toBuffer();
  return new Uint8Array(png);
}

export function lootCard(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    type: "loot",
    effectOutcome: ["Deal 1 damage to a Monster or Player."],
    boxes: { en: [box] },
    i18n: { en: { name: `Custom ${id}` } },
    ...extra,
  };
}

export function characterCards() {
  return [
    lootCard("hero", { type: "character", effectOutcome: ["[Tap Effect] Play an additional loot card this turn."], stats: { healthPoints: 2, attackPoints: 1 }, eternalCard: "relic" }),
    lootCard("relic", { type: "eternal", effectOutcome: ["[Tap Effect] Loot 1."] }),
  ];
}

export function manifest(id: string, cards: unknown[], extra: Record<string, unknown> = {}) {
  return { formatVersion: 1, id, name: `Set ${id}`, languages: ["en"], cards, ...extra };
}

/**
 * Zips a manifest with one generated image per card and declared language.
 * `files` adds or replaces entries; a value of null removes one.
 */
export async function archive(m: ReturnType<typeof manifest>, files: Record<string, Uint8Array | null> = {}): Promise<Uint8Array> {
  const entries: Record<string, Uint8Array> = { "manifest.json": new TextEncoder().encode(JSON.stringify(m)) };
  const portrait = await cardImage("portrait");
  const landscape = await cardImage("landscape");
  for (const card of m.cards as { id: string; type: string }[])
    for (const lang of m.languages as string[]) entries[`images/${card.id}/${lang}.png`] = card.type === "room" ? landscape : portrait;
  for (const [name, bytes] of Object.entries(files)) {
    if (bytes === null) delete entries[name];
    else entries[name] = bytes;
  }
  return zipSync(entries, { level: 0 });
}
