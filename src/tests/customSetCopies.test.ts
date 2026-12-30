import { describe, expect, it } from "bun:test";
import type { Card, ItemCard } from "@/models/cards";
import { validateCustomSet } from "@/models/customSets";
import { Game } from "@/models/game";
import { GameParameters } from "@/models/gameParameters";
import { BASE_CARDS } from "@/models/handlers/cardHandler";
import { validateCustomSetManifest, type CustomSetManifest } from "@/shared/customCards";
import type { GenericCardType } from "@/types/cardTypes";
import { lootCard, manifest } from "./customSetFixtures";
import { setupTestGame } from "./testHelpers";

/**
 * Copies of custom cards: a card's `count` is its default number of copies in its deck (the deck window's default, as
 * `defaultCount` of an official card file), not several cards.
 */

const box = { top: 0.62, bottom: 0.07, left: 0.09, right: 0.08 };

/** A set's engine cards, as a room gets them: parsed (defaults applied) and checked. */
function setCards(id: string, cards: unknown[]): GenericCardType[] {
  const parsed = validateCustomSetManifest(manifest(id, cards));
  if (!parsed.success) throw new Error(JSON.stringify(parsed.issues));
  const validated = validateCustomSet(parsed.manifest as CustomSetManifest);
  if (!validated.success) throw new Error(JSON.stringify(validated.issues));
  return validated.cards;
}

const COPIES = () =>
  setCards("copies", [
    lootCard("zap", { count: 3 }),
    lootCard("spare", { count: 0, effectOutcome: ["Loot 1."] }),
    lootCard("sack", { type: "treasure", subtype: "atreasure", count: 2, effectOutcome: ["[Tap Effect] Gain 1¢."] }),
    lootCard("blob", { type: "monster", subtype: "bmonster", count: 2, effectOutcome: [], boxes: { en: [] }, stats: { healthPoints: 2, attackPoints: 1, evasionPoints: 3 }, rewards: { coin: 1 } }),
  ]);

const slug = (cardId: string, set = "copies") => `custom-${set}-${cardId}`;

function roomParams(cards: readonly GenericCardType[]): GameParameters {
  const params = new GameParameters(() => {});
  params.setCards([...BASE_CARDS, ...cards], false);
  return params;
}

const countOf = (params: GameParameters, deck: "loot" | "treasure" | "monster", cardSlug: string) =>
  params[deck].cardsParam.find((c) => c.card.slug === cardSlug)?.param.value;
const sum = (params: GameParameters, deck: "loot" | "treasure" | "monster") => params[deck].cardsParam.reduce((t, c) => t + c.param.value, 0);

