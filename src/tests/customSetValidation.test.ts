import { describe, expect, it } from "bun:test";
import { customCardToEngineJson, validateCustomSet } from "@/models/customSets";
import { Game } from "@/models/game";
import { GameParameters } from "@/models/gameParameters";
import { BASE_CARDS } from "@/models/handlers/cardHandler";
import { customSetManifestSchema, type CustomSetManifest } from "@/shared/customCards";

const box = { top: 0.62, bottom: 0.07, left: 0.09, right: 0.08 };
const boxes = (n: number) => Array.from({ length: n }, () => box);

const BLANK_RUNE_TEXT =
  "Roll-\n1: Each player gains 1¢.\n2: Each player loots 2.\n3: Each player takes 3 damage.\n4: Each player gains 4¢.\n5: Each player loots 5.\n6: Each player gains 6¢.";

function card(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    type: "loot",
    effectOutcome: ["Deal 1 damage to a Monster or Player."],
    boxes: { en: boxes(1) },
    i18n: { en: { name: `Custom ${id}` } },
    ...extra,
  };
}

function manifest(cards: unknown[], extra: Record<string, unknown> = {}): CustomSetManifest {
  return customSetManifestSchema.parse({ formatVersion: 1, id: "abc123", name: "Test", languages: ["en"], cards, ...extra });
}

function issuesOf(m: CustomSetManifest) {
  const result = validateCustomSet(m);
  if (result.success) throw new Error("Expected the set to be rejected");
  return result.issues;
}

describe("Custom set validation", () => {
  it("accepts a set with every card type and converts it to engine JSON", () => {
    const m = manifest([
      card("hero", { type: "character", effectOutcome: ["[Tap Effect] Play an additional loot card this turn."], stats: { healthPoints: 2, attackPoints: 1 }, eternalCard: "relic" }),
      card("relic", { type: "eternal", effectOutcome: ["[Tap Effect] Choose a dice roll. Its controller rerolls it.", "At the end of your turn, recharge this."], boxes: { en: boxes(2) } }),
      card("item", { type: "treasure", subtype: "atreasure", effectOutcome: ["[Tap Effect] Loot 1."] }),
      card("bomb", { count: 4 }),
      card("blob", { type: "monster", subtype: "bmonster", effectOutcome: [], boxes: { en: [] }, stats: { healthPoints: 3, attackPoints: 1, evasionPoints: 4 }, rewards: { coin: 3 } }),
      card("cellar", { type: "room", effectOutcome: [], boxes: { en: [] } }),
    ]);
    const result = validateCustomSet(m);
    expect(result).toMatchObject({ success: true });
    if (!result.success) return;
    expect(result.cards.map((c) => c.slug)).toEqual([
      "custom-abc123-hero", "custom-abc123-relic", "custom-abc123-item", "custom-abc123-bomb", "custom-abc123-blob", "custom-abc123-cellar",
    ]);
    expect(result.cards[0]).toMatchObject({ origin: "custom", name: "Custom hero", eternalCard: { slug: "custom-abc123-relic" } });
    expect(result.cards[3]!.defaultCount).toBe(4);
  });

  it("counts one box per line of a roll ability", () => {
    expect(validateCustomSet(manifest([card("rune", { effectOutcome: [BLANK_RUNE_TEXT], boxes: { en: boxes(6) } })])).success).toBe(true);
    const issues = issuesOf(manifest([card("rune", { effectOutcome: [BLANK_RUNE_TEXT], boxes: { en: boxes(1) } })]));
    expect(issues).toEqual([expect.objectContaining({ cardId: "rune", path: "boxes.en", message: expect.stringContaining("Expected 6 boxes") })]);
  });

  it("checks the boxes of every declared language", () => {
    const m = manifest(
      [card("a", { i18n: { en: { name: "Custom a" }, fr: { name: "Perso a" } }, boxes: { en: boxes(1), fr: boxes(2) } })],
      { languages: ["en", "fr"] },
    );
    expect(issuesOf(m)).toEqual([expect.objectContaining({ cardId: "a", path: "boxes.fr" })]);
  });

  it("points at the active ability that can't be parsed", () => {
    const m = manifest([card("a", { effectOutcome: ["[Tap Effect] Loot 1.", "[Tap Effect] Summon a dragon."], boxes: { en: boxes(2) } })]);
    expect(issuesOf(m)).toEqual([
      expect.objectContaining({ cardId: "a", path: "effectOutcome.1", message: expect.stringContaining("Could not parse effect") }),
    ]);
  });

  it("refuses a passive ability that can't be parsed instead of skipping it", () => {
    const m = manifest([card("a", { type: "treasure", subtype: "ptreasure", effectOutcome: ["At the start of your turn, summon a dragon."] })]);
    expect(issuesOf(m)).toEqual([expect.objectContaining({ cardId: "a", path: "effectOutcome.0" })]);
  });

  it("refuses a line break outside a roll or choose one ability", () => {
    const m = manifest([card("a", { effectOutcome: ["Loot 1-\nGain 3¢."] })]);
    expect(issuesOf(m)).toEqual([expect.objectContaining({ cardId: "a", path: "effectOutcome.0" })]);
  });

  it("refuses the name of an official card, whatever the case", () => {
    const issues = issuesOf(manifest([card("a", { i18n: { en: { name: "pills!" } } })]));
    expect(issues).toEqual([expect.objectContaining({ cardId: "a", path: "i18n.en.name" })]);
  });

  it("reports every problem of every card at once", () => {
    const m = manifest([
      card("a", { i18n: { en: { name: "Bomb!" } }, boxes: { en: boxes(3) } }),
      card("b", { effectOutcome: ["Summon a dragon."] }),
    ]);
    const issues = issuesOf(m);
    expect(issues.map((i) => `${i.cardId}:${i.path}`).toSorted()).toEqual(["a:boxes.en", "a:i18n.en.name", "b:effectOutcome.0"]);
  });

  it("validated cards can be put in a room and played from a deck", () => {
    const result = validateCustomSet(manifest([card("bomb", { count: 2 })]));
    if (!result.success) throw new Error("Expected the set to be accepted");
    const params = new GameParameters(() => {});
    params.setCards([...BASE_CARDS, ...result.cards]);
    expect(params.loot.cardsParam.find((c) => c.card.slug === "custom-abc123-bomb")?.param.value).toBe(2);

    const game = new Game("custom-set-validation-game", params);
    game.cardHandler.setupDecks();
    const inDeck = game.decks.loot.cards.filter((c) => c.slug === "custom-abc123-bomb");
    expect(inDeck.length).toBe(2);
    game.cardHandler.ensureEffectsAttached(inDeck[0]!);
    expect(inDeck[0]!.activeEffectList.length).toBeGreaterThan(0);
  });

  it("converts without sharing arrays with the manifest", () => {
    const m = manifest([card("a")]);
    const json = customCardToEngineJson(m.id, m.cards[0]!);
    json.effectOutcome!.push("x");
    expect(m.cards[0]!.effectOutcome.length).toBe(1);
  });
});
