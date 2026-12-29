import { describe, expect, it } from "bun:test";
import { zipSync } from "fflate";
import { validateCustomSetManifest } from "@/shared/customCards";
import { CustomSetArchiveError, imageExtension, readCustomSetArchive, readCustomSetArchiveForEditing, writeCustomSetArchive } from "@/shared/customSetArchive";
import { strictEnglish } from "@/utils/englishMessages";
import { archive, cardImage, lootCard, manifest } from "./customSetFixtures";

describe("Custom set archive", () => {
  it("writes an archive that reads back the same, images named by their real format", async () => {
    const card = (id: string, extra: Record<string, unknown> = {}) =>
      lootCard(id, { i18n: { en: { name: id }, fr: { name: id } }, boxes: { en: [box], fr: [box] }, ...extra });
    const read = validateCustomSetManifest(manifest("write01", [card("a"), card("b", { effectOutcome: ["Gain 3¢."] })], { languages: ["en", "fr"] }));
    if (!read.success) throw new Error(JSON.stringify(read.issues));
    const png = await cardImage();
    const images = read.manifest.cards.flatMap((card) => (["en", "fr"] as const).map((lang) => ({ cardId: card.id, lang, bytes: png })));
    const archive = writeCustomSetArchive(read.manifest, images);
    const back = readCustomSetArchive(archive);
    if (!back.success) throw new Error(JSON.stringify(back.issues));
    expect(back.manifest).toEqual(read.manifest);
    expect(back.images.map((i) => `${i.cardId}/${i.lang}`).sort()).toEqual(["a/en", "a/fr", "b/en", "b/fr"]);
    expect([...back.images[0]!.bytes]).toEqual([...png]);
  });

  it("knows PNG, JPEG and WebP by their first bytes, and refuses to write anything else", async () => {
    const sharp = (await import("sharp")).default;
    const base = sharp({ create: { width: 8, height: 8, channels: 3, background: "#000" } });
    expect(imageExtension(new Uint8Array(await base.clone().png().toBuffer()))).toBe("png");
    expect(imageExtension(new Uint8Array(await base.clone().jpeg().toBuffer()))).toBe("jpg");
    expect(imageExtension(new Uint8Array(await base.clone().webp().toBuffer()))).toBe("webp");
    expect(imageExtension(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeUndefined();
    const read = validateCustomSetManifest(manifest("write02", [lootCard("a")]));
    if (!read.success) throw new Error(JSON.stringify(read.issues));
    const write = () => writeCustomSetArchive(read.manifest, [{ cardId: "a", lang: "en", bytes: new TextEncoder().encode("<svg/>") }]);
    expect(write).toThrow(CustomSetArchiveError);
    try {
      write();
    } catch (error) {
      expect(strictEnglish((error as CustomSetArchiveError).issue)).toContain("not a PNG, JPEG or WebP");
    }
  });

  it("opens a set with errors for editing, with its issues and images, but not a file that isn't a set", async () => {
    // An older set without number boxes: refused for upload, opened to be fixed.
    const old = await archive(manifest("edit01", [lootCard("a", { effectOutcome: ["Gain 3¢."], numberBoxes: undefined })]));
    expect(readCustomSetArchive(old).success).toBe(false);
    const read = readCustomSetArchiveForEditing(old);
    if (!read.success) throw new Error(JSON.stringify(read.issues));
    expect((read.manifest as { id: string }).id).toBe("edit01");
    expect(read.images.map((i) => `${i.cardId}/${i.lang}`)).toEqual(["a/en"]);
    expect(read.issues).toEqual([expect.objectContaining({ cardId: "a", path: "numberBoxes.en" })]);
    // A valid set opens without issues; a file that isn't a set doesn't open.
    const good = readCustomSetArchiveForEditing(await archive(manifest("edit02", [lootCard("a")])));
    expect(good.success && good.issues).toEqual([]);
    expect(readCustomSetArchiveForEditing(zipSync({ "notes.txt": new Uint8Array(3) })).success).toBe(false);
  });

  it("refuses a file whose sizes lie, before inflating more than they say", () => {
    // A 50 MB run of zeros compresses to a few KB: declared as 1 KB, it is never inflated past 1 KB.
    const bomb = zipSync({ "manifest.json": new Uint8Array(50 * 1024 * 1024) }, { level: 9 });
    expect(bomb.byteLength).toBeLessThan(200 * 1024);
    const view = new DataView(bomb.buffer, bomb.byteOffset, bomb.byteLength);
    // Central directory entry: signature 0x02014b50, uncompressed size at offset 24.
    for (let i = bomb.byteLength - 22; i >= 0; i--)
      if (view.getUint32(i, true) === 0x02014b50) { view.setUint32(i + 24, 1024, true); break; }
    const result = readCustomSetArchive(bomb);
    expect(result.success).toBe(false);
  });
});

const box = { top: 0.62, bottom: 0.07, left: 0.09, right: 0.08 };