describe("Copies of custom cards", () => {
  it("are offered with their count, and built as that many distinct cards", () => {
    const params = roomParams(COPIES());
    expect(countOf(params, "loot", slug("zap"))).toBe(3);
    expect(countOf(params, "loot", slug("spare"))).toBe(0);
    expect(countOf(params, "treasure", slug("sack"))).toBe(2);
    expect(countOf(params, "monster", slug("blob"))).toBe(2);
    for (const deck of ["loot", "treasure", "monster"] as const) expect(params[deck].total).toBe(sum(params, deck));

    const game = new Game("custom-copies", params);
    game.cardHandler.setupDecks();
    const inDeck = (deck: { cards: Card[] }, cardSlug: string) => deck.cards.filter((c) => c.slug === cardSlug);
    const zaps = inDeck(game.decks.loot, slug("zap"));
    expect(zaps).toHaveLength(3);
    // Each copy is a card of its own: its own object and ids, found by its id.
    expect(new Set(zaps).size).toBe(3);
    expect(new Set(zaps.map((c) => c.id)).size).toBe(3);
    expect(new Set(zaps.map((c) => c.globalId)).size).toBe(3);
    for (const zap of zaps) expect(game.cardHandler.getCardByGlobalId(zap.globalId)).toBe(zap);
    expect(inDeck(game.decks.loot, slug("spare"))).toHaveLength(0);
    expect(inDeck(game.decks.treasure, slug("sack"))).toHaveLength(2);
    expect(inDeck(game.decks.monster, slug("blob"))).toHaveLength(2);
  });

  it("follow the deck window, and reset to their count", () => {
    const params = roomParams(COPIES());
    params.loot.setCardParameter(slug("zap"), 5);
    params.loot.setCardParameter(slug("spare"), 2);
    expect(params.loot.total).toBe(sum(params, "loot"));
    const game = new Game("custom-copies-changed", params);
    game.cardHandler.setupDecks();
    expect(game.decks.loot.cards.filter((c) => c.slug === slug("zap"))).toHaveLength(5);
    expect(game.decks.loot.cards.filter((c) => c.slug === slug("spare"))).toHaveLength(2);

    // "Reset" gives each card its count back, and the deck's total is their sum.
    params.reset();
    expect(countOf(params, "loot", slug("zap"))).toBe(3);
    expect(countOf(params, "loot", slug("spare"))).toBe(0);
    for (const deck of ["loot", "treasure", "monster"] as const) expect(params[deck].total).toBe(sum(params, deck));
  });

  it("are kept by a saved deck configuration", () => {
    const cards = COPIES();
    const params = roomParams(cards);
    params.loot.setCardParameter(slug("zap"), 7);
    const saved = params.loot.json();
    const again = roomParams(cards);
    again.loot.applyDeckConfig(saved);
    expect(countOf(again, "loot", slug("zap"))).toBe(7);
    expect(again.loot.total).toBe(params.loot.total);
  });

  it("are never merged with another set's card of the same name and text", () => {
    const twin = (set: string) => setCards(set, [lootCard("coin", { count: 2, i18n: { en: { name: "Twin Coin" } }, boxes: { en: [box] } })]);
    const params = roomParams([...twin("first1"), ...twin("second")]);
    expect(countOf(params, "loot", slug("coin", "first1"))).toBe(2);
    expect(countOf(params, "loot", slug("coin", "second"))).toBe(2);
    const game = new Game("custom-copies-twins", params);
    game.cardHandler.setupDecks();
    for (const set of ["first1", "second"]) expect(game.decks.loot.cards.filter((c) => c.slug === slug("coin", set))).toHaveLength(2);
  });

  it("are used on their own: two copies of an item in play", async () => {
    // Seeded: with a random setup, a copy was sometimes dealt to a shop slot, not left in the deck.
    const { game, player1 } = await setupTestGame({ randomSeed: "custom-copies-sack", characters: ["b2-isaac", "b2-lilith"], customCards: COPIES() });
    const deck = game.decks.treasure as unknown as { getCard(f: (c: Card) => boolean): Card | undefined };
    const first = deck.getCard((c) => c.slug === slug("sack")) as ItemCard;
    const second = deck.getCard((c) => c.slug === slug("sack")) as ItemCard;
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    game.cardHandler.addInPlay(player1, first);
    game.cardHandler.addInPlay(player1, second);
    const resolveAll = async () => { for (let i = 0; i < 20 && !game.stack.isEmpty(); i++) await game.actions.resolveStack(); };

    const coins = player1.coins;
    await game.actions.activateItemAtIndex(player1, player1.inPlay.indexOf(first));
    await resolveAll();
    expect(player1.coins).toBe(coins + 1);
    expect(first.charged).toBe(false);
    expect(second.charged).toBe(true);
    await game.actions.activateItemAtIndex(player1, player1.inPlay.indexOf(second));
    await resolveAll();
    expect(player1.coins).toBe(coins + 2);
    expect(second.charged).toBe(false);
  });
});

describe("Copies of custom characters and eternals", () => {
  it("are one: a character is offered once, its eternal comes with it", () => {
    const cards = setCards("heroes", [
      lootCard("hero", { type: "character", count: 3, effectOutcome: ["[Tap Effect] Play an additional loot card this turn."], stats: { healthPoints: 2, attackPoints: 1 }, eternalCard: "relic" }),
      lootCard("relic", { type: "eternal", count: 4, effectOutcome: ["[Tap Effect] Loot 1."] }),
    ]);
    expect(cards.map((c) => c.defaultCount)).toEqual([undefined, undefined]);
    const params = roomParams(cards);
    expect(params.character.cardsParam.find((c) => c.card.slug === slug("hero", "heroes"))?.param.value).toBe(1);
  });
});
