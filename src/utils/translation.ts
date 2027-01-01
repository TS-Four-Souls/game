import {
  type TranslationKeys,
  type TranslationFunctionArgs,
} from "translations";
import {
  type BasicSerializedTranslation,
  type SerializedTranslation,
} from "@/shared/api";

export function toSerializedTranslation<T extends TranslationKeys>(
  ...args: TranslationFunctionArgs<T>
): SerializedTranslation {
  return args[1] === undefined
    ? { key: args[0] }
    : { key: args[0], interpolates: args[1] };
}

export function translationKeyFromCardSlug(
  slug: string,
): BasicSerializedTranslation {
  return { key: "cardNames." + slug };
}
