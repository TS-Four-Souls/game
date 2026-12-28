import { describe, expect, it } from "bun:test";
import { Game } from "@/models/game";
import { GameParameters } from "@/models/gameParameters";
import { BASE_CARDS, BASE_CARD_SETS } from "@/models/handlers/cardHandler";
import { CardOrigin, CardType, type GenericCardType } from "@/types/cardTypes";
import type { DeckConfigPatch } from "@/shared/api";

const CUSTOM_SLUG = "custom-abc123-lucky_coin";

const customLoot = {
  slug: CUSTOM_SLUG,
  origin: CardOrigin.Custom,
  type: CardType.Loot,
  name: "Lucky Coin",
  effectOutcome: ["Gain 3¢."],
  front: "",
  back: "",
  minimumPlayers: 1,
} as GenericCardType;

const roomCards = [...BASE_CARDS, customLoot];

describe("Cards of a room", () => {
  it("defaults to the official cards", () => {
    const params = new GameParameters(() => {});
    expect(params.cards).toBe(BASE_CARDS);
    expect(params.cardSets).toBe(BASE_CARD_SETS);
  });

  it("offers custom cards in the deck parameters", () => {
    const params = new GameParameters(() => {});
    let changes = 0;
    const onChange = () => changes++;
    const withChanges = new GameParameters(onChange);
    withChanges.setCards(roomCards);
    expect(changes).toBe(1);

    params.setCards(roomCards);
    const offered = params.loot.cardsParam.find((c) => c.card.slug === CUSTOM_SLUG);
    expect(offered).toBeDefined();
    expect(offered!.param.value).toBe(1);
    expect(params.monster.cardsParam.some((c) => c.card.slug === CUSTOM_SLUG)).toBe(false);
  });

  it("keeps the global ids of official cards", () => {
    const params = new GameParameters(() => {});
    params.setCards(roomCards);
    const ids = (sets: typeof BASE_CARD_SETS) =>
      new Map(Object.values(sets).flatMap((set) => (set.cards as { slug: string; globalId: number }[]).map((card) => [`${card.slug}#${card.globalId}`, card.globalId])));
    const before = ids(BASE_CARD_SETS);
    const after = ids(params.cardSets);
    for (const key of before.keys()) expect(after.has(key)).toBe(true);
  });

  it("does not leak custom cards to other rooms", () => {
    const room1 = new GameParameters(() => {});
    room1.setCards(roomCards);
    const room2 = new GameParameters(() => {});
    expect(room2.loot.cardsParam.some((c) => c.card.slug === CUSTOM_SLUG)).toBe(false);
    expect(BASE_CARDS.some((c) => c.slug === CUSTOM_SLUG)).toBe(false);
  });

  it("keeps expansion toggles when the cards change", () => {
    const params = new GameParameters(() => {});
    params.setParameterByKey("decksConfig", { useFSP2Cards: { text: "", value: false } } as DeckConfigPatch);
    params.setCards(roomCards);
    const fsp2 = params.loot.cardsParam.filter((c) => c.card.slug.startsWith("fsp2-"));
    expect(fsp2.length).toBeGreaterThan(0);
    expect(fsp2.every((c) => c.param.value === 0)).toBe(true);
  });

  it("is copied to the game, whose decks contain the custom cards", () => {
    const params = new GameParameters(() => {});
    params.setCards(roomCards);
    params.loot.setCardParameter(CUSTOM_SLUG, 3);

    const game = new Game("custom-room-cards", params);
    expect(game.gameParameters.cards).toBe(roomCards);
    expect(game.gameParameters.loot.cardsParam.find((c) => c.card.slug === CUSTOM_SLUG)?.param.value).toBe(3);

    game.cardHandler.setupDecks();
    const inDeck = game.decks.loot.cards.filter((c) => c.slug === CUSTOM_SLUG);
    expect(inDeck.length).toBe(3);
  });
});
