import { describe, expect, it } from "bun:test";
import { createCardFromJson, type Card, type ItemCard, type LootCard, type MonsterCard } from "@/models/cards";
import { cardSearchText, customCardToEngineJson, validateCustomSet } from "@/models/customSets";
import { Game } from "@/models/game";
import { GameParameters } from "@/models/gameParameters";
import { BASE_CARDS } from "@/models/handlers/cardHandler";
import { customSetManifestSchema, type CustomSetManifest } from "@/shared/customCards";
import { englishIssues } from "@/utils/englishMessages";
import { withNumberBoxes } from "./customSetFixtures";
import { setupTestGame } from "./testHelpers";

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
  const languages = Array.isArray(extra.languages) ? (extra.languages as string[]) : ["en"];
  return customSetManifestSchema.parse({ formatVersion: 1, id: "abc123", name: "Test", languages, ...extra, cards: withNumberBoxes(cards, languages) });
}

function issuesOf(m: CustomSetManifest) {
  const result = validateCustomSet(m);
  if (result.success) throw new Error("Expected the set to be rejected");
  return englishIssues(result.issues, { strict: true });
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
    const m = manifest([card("a", { effectOutcome: ["[Tap Effect] Loot 1.", "[Paid Effect] Pay 1¢:\nSummon a dragon."], boxes: { en: boxes(2) } })]);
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

describe("Custom card tags in a game", () => {
  it("plays them: an ambush loot card, an eternal treasure, an eternal event that becomes an item, an indomitable monster", async () => {
    const stats = (healthPoints: number) => ({ healthPoints, attackPoints: 1, evasionPoints: 2 });
    const result = validateCustomSet(manifest([
      card("butt", { effectOutcome: ["Ambush"], stats: stats(8), rewards: { coin: 13 } }),
      card("sack", { type: "treasure", subtype: "paidtreasure", eternal: true, effectOutcome: ["[Tap Effect] Loot 1."] }),
      card("idol", {
        type: "monster", subtype: "gevent", eternal: true, boxes: { en: boxes(2) },
        effectOutcome: ["When this enters play, it becomes an item. The active player gains it.", "[Tap Effect] Gain 1¢."],
      }),
      card("gorm", { type: "monster", subtype: "boss", indomitable: true, effectOutcome: [], boxes: { en: [] }, stats: stats(5), rewards: { soul: 1 } }),
    ]));
    if (!result.success) throw new Error(JSON.stringify(result.issues));
    const { game, player1: p1 } = await setupTestGame({
      characters: ["fsp2-guppy", "b2-lilith"], monsters: ["b2-fly", "b2-fatty"], monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"], playerCount: 2,
    });
    game.resetStack();
    game.resetCallbacks();
    const drain = async () => { for (let i = 0; i < 30 && !game.stack.isEmpty(); i++) await game.actions.resolveStack(); };
    const make = <T extends Card>(id: string): T => {
      const json = result.cards.find((c) => c.slug === `custom-abc123-${id}`)!;
      const c = game.cardHandler.copyCard(createCardFromJson(-1, -1, json)) as T;
      game.cardHandler.ensureEffectsAttached(c);
      return c;
    };

    // Ambush: played, it is a monster in a slot, with its stats, that the active player must attack.
    const butt = make<LootCard>("butt");
    game.cardHandler.addCardToHand(p1, butt);
    game.entityHandler.addLootPlay(p1, 1);
    game.actions.playCard(p1, p1.hand.length - 1, []);
    await drain();
    const ambush = game.monsters.find((m) => m.card.slug === "custom-abc123-butt")!;
    expect(ambush).toBeDefined();
    expect([ambush.healthPoints, ambush.attackPoints, ambush.evasion]).toEqual([8, 1, 2]);
    expect(p1.hasAttackRequirement).toBe(true);

    // Eternal treasure.
    const sack = make<ItemCard>("sack");
    game.cardHandler.addInPlay(p1, sack);
    expect(sack.eternal).toBe(true);

    // An eternal event that becomes an item: the active player gains an eternal item.
    const idol = make<MonsterCard>("idol");
    game.encounters.forceSetMonsterAtSlot(0, idol);
    await drain();
    const gained = p1.inPlay.find((c) => c.name === "Custom idol");
    expect(gained).toBeDefined();
    expect(gained!.eternal).toBe(true);

    // Indomitable: drawn for a slot, it goes into a new one.
    const gorm = make<MonsterCard>("gorm");
    expect(gorm.indomitable).toBe(true);
    const slots = game.encounters._slots.length;
    game.decks.monster.addTopPosition(gorm);
    expect(game.encounters.draw(1)).toBe(false);
    expect(game.encounters._slots.length).toBe(slots + 1);
    expect(game.monsters.some((m) => m.card === gorm)).toBe(true);
  });

  it("plays an eternal monster that becomes an item when it dies, and counts a guppy character for the Soul of Guppy", async () => {
    const result = validateCustomSet(manifest([
      card("peep", {
        type: "monster", subtype: "boss", eternal: true, stats: { healthPoints: 1, attackPoints: 1, evasionPoints: 5 }, rewards: { loot: 1 },
        effectOutcome: ["When this dies, it becomes an item with \"+1 [HP] \" and loses all other abilities. The active player gains this."],
      }),
      card("fishy", { type: "character", guppy: true, effectOutcome: ["[Tap Effect] Loot 1."], stats: { healthPoints: 2, attackPoints: 1 } }),
      card("fin", { type: "treasure", subtype: "ptreasure", guppy: true, effectOutcome: ["+1 [ATK]"] }),
    ]));
    if (!result.success) throw new Error(JSON.stringify(result.issues));
    const { game, player1: p1, player2 } = await setupTestGame({
      characters: ["b2-isaac", "b2-lilith"], monsters: ["b2-fly", "b2-fatty"], monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"], playerCount: 2,
    });
    game.resetStack();
    game.resetCallbacks();
    const drain = async () => { for (let i = 0; i < 30 && !game.stack.isEmpty(); i++) await game.actions.resolveStack(); };
    const make = <T extends Card>(id: string): T => {
      const json = result.cards.find((c) => c.slug === `custom-abc123-${id}`)!;
      const c = game.cardHandler.copyCard(createCardFromJson(-1, -1, json)) as T;
      game.cardHandler.ensureEffectsAttached(c);
      return c;
    };

    // Killed, it becomes an item of the active player, and the item is eternal.
    const peep = make<MonsterCard>("peep");
    game.encounters.forceSetMonsterAtSlot(0, peep);
    await drain();
    const mob = game.monsters.find((m) => m.card === peep)!;
    game.entityHandler.kill(p1, mob, { card: peep, visualEffectBox: null } as never);
    await drain();
    const item = p1.inPlay.find((c) => c.name === "Custom peep");
    expect(item).toBeDefined();
    expect(item!.eternal).toBe(true);

    // A guppy character and one guppy item make two: the Soul of Guppy.
    const p2 = player2!;
    const soulOfGuppy = () => p2.souls.some((c) => c.slug === "b2-soul_of_guppy");
    p2.character = make<ItemCard>("fishy") as never;
    expect(soulOfGuppy()).toBe(false);
    game.cardHandler.addInPlay(p2, make<ItemCard>("fin"));
    await drain();
    expect(soulOfGuppy()).toBe(true);
  });
});

describe("Custom cards in the deck window's search", () => {
  it("get the same search text as official cards: type, subtype, rewards, stats, tags, minimum players", () => {
    const m = manifest([
      card("blob", { type: "monster", subtype: "bmonster", effectOutcome: [], boxes: { en: [] }, stats: { healthPoints: 3, attackPoints: 1, evasionPoints: 4 }, rewards: { soul: 1, coin: 2 } }),
      card("fin", { type: "treasure", subtype: "ptreasure", guppy: true, minimumPlayers: 3, effectOutcome: ["+1 [ATK]"] }),
    ]);
    const [blob, fin] = m.cards.map((c) => cardSearchText(customCardToEngineJson(m.id, c)));
    expect(blob).toBe(":custom-abc123-blob Custom blob minimumPlayers: 1 defaultCount: 1 :monster :bmonster healthPoints: 3 attackPoints: 1 evasionPoints: 4 soul: 1 coin: 2");
    for (const word of [":treasure", ":ptreasure", ":guppy", "minimumPlayers: 3", "+1 [ATK]"]) expect(fin).toContain(word);
  });
});

