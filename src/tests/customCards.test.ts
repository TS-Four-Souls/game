import { describe, expect, it } from "bun:test";
import {
  CUSTOM_CARD_LIMITS,
  customCardOrientation,
  customCardSlug,
  isCustomSlug,
  parseCustomCardSlug,
  validateCustomSetManifest,
} from "@/shared/customCards";

const box = { top: 0.62, bottom: 0.07, left: 0.09, right: 0.08 };

function loot(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    type: "loot",
    effectOutcome: ["Gain 3¢."],
    boxes: { en: [box] },
    i18n: { en: { name: "Lucky Coin" } },
    ...extra,
  };
}

function set(cards: unknown[], extra: Record<string, unknown> = {}) {
  return { formatVersion: 1, id: "abc123", name: "Test Set", languages: ["en"], cards, ...extra };
}

function issues(input: unknown) {
  const result = validateCustomSetManifest(input);
  if (result.success) throw new Error("Expected the manifest to be rejected");
  return result.issues;
}

describe("Custom card slugs", () => {
  it("round-trips set and card ids", () => {
    const slug = customCardSlug("abc123", "lucky_coin");
    expect(slug).toBe("custom-abc123-lucky_coin");
    expect(isCustomSlug(slug)).toBe(true);
    expect(parseCustomCardSlug(slug)).toEqual({ setId: "abc123", cardId: "lucky_coin" });
  });

  it("rejects official and malformed slugs", () => {
    expect(isCustomSlug("b2-bomb")).toBe(false);
    expect(parseCustomCardSlug("b2-bomb")).toBeNull();
    expect(parseCustomCardSlug("custom-abc123")).toBeNull();
    expect(parseCustomCardSlug("custom-ABC123-x")).toBeNull();
    expect(parseCustomCardSlug("custom-abc123-Bad-Id")).toBeNull();
  });

  it("only rooms are landscape", () => {
    expect(customCardOrientation({ type: "room" })).toBe("landscape");
    expect(customCardOrientation({ type: "loot" })).toBe("portrait");
  });
});

