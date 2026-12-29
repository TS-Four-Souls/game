/**
 * English text of a message (a SerializedTranslation, as customIssues are) for developers and admins: scripts' console
 * output, server logs, and tests. The client renders messages itself, in the player's language (translateError).
 *
 * The text comes from data/translations/en.json: game/data/translations/en.json if there is one, else the one next to the
 * data repo's json folder (game/data/cards links to it). Rendered as the client does: {{name}} is replaced by its value, a
 * message as a value is rendered too, a list of them is joined by ", ".
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import type { SerializedTranslation } from "@/shared/api";

const GAME = path.resolve(import.meta.dir, "../..");

/** en.json's file. */
export function englishTranslationsFile(): string {
  const own = path.join(GAME, "data/translations/en.json");
  return existsSync(own) ? own : path.join(realpathSync(path.join(GAME, "data/cards")), "../translations/en.json");
}

let dictionary: Map<string, string> | undefined;

/** en.json's texts by key ("customIssues.card.nameRequired"), its nested objects flattened as the client does. */
function englishTexts(): Map<string, string> {
  if (dictionary) return dictionary;
  const texts = new Map<string, string>();
  const visit = (value: unknown, prefix: string): void => {
    if (typeof value === "string") texts.set(prefix, value);
    else if (value !== null && typeof value === "object")
      for (const [key, nested] of Object.entries(value)) visit(nested, prefix === "" ? key : `${prefix}.${key}`);
  };
  visit(JSON.parse(readFileSync(englishTranslationsFile(), "utf8")), "");
  return (dictionary = texts);
}

type Value = NonNullable<SerializedTranslation["interpolates"]>[string];

export interface EnglishOptions {
  /**
   * Throw on a key en.json lacks, a value the text doesn't use, or a {{name}} left without a value (tests: a message must
   * have its English). Otherwise such a message is written as its key and values.
   */
  strict?: boolean;
}

/** The English of a message. A string is already text: it is returned as it is. */
export function englishMessage(message: string | SerializedTranslation, options: EnglishOptions = {}): string {
  if (typeof message === "string") return message;
  let texts: Map<string, string>;
  try {
    texts = englishTexts();
  } catch (error) {
    if (options.strict) throw error;
    texts = new Map();
  }
  return render(message, texts, options.strict === true);
}

function render(message: SerializedTranslation, texts: Map<string, string>, strict: boolean): string {
  const text = texts.get(message.key);
  const values = Object.entries(message.interpolates ?? {});
  const value = (v: Value): string =>
    Array.isArray(v) ? v.map((m) => render(m, texts, strict)).join(", ") : typeof v === "object" ? render(v as SerializedTranslation, texts, strict) : String(v);
  if (text === undefined) {
    if (strict) throw new Error(`en.json has no key "${message.key}"`);
    return values.length === 0 ? message.key : `${message.key} ${JSON.stringify(Object.fromEntries(values.map(([k, v]) => [k, value(v)])))}`;
  }
  let out = text;
  for (const [name, v] of values) {
    if (strict && !text.includes(`{{${name}}}`)) throw new Error(`en.json's "${message.key}" has no {{${name}}}: "${text}"`);
    out = out.replaceAll(`{{${name}}}`, value(v));
  }
  const left = /\{\{(\w+)\}\}/.exec(out);
  if (strict && left && !values.some(([name]) => name === left[1])) throw new Error(`"${message.key}" needs a value for {{${left[1]}}}: "${text}"`);
  return out;
}

/** englishMessage, strict: for tests, where a message without its English fails. */
export const strictEnglish = (message: string | SerializedTranslation): string => englishMessage(message, { strict: true });

/** Issues (CustomSetIssue, CatalogueIssue) with their messages in English. */
export function englishIssues<T extends { message: SerializedTranslation }>(issues: readonly T[], options: EnglishOptions = {}): (Omit<T, "message"> & { message: string })[] {
  return issues.map((issue) => ({ ...issue, message: englishMessage(issue.message, options) }));
}
