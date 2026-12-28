/**
 * Checks an uploaded card image and converts it to the WebP sizes the client uses (CUSTOM_CARDS_PLAN.md §6).
 * Re-encoding drops anything hidden in the file and bounds memory: the original is not kept.
 */
import sharp, { type Metadata } from "sharp";
import { CUSTOM_CARD_LIMITS, CUSTOM_IMAGE_WIDTHS } from "@/shared/customCards";

const L = CUSTOM_CARD_LIMITS.image;
const FORMATS: Record<string, true> = { png: true, jpeg: true, webp: true };

export type ConvertedImage = { success: true; widths: Map<number, Uint8Array>; bytes: number } | { success: false; error: string };

export async function convertCardImage(file: Uint8Array, orientation: "portrait" | "landscape"): Promise<ConvertedImage> {
  // Archive entries are views into the archive's buffer: give sharp exactly the image's bytes.
  const input = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  // Decoding is bounded: no image bigger than the largest allowed card is ever decompressed.
  const options = { limitInputPixels: Math.floor(L.maxWidth * Math.ceil(L.maxWidth / L.portraitRatio) * 1.1), failOn: "error" as const };
  let meta: Metadata;
  try {
    meta = await sharp(input, options).metadata();
  } catch {
    return { success: false, error: "Not a readable image." };
  }
  if (!meta.format || !FORMATS[meta.format]) return { success: false, error: "Only PNG, JPEG and WebP images are accepted." };
  if (meta.pages !== undefined && meta.pages > 1) return { success: false, error: "Animated images are not accepted." };
  const { width, height } = meta;
  if (!width || !height) return { success: false, error: "Not a readable image." };
  if (width < L.minWidth || width > L.maxWidth)
    return { success: false, error: `The image is ${width} px wide: it must be between ${L.minWidth} and ${L.maxWidth} px.` };
  const expected = orientation === "portrait" ? L.portraitRatio : 1 / L.portraitRatio;
  if (Math.abs(width / height - expected) / expected > L.ratioTolerance)
    return {
      success: false,
      error: `The image is ${width}×${height}: a ${orientation} card has the shape of an official card (${orientation === "portrait" ? "962×1312" : "1312×962"}).`,
    };

  const widths = new Map<number, Uint8Array>();
  let bytes = 0;
  try {
    for (const target of CUSTOM_IMAGE_WIDTHS[orientation]) {
      const out = await sharp(input, options).rotate().resize(target).webp({ quality: 60 }).toBuffer();
      widths.set(target, new Uint8Array(out));
      bytes += out.byteLength;
    }
  } catch {
    return { success: false, error: "The image could not be converted." };
  }
  return { success: true, widths, bytes };
}