describe("Custom set manifest", () => {
  it("accepts a minimal set and fills defaults", () => {
    const result = validateCustomSetManifest(set([loot("lucky_coin", { effectOutcome: undefined })]));
    expect(result.success).toBe(true);
    if (!result.success) return;
    const card = result.manifest.cards[0]!;
    expect(card.count).toBe(1);
    expect(card.minimumPlayers).toBe(1);
    expect(card.effectOutcome).toEqual([]);
  });

  it("accepts every supported card type", () => {
    const common = { boxes: { en: [box] }, i18n: { en: { name: "X" } } };
    const result = validateCustomSetManifest(
      set([
        { ...common, id: "hero", type: "character", stats: { healthPoints: 2, attackPoints: 1 }, eternalCard: "relic" },
        { ...common, id: "relic", type: "eternal" },
        { ...common, id: "item", type: "treasure", subtype: "ptreasure" },
        { ...common, id: "coin", type: "loot", trinket: true },
        { ...common, id: "blob", type: "monster", subtype: "boss", stats: { healthPoints: 999, attackPoints: 0, evasionPoints: 6 }, rewards: { soul: 1 } },
        { ...common, id: "storm", type: "monster", subtype: "bevent" },
        { ...common, id: "cellar", type: "room" },
      ]),
    );
    expect(result).toMatchObject({ success: true });
  });

  it("refuses bonus souls", () => {
    expect(issues(set([loot("soul", { type: "bsoul" })])).length).toBeGreaterThan(0);
  });

  it("bounds stats to 0-999 and evasion to 1-6", () => {
    const monster = (stats: Record<string, number>) =>
      set([loot("m", { type: "monster", subtype: "bmonster", effectOutcome: [], stats })]);
    expect(validateCustomSetManifest(monster({ healthPoints: 999, attackPoints: 0, evasionPoints: 1 })).success).toBe(true);
    expect(validateCustomSetManifest(monster({ healthPoints: 1000, attackPoints: 1, evasionPoints: 3 })).success).toBe(false);
    expect(validateCustomSetManifest(monster({ healthPoints: 2, attackPoints: 1, evasionPoints: 7 })).success).toBe(false);
    expect(validateCustomSetManifest(monster({ healthPoints: 2, attackPoints: 1, evasionPoints: 0 })).success).toBe(false);
  });

  it("requires stats on attackable monsters only", () => {
    const noStats = set([loot("m", { type: "monster", subtype: "hmonster" })]);
    expect(issues(noStats)[0]).toMatchObject({ cardId: "m", path: "stats" });
    const eventWithStats = set([loot("e", { type: "monster", subtype: "gevent", stats: { healthPoints: 1 } })]);
    expect(issues(eventWithStats)[0]).toMatchObject({ cardId: "e", path: "stats" });
  });

  it("requires stats on a room or item that can be attacked, and only there", () => {
    const stats = { healthPoints: 9, attackPoints: 1, evasionPoints: 3 };
    const gus = (extra: Record<string, unknown>) => set([loot("gus", { type: "room", effectOutcome: ["This room can be attacked."], ...extra })]);
    expect(validateCustomSetManifest(gus({ stats, rewards: { soul: 1 } })).success).toBe(true);
    expect(issues(gus({}))[0]).toMatchObject({ cardId: "gus", path: "stats" });
    expect(issues(gus({ stats: { healthPoints: 9, attackPoints: 1 } }))[0]).toMatchObject({ cardId: "gus", path: "stats" });
    const revenant = (extra: Record<string, unknown>) => set([loot("rev", { type: "treasure", subtype: "ptreasure", ...extra })]);
    expect(validateCustomSetManifest(revenant({ effectOutcome: ["This item can be attacked."], stats, rewards: { loot: 2 } })).success).toBe(true);
    expect(issues(revenant({ effectOutcome: ["This item can be attacked."] }))[0]).toMatchObject({ cardId: "rev", path: "stats" });
    // Stats without the ability: nothing would use them.
    expect(issues(revenant({ stats }))[0]).toMatchObject({ cardId: "rev", path: "stats" });
    expect(issues(set([loot("r", { type: "room", stats })]))[0]).toMatchObject({ cardId: "r", path: "stats" });
  });

  it("gives a soul's ability only to an attackable monster that gives a soul", () => {
    const stats = { healthPoints: 3, attackPoints: 1, evasionPoints: 3 };
    const delirium = (extra: Record<string, unknown>) =>
      set([loot("d", { type: "monster", subtype: "boss", effectOutcome: ["While you control this soul, your death penalty item is chosen at random."], stats, ...extra })]);
    expect(validateCustomSetManifest(delirium({ rewards: { soul: 1, coin: 3 } })).success).toBe(true);
    expect(issues(delirium({ rewards: { coin: 3 } }))[0]).toMatchObject({ cardId: "d", path: "rewards.soul" });
    expect(issues(delirium({}))[0]).toMatchObject({ cardId: "d", path: "rewards.soul" });
  });

  it("tags eternal a treasure, a trinket, or a loot card or an event that becomes an item", () => {
    const ok = (card: Record<string, unknown>) => expect(validateCustomSetManifest(set([card])).success).toBe(true);
    ok(loot("sack", { type: "treasure", subtype: "paidtreasure", eternal: true, effectOutcome: ["[Tap Effect] Loot 1."] })); // Keeper's Sack
    ok(loot("tick", { trinket: true, eternal: true, effectOutcome: ["+1 [ATK]"] })); // Tick
    ok(loot("pill", { eternal: true, effectOutcome: ["This becomes an item with \"+1 [ATK] .\"\nGain it."] }));
    const idol = ["When this enters play, it becomes an item. The active player gains it.", "[Tap Effect] Gain 1¢."];
    ok(loot("idol", { type: "monster", subtype: "gevent", eternal: true, effectOutcome: idol, boxes: { en: [box, box] } })); // Golden Idol
    expect(issues(set([loot("coin", { eternal: true })]))[0]).toMatchObject({ cardId: "coin", path: "eternal" });
    expect(issues(set([loot("ev", { type: "monster", subtype: "bevent", eternal: true, effectOutcome: ["Each player takes 1 damage."] })]))[0])
      .toMatchObject({ cardId: "ev", path: "eternal" });
    const stats = { healthPoints: 3, attackPoints: 1, evasionPoints: 3 };
    expect(issues(set([loot("fly", { type: "monster", subtype: "bmonster", eternal: true, stats })]))[0]).toMatchObject({ cardId: "fly", path: "eternal" });
    expect(issues(set([loot("r", { type: "room", eternal: true })]))[0]).toMatchObject({ cardId: "r" });
  });

  it("refuses what the engine wouldn't run: \"ambush\" written otherwise, guppy that can't count, a soul's ability off a monster", () => {
    const stats = { healthPoints: 8, attackPoints: 1, evasionPoints: 2 };
    expect(issues(set([loot("butt", { effectOutcome: ["ambush"], stats })]))[0]).toMatchObject({ cardId: "butt", path: "effectOutcome" });
    expect(issues(set([loot("coin", { guppy: true })]))[0]).toMatchObject({ cardId: "coin", path: "guppy" });
    expect(validateCustomSetManifest(set([loot("hair", { guppy: true, trinket: true, effectOutcome: ["+1 [ATK]"] })])).success).toBe(true);
    // An eternal loot card needs "This becomes an item with": the event's wording does nothing on it.
    expect(issues(set([loot("idol", { eternal: true, effectOutcome: ["When this enters play, it becomes an item. The active player gains it."] })]))[0])
      .toMatchObject({ cardId: "idol", path: "eternal" });
    expect(issues(set([loot("t", { trinket: true, effectOutcome: ["This item can be attacked."] })]))[0]).toMatchObject({ cardId: "t", path: "effectOutcome" });
    expect(issues(set([loot("s", { type: "treasure", subtype: "ptreasure", effectOutcome: ["While you control this soul, +1 [ATK]."] })]))[0])
      .toMatchObject({ cardId: "s", path: "effectOutcome" });
    // Anywhere in the ability, as the parser reads it (Delirium's wording).
    const delirium = ["Each time you would deal damage while you control this soul, roll-\n1: Prevent that damage."];
    expect(issues(set([loot("d", { type: "monster", subtype: "boss", effectOutcome: delirium, stats, rewards: { coin: 3 }, boxes: { en: [box, box] } })]))[0])
      .toMatchObject({ cardId: "d", path: "rewards.soul" });
    expect(issues(set([loot("r", { type: "treasure", subtype: "ptreasure", stats })]))[0]?.message).toContain("Only an item that can be attacked");
  });

  it("tags indomitable only a monster that can be attacked", () => {
    const stats = { healthPoints: 3, attackPoints: 1, evasionPoints: 3 };
    expect(validateCustomSetManifest(set([loot("boss", { type: "monster", subtype: "boss", indomitable: true, stats })])).success).toBe(true);
    expect(issues(set([loot("ev", { type: "monster", subtype: "gevent", indomitable: true })]))[0]).toMatchObject({ cardId: "ev", path: "indomitable" });
  });

  it("gives an ambush loot card the stats and rewards of the monster it becomes, and only it", () => {
    const stats = { healthPoints: 8, attackPoints: 1, evasionPoints: 2 };
    const butt = (extra: Record<string, unknown>) => set([loot("butt", { effectOutcome: ["Ambush"], ...extra })]);
    expect(validateCustomSetManifest(butt({ stats, rewards: { coin: 13 } })).success).toBe(true);
    expect(issues(butt({}))[0]).toMatchObject({ cardId: "butt", path: "stats" });
    expect(issues(butt({ stats, trinket: true }))[0]).toMatchObject({ cardId: "butt", path: "trinket" });
    expect(issues(set([loot("coin", { stats })]))[0]).toMatchObject({ cardId: "coin", path: "stats" });
    expect(issues(set([loot("coin", { rewards: { coin: 3 } })]))[0]).toMatchObject({ cardId: "coin", path: "rewards" });
  });

  it("requires English", () => {
    const result = issues(set([loot("a", { i18n: { fr: { name: "A" } }, boxes: { fr: [box] } })], { languages: ["fr"] }));
    expect(result.some((i) => i.path === "languages")).toBe(true);
  });

  it("requires a name and boxes for every declared language", () => {
    const result = issues(set([loot("a")], { languages: ["en", "fr"] }));
    expect(result).toContainEqual(expect.objectContaining({ cardId: "a", path: "i18n.fr" }));
    expect(result).toContainEqual(expect.objectContaining({ cardId: "a", path: "boxes.fr" }));
  });

  it("refuses content in an undeclared language", () => {
    const result = issues(set([loot("a", { i18n: { en: { name: "A" }, es: { name: "A" } } })]));
    expect(result).toContainEqual(expect.objectContaining({ cardId: "a", path: "i18n.es" }));
  });

  it("requires a box when a card has abilities", () => {
    const result = issues(set([loot("a", { boxes: { en: [] } })]));
    expect(result).toContainEqual(expect.objectContaining({ cardId: "a", path: "boxes.en" }));
  });

  it("refuses empty boxes", () => {
    const result = issues(set([loot("a", { boxes: { en: [{ top: 0.6, bottom: 0.5, left: 0.1, right: 0.1 }] } })]));
    expect(result[0]).toMatchObject({ cardId: "a" });
  });

  it("refuses duplicate card ids", () => {
    const result = issues(set([loot("a"), loot("a")]));
    expect(result).toContainEqual(expect.objectContaining({ cardId: "a", path: "id" }));
  });

  it("checks that the eternal card of a character exists in the set", () => {
    const hero = loot("hero", { type: "character", effectOutcome: [], stats: { healthPoints: 2, attackPoints: 1 }, eternalCard: "missing" });
    expect(issues(set([hero]))).toContainEqual(expect.objectContaining({ cardId: "hero", path: "eternalCard" }));
  });

  it("limits effect text per ability and per card", () => {
    const long = "a".repeat(CUSTOM_CARD_LIMITS.charactersPerAbility + 1);
    expect(issues(set([loot("a", { effectOutcome: [long] })])).length).toBeGreaterThan(0);
    const third = "a".repeat(Math.ceil(CUSTOM_CARD_LIMITS.charactersPerCard / 3));
    expect(issues(set([loot("b", { effectOutcome: [third, third, third, "x"] })])).length).toBeGreaterThan(0);
  });

  it("limits the number of cards in a set", () => {
    const cards = Array.from({ length: CUSTOM_CARD_LIMITS.cardsPerSet + 1 }, (_, i) => loot(`c${i}`));
    expect(issues(set(cards)).some((i) => i.cardId === undefined && i.path === "cards")).toBe(true);
  });

  it("refuses unknown fields", () => {
    expect(issues(set([loot("a", { slug: "b2-bomb" })])).length).toBeGreaterThan(0);
    expect(issues(set([loot("a")], { extra: true })).length).toBeGreaterThan(0);
  });
});
