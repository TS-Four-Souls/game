/**
 * Custom set validation (CUSTOM_CARDS_PLAN.md §3, milestone M3).
 *
 * Takes a manifest that passed the shared schema (src/shared/customCards.ts) and checks it against the
 * engine itself, so that a custom card the engine can't run is refused before any game starts:
 * cards are built and their abilities parsed exactly as in a real game, in a throwaway game.
 */
import { createHash } from "node:crypto";
import { createCardFromJson, type Card } from "@/models/cards";
import { Game } from "@/models/game";
import type { GameParameters } from "@/models/gameParameters";
import { BASE_CARDS } from "@/models/handlers/cardHandler";
import type { SerializedTranslation } from "@/shared/api";
import {
  customCardSlug,
  customIssue,
  customMainLanguage,
  type CustomLanguage,
  type CustomCard,
  type CustomSetIssue,
  type CustomSetManifest,
  type CustomSetRecord,
} from "@/shared/customCards";
import { CardOrigin, CardType, type GenericCardType } from "@/types/cardTypes";

const SEARCH_EXCLUDED_FIELDS = new Set(["front", "back", "origin"]);

/**
 * A card's text for the deck window's search and filters (deck-config-popup.tsx), made from its JSON as
 * data/generateParsableCardMetadata.py makes it for official cards: a string field as is (":word" if it is one word),
 * a number as "field: n", true as ":field", every nested field visited, front, back and origin left out.
 */
export function cardSearchText(value: unknown): string {
  const parts: string[] = [];
  const visit = (current: unknown, field?: string): void => {
    if (current === null || current === undefined) return;
    if (typeof current === "boolean") {
      // As the official index does, whatever its value.
      if (field !== undefined) parts.push(`:${field}`);
      return;
    }
    if (typeof current === "string") {
      parts.push(current.includes(" ") ? current : `:${current}`);
      return;
    }
    if (typeof current === "number") {
      parts.push(field !== undefined ? `${field}: ${current}` : String(current));
      return;
    }
    if (Array.isArray(current)) {
      for (const item of current) visit(item, field);
      return;
    }
    if (typeof current === "object")
      for (const [key, nested] of Object.entries(current)) if (!SEARCH_EXCLUDED_FIELDS.has(key)) visit(nested, key);
  };
  visit(value);
  return parts.join(" ");
}

/**
 * Engine JSON of a custom card, named in its set's main language (`mainLanguage`, the set's first: by default English,
 * or the card's first language). Image URLs are filled in when the set is attached to a room (M4).
 */
export function customCardToEngineJson(setId: string, card: CustomCard, mainLanguage?: CustomLanguage): GenericCardType {
  const main = card.i18n[mainLanguage ?? (card.i18n.en !== undefined ? "en" : customMainLanguage(Object.keys(card.i18n)))]!;
  const common = {
    slug: customCardSlug(setId, card.id),
    origin: CardOrigin.Custom,
    name: main.name,
    ...(main.quote !== undefined ? { quote: main.quote } : {}),
    effectOutcome: [...card.effectOutcome],
    front: "",
    back: "",
    minimumPlayers: card.minimumPlayers,
    // Copies are for the cards of a deck: a character is offered once, and its eternal comes with it.
    ...(card.type === "character" || card.type === "eternal" ? {} : { defaultCount: card.count }),
  };
  switch (card.type) {
    case "character":
      return {
        ...common,
        type: CardType.Character,
        stats: { ...card.stats },
        ...(card.guppy ? { guppy: true as const } : {}),
        ...(card.eternalCard !== undefined
          ? { eternalCard: { type: CardType.Eternal, origin: CardOrigin.Custom, slug: customCardSlug(setId, card.eternalCard) } }
          : {}),
      };
    case "eternal":
      return { ...common, type: CardType.Eternal, ...(card.guppy ? { guppy: true as const } : {}) };
    case "treasure":
      return {
        ...common,
        type: CardType.Treasure,
        subtype: card.subtype,
        ...(card.guppy ? { guppy: true as const } : {}),
        ...(card.eternal ? { eternal: true as const } : {}),
        ...(card.rewards !== undefined ? { rewards: { ...card.rewards } } : {}),
        // "This item can be attacked." (customCards.ts): attacked with these stats (roomEffects.canBeAttackedEffect).
        ...(card.stats !== undefined ? { stats: { ...card.stats } } : {}),
      } as GenericCardType;
    case "loot":
      return {
        ...common,
        type: CardType.Loot,
        ...(card.guppy ? { guppy: true as const } : {}),
        ...(card.trinket ? { trinket: true as const } : {}),
        ...(card.eternal ? { eternal: true as const } : {}),
        // "Ambush" (customCards.ts): the monster it becomes, with these stats and rewards (cardHandler.ambush).
        ...(card.stats !== undefined ? { stats: { ...card.stats } } : {}),
        ...(card.rewards !== undefined ? { rewards: { ...card.rewards } } : {}),
      };
    case "monster":
      return {
        ...common,
        type: CardType.Monster,
        subtype: card.subtype,
        ...(card.stats !== undefined ? { stats: { ...card.stats } } : {}),
        ...(card.rewards !== undefined ? { rewards: { ...card.rewards } } : {}),
        ...(card.indomitable ? { indomitable: true as const } : {}),
        ...(card.eternal ? { eternal: true as const } : {}),
      } as GenericCardType;
    case "room":
      return {
        ...common,
        type: CardType.Room,
        guppy: false,
        // "This room can be attacked." (customCards.ts): attacked with these stats, giving these rewards.
        ...(card.stats !== undefined ? { stats: { ...card.stats } } : {}),
        ...(card.rewards !== undefined ? { rewards: { ...card.rewards } } : {}),
      } as GenericCardType;
  }
}

