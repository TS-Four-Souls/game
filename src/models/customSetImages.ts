/**
 * Checks an uploaded card image and converts it to the WebP sizes the client uses (CUSTOM_CARDS_PLAN.md §6).
 * Re-encoding drops anything hidden in the file and bounds memory: the original is not kept. Errors are messages for the
 * author (customIssues).
 */
import sharp, { type Metadata } from "sharp";
import type { SerializedTranslation } from "@/shared/api";
import { CUSTOM_CARD_LIMITS, CUSTOM_IMAGE_WIDTHS, customIssue } from "@/shared/customCards";

const L = CUSTOM_CARD_LIMITS.image;
const FORMATS: Record<string, true> = { png: true, jpeg: true, webp: true };

export type ConvertedImage = { success: true; widths: Map<number, Uint8Array>; bytes: number } | { success: false; error: SerializedTranslation };
export type CheckedImage = { success: true; width: number; height: number } | { success: false; error: SerializedTranslation };

// Decoding is bounded: no image bigger than the largest allowed card is ever decompressed.
const OPTIONS = { limitInputPixels: Math.floor(L.maxWidth * Math.ceil(L.maxWidth / L.portraitRatio) * 1.1), failOn: "error" as const };

/** Archive entries are views into the archive's buffer: give sharp exactly the image's bytes. */
const asBuffer = (file: Uint8Array): Buffer => Buffer.from(file.buffer, file.byteOffset, file.byteLength);

/** Checks a card image from its header alone: format, size and shape. */
export async function checkCardImage(file: Uint8Array, orientation: "portrait" | "landscape"): Promise<CheckedImage> {
  let meta: Metadata;
  try {
    meta = await sharp(asBuffer(file), OPTIONS).metadata();
  } catch {
    return { success: false, error: customIssue("customIssues.image.unreadable") };
  }
  if (!meta.format || !FORMATS[meta.format]) return { success: false, error: customIssue("customIssues.image.format") };
  if (meta.pages !== undefined && meta.pages > 1) return { success: false, error: customIssue("customIssues.image.animated") };
  const { width, height } = meta;
  if (!width || !height) return { success: false, error: customIssue("customIssues.image.unreadable") };
  if (width < L.minWidth || width > L.maxWidth)
    return { success: false, error: customIssue("customIssues.image.width", { width, min: L.minWidth, max: L.maxWidth }) };
  const expected = orientation === "portrait" ? L.portraitRatio : 1 / L.portraitRatio;
  if (Math.abs(width / height - expected) / expected > L.ratioTolerance)
    return {
      success: false,
      error: customIssue(orientation === "portrait" ? "customIssues.image.shape.portrait" : "customIssues.image.shape.landscape", { width, height }),
    };
  return { success: true, width, height };
}

export async function convertCardImage(file: Uint8Array, orientation: "portrait" | "landscape"): Promise<ConvertedImage> {
  const checked = await checkCardImage(file, orientation);
  if (!checked.success) return checked;
  const input = asBuffer(file);
  const widths = new Map<number, Uint8Array>();
  let bytes = 0;
  try {
    for (const target of CUSTOM_IMAGE_WIDTHS[orientation]) {
      const out = await sharp(input, OPTIONS).rotate().resize(target).webp({ quality: 60 }).toBuffer();
      widths.set(target, new Uint8Array(out));
      bytes += out.byteLength;
    }
  } catch {
    return { success: false, error: customIssue("customIssues.image.conversion") };
  }
  return { success: true, widths, bytes };
}

/** The size of an official card image (data repo: images/front/<lang>/<slug>.png). */
export const OFFICIAL_IMAGE_SIZE = { portrait: [962, 1312], landscape: [1312, 962] } as const;

export type OfficialImage = { success: true; png: Uint8Array; upscaled: boolean } | { success: false; error: SerializedTranslation };

/** Converts a checked card image to an official one: a PNG of exactly the official size (the import, §10). */
export async function cardImageToOfficialPng(file: Uint8Array, orientation: "portrait" | "landscape"): Promise<OfficialImage> {
  const checked = await checkCardImage(file, orientation);
  if (!checked.success) return checked;
  const [width, height] = OFFICIAL_IMAGE_SIZE[orientation];
  try {
    const out = await sharp(asBuffer(file), OPTIONS).rotate().resize(width, height, { fit: "fill" }).png().toBuffer();
    return { success: true, png: new Uint8Array(out), upscaled: checked.width < width };
  } catch {
    return { success: false, error: customIssue("customIssues.image.conversion") };
  }
}