/** JSON with its keys sorted: the same data gives the same text, whatever the order it was written in. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value).sort().filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(value);
}

/**
 * Hash of a manifest (cards, texts, boxes, everything but the images): a saved game finds its custom set in a room by it
 * (CUSTOM_CARDS_PLAN.md §2.4), even when the set was exported again with other images.
 */
export function customManifestHash(manifest: CustomSetManifest): string {
  return createHash("sha256").update(canonicalJson(manifest)).digest("hex").slice(0, 16);
}

/** The engine cards of custom sets, in order: as the room adds them after the official cards. */
export function customSetCards(sets: readonly Pick<CustomSetRecord, "id" | "manifest">[]): GenericCardType[] {
  return sets.flatMap((set) => set.manifest.cards.map((card) => customCardToEngineJson(set.id, card, customMainLanguage(set.manifest.languages))));
}

/**
 * Gives a game the cards of the custom sets its log records (the "CustomSets" entry), before the deck counts of
 * GameParameters: the same cards, in the same order (and so the same ids), with the same sets left out.
 */
export function applyCustomSetRecords(params: GameParameters, sets: readonly (CustomSetRecord & { enabled: boolean })[]): void {
  for (const set of sets) params.setCustomSetEnabled(set.id, set.enabled, false);
  params.setCards([...BASE_CARDS, ...customSetCards(sets)], false);
  params.setCustomSets(sets.map(({ enabled: _enabled, ...set }) => set));
}

const normalizeName = (name: string): string => name.trim().toLowerCase();

const officialNamesCache = new WeakMap<readonly GenericCardType[], Set<string>>();
/** Names the engine may recognize a card by (e.g. "Pills!", "The Bloat"): custom cards can't take them. */
function officialNames(baseCards: readonly GenericCardType[]): Set<string> {
  let names = officialNamesCache.get(baseCards);
  if (names === undefined) {
    names = new Set(baseCards.flatMap((c) => [c.name, c.flip?.name]).filter((n): n is string => !!n).map(normalizeName));
    officialNamesCache.set(baseCards, names);
  }
  return names;
}

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Builds the card and parses all its abilities, as in a game. Returns the card, or the error. */
function buildAndParse(game: Game, json: GenericCardType): { card: Card } | { error: string } {
  try {
    const card = createCardFromJson(-1, -1, json);
    game.cardHandler.attachEffectsToCard(card, true, true);
    return { card };
  } catch (error) {
    return { error: errorMessage(error) };
  }
}

/**
 * Checks a custom set against the engine and converts it to engine JSON.
 * One issue per problem, grouped by card, so an author can fix everything at once.
 */
export function validateCustomSet(
  manifest: CustomSetManifest,
  baseCards: readonly GenericCardType[] = BASE_CARDS,
): { success: true; cards: GenericCardType[] } | { success: false; issues: CustomSetIssue[] } {
  const issues: CustomSetIssue[] = [];
  const cards: GenericCardType[] = [];
  const names = officialNames(baseCards);
  // Parsing only needs a game to build effects with: nothing of it is kept.
  const game = new Game(`custom-set-validation-${manifest.id}`);

  for (const custom of manifest.cards) {
    const issue = (path: string, message: SerializedTranslation) => issues.push({ cardId: custom.id, path, message });
    // The engine's errors are in English: they stay so, in a message of their own.
    const engineError = (error: string) => customIssue("customIssues.set.engineError", { error });
    const json = customCardToEngineJson(manifest.id, custom, customMainLanguage(manifest.languages));
    cards.push(json);

    if (names.has(normalizeName(json.name)))
      issue(`i18n.${customMainLanguage(manifest.languages)}.name`, customIssue("customIssues.set.officialName", { name: json.name }));

    const built = buildAndParse(game, json);
    if ("error" in built) {
      // Find which abilities fail on their own, to point at them. If none does, the problem is in how they combine.
      const failing = json.effectOutcome!.flatMap((line, index) => {
        const alone = buildAndParse(game, { ...json, effectOutcome: [line] });
        return "error" in alone ? [{ index, error: alone.error }] : [];
      });
      if (failing.length === 0) issue("effectOutcome", engineError(built.error));
      for (const { index, error } of failing) issue(`effectOutcome.${index}`, engineError(error));
      continue; // Without the card, its text regions are unknown.
    }

    // The client highlights box i for text region i: the author places exactly one box per region.
    const regions = built.card.textRegionCount;
    for (const lang of manifest.languages) {
      const boxes = custom.boxes[lang]?.length ?? 0;
      if (boxes !== regions)
        issue(
          `boxes.${lang}`,
          customIssue(regions === 1 ? "customIssues.set.boxCountOne" : "customIssues.set.boxCountOther", { expected: regions, count: boxes, roll: "roll-", chooseOne: "choose one-" }),
        );
    }
  }

  return issues.length === 0 ? { success: true, cards } : { success: false, issues };
}
