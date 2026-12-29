import { describe, expect, it } from "bun:test";
import {
  CUSTOM_CARD_LIMITS,
  customCardOrientation,
  customDisplayLanguage,
  customMainLanguage,
  customCardSlug,
  isCustomSlug,
  parseCustomCardSlug,
  validateCustomSetManifest,
} from "@/shared/customCards";
import { englishIssues } from "@/utils/englishMessages";
import { withNumberBoxes } from "./customSetFixtures";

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
  const languages = Array.isArray(extra.languages) ? (extra.languages as string[]) : ["en"];
  return { formatVersion: 1, id: "abc123", name: "Test Set", languages, ...extra, cards: withNumberBoxes(cards, languages) };
}

function issues(input: unknown) {
  const result = validateCustomSetManifest(input);
  if (result.success) throw new Error("Expected the manifest to be rejected");
  return englishIssues(result.issues, { strict: true });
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
    expect(issues(delirium({ rewards: { coin: 3 } }))[0]).toMatchObject({ cardId: "d", path: "rewards.soul", message: expect.stringContaining("needs a soul in the rewards") });
    expect(issues(delirium({}))[0]).toMatchObject({ cardId: "d", path: "rewards.soul" });
    // An event or a curse: the subtype is the cause, not its rewards.
    for (const subtype of ["gevent", "curse"])
      expect(issues(delirium({ subtype, stats: undefined }))).toEqual([{
        cardId: "d",
        path: "subtype",
        message: "Only a monster that can be attacked and gives a soul can have \"While you control this soul\": an event or a curse gives no soul.",
      }]);
  });

  it("tags eternal a treasure, a trinket, or a loot card, monster or event that becomes an item", () => {
    const ok = (card: Record<string, unknown>) => expect(validateCustomSetManifest(set([card])).success).toBe(true);
    ok(loot("sack", { type: "treasure", subtype: "paidtreasure", eternal: true, effectOutcome: ["[Tap Effect] Loot 1."] })); // Keeper's Sack
    ok(loot("tick", { trinket: true, eternal: true, effectOutcome: ["+1 [ATK]"] })); // Tick
    ok(loot("pill", { eternal: true, effectOutcome: ["This becomes an item with \"+1 [ATK] .\"\nGain it."] }));
    const idol = ["When this enters play, it becomes an item. The active player gains it.", "[Tap Effect] Gain 1¢."];
    ok(loot("idol", { type: "monster", subtype: "gevent", eternal: true, effectOutcome: idol, boxes: { en: [box, box] } })); // Golden Idol
    expect(issues(set([loot("coin", { eternal: true })]))[0]).toMatchObject({ cardId: "coin", path: "eternal", message: expect.stringContaining("only as a trinket") });
    expect(issues(set([loot("ev", { type: "monster", subtype: "bevent", eternal: true, effectOutcome: ["Each player takes 1 damage."] })]))[0])
      .toMatchObject({ cardId: "ev", path: "eternal", message: expect.stringContaining("An event can be eternal only if it becomes an item") });
    const stats = { healthPoints: 3, attackPoints: 1, evasionPoints: 3 };
    expect(issues(set([loot("fly", { type: "monster", subtype: "bmonster", eternal: true, stats })]))[0])
      .toMatchObject({ cardId: "fly", path: "eternal", message: "A monster can be eternal only if it becomes an item (\"When this dies, it becomes an item with …\"): eternal is about that item." });
    // A monster that becomes an item when it dies (as Peeper): the item is eternal.
    ok(loot("peep", { type: "monster", subtype: "boss", eternal: true, stats, rewards: { coin: 3 }, effectOutcome: ["When this dies, it becomes an item with \"+1 [HP] \" and loses all other abilities. The active player gains this."] }));
    expect(issues(set([loot("c", { type: "monster", subtype: "curse", eternal: true })]))[0])
      .toMatchObject({ cardId: "c", path: "eternal", message: "A curse can't be eternal: only a monster or an event that becomes an item can." });
    // On a card type without the tag: at the tag, with why.
    expect(issues(set([loot("r", { type: "room", eternal: true })]))).toEqual([
      { cardId: "r", path: "eternal", message: "Only a treasure, a loot card, or a monster or event that becomes an item can be eternal." },
    ]);
    expect(issues(set([loot("relic", { type: "eternal", eternal: true })]))).toEqual([
      { cardId: "relic", path: "eternal", message: "An eternal card is eternal by its type: remove \"eternal\"." },
    ]);
    expect(issues(set([loot("hero", { type: "character", stats: { healthPoints: 2, attackPoints: 1 }, eternal: true })]))[0])
      .toMatchObject({ cardId: "hero", path: "eternal", message: expect.stringContaining("A character is never eternal") });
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

  it("refuses unknown fields, each at its own path", () => {
    expect(issues(set([loot("a", { slug: "b2-bomb", extra: 1 })]))).toEqual([
      { cardId: "a", path: "slug", message: "Unknown field \"slug\": remove it." },
      { cardId: "a", path: "extra", message: "Unknown field \"extra\": remove it." },
    ]);
    expect(issues(set([loot("a")], { extra: true }))).toEqual([{ path: "extra", message: "Unknown field \"extra\": remove it." }]);
    const stats = { healthPoints: 3, attackPoints: 1, evasionPoints: 3 };
    expect(issues(set([loot("m", { type: "monster", subtype: "boss", stats: { ...stats, speed: 2 }, rewards: { soul: 1, gold: 2 } })]))).toEqual([
      { cardId: "m", path: "stats.speed", message: "\"speed\" is not a stat: use healthPoints, attackPoints or evasionPoints." },
      { cardId: "m", path: "rewards.gold", message: "\"gold\" is not a reward: use soul, coin, loot, treasure or shopItem." },
    ]);
    expect(issues(set([loot("a", { i18n: { en: { name: "A", flavor: "x" } } })]))).toEqual([
      { cardId: "a", path: "i18n.en.flavor", message: "\"flavor\" is not part of a card's text: use name or quote." },
    ]);
  });

  it("says which card types have a field another type doesn't", () => {
    const stats = { healthPoints: 3, attackPoints: 1, evasionPoints: 3 };
    const guppy = "Guppy is only for characters, eternal cards, treasures and loot cards: it counts the items a player has in play.";
    expect(issues(set([loot("r", { type: "room", guppy: true })]))).toEqual([{ cardId: "r", path: "guppy", message: guppy }]);
    expect(issues(set([loot("m", { type: "monster", subtype: "boss", stats, rewards: { soul: 1 }, guppy: true })]))).toEqual([{ cardId: "m", path: "guppy", message: guppy }]);
    expect(issues(set([loot("t", { type: "treasure", subtype: "ptreasure", trinket: true, indomitable: true })]))).toEqual([
      { cardId: "t", path: "trinket", message: "Only a loot card can be a trinket." },
      { cardId: "t", path: "indomitable", message: "Only a monster can be indomitable: it never covers another monster." },
    ]);
    expect(issues(set([loot("relic", { type: "eternal", stats })]))).toEqual([
      { cardId: "relic", path: "stats", message: "An eternal card has no stats: only characters, treasures, loot cards, monsters and rooms have them." },
    ]);
    expect(issues(set([loot("hero", { type: "character", stats: { healthPoints: 2, attackPoints: 1 }, rewards: { coin: 1 }, subtype: "ptreasure" })]))).toEqual([
      { cardId: "hero", path: "rewards", message: "A character has no rewards: only treasures, loot cards, monsters and rooms have them." },
      { cardId: "hero", path: "subtype", message: "A character has no subtype: only treasures and monsters have one." },
    ]);
    expect(issues(set([loot("coin", { eternalCard: "relic" })]))).toEqual([
      { cardId: "coin", path: "eternalCard", message: "Only a character has an eternal card (its starting item)." },
    ]);
  });

  it("explains bad values in plain English", () => {
    const monster = (extra: Record<string, unknown>) => set([loot("m", { type: "monster", subtype: "bmonster", effectOutcome: [], ...extra })]);
    expect(issues(monster({ stats: { healthPoints: 1000, attackPoints: 1.5, evasionPoints: 7 } }))).toEqual([
      { cardId: "m", path: "stats.healthPoints", message: "Must be a whole number from 0 to 999." },
      { cardId: "m", path: "stats.attackPoints", message: "Must be a whole number from 0 to 999." },
      { cardId: "m", path: "stats.evasionPoints", message: "Evasion is a whole number from 1 to 6: it is compared with a die roll." },
    ]);
    expect(issues(monster({ subtype: "dragon" }))[0]).toMatchObject({ cardId: "m", path: "subtype", message: expect.stringContaining("bmonster (basic)") });
    expect(issues(monster({ stats: { healthPoints: 1, attackPoints: 1, evasionPoints: 3 }, rewards: { coin: "lots" } }))[0])
      .toMatchObject({ cardId: "m", path: "rewards.coin", message: expect.stringContaining("A reward is a whole number from 0 to 999") });
    expect(issues(set([loot("s", { type: "bsoul" })]))).toEqual([
      { cardId: "s", path: "type", message: "A card's type is character, eternal, treasure, loot, monster or room (bonus souls can't be custom cards)." },
    ]);
    expect(issues(set([loot("a", { i18n: { en: {} }, count: 21 })]))).toEqual([
      { cardId: "a", path: "i18n.en.name", message: "A card needs a name." },
      { cardId: "a", path: "count", message: "The number of copies is a whole number from 0 to 20." },
    ]);
    expect(issues(set([loot("c", { type: "character" })]))).toEqual([{ cardId: "c", path: "stats", message: "Required." }]);
    // A wrong type only: not also a list's limit checked against a text's length.
    expect(issues(set([loot("a", { effectOutcome: "Gain 3¢.", guppy: "yes", trinket: true })]))).toEqual([
      { cardId: "a", path: "effectOutcome", message: "Must be a list." },
      { cardId: "a", path: "guppy", message: "Must be true or false." },
    ]);
    expect(issues(set([loot("a")], { languages: ["en", "de"] }))).toEqual([{ path: "languages.1", message: "Unknown language: use en, fr, es or pt." }]);
    expect(issues(set([loot("a", { i18n: { en: { name: "A" }, de: { name: "A" } } })]))).toEqual([
      { cardId: "a", path: "i18n.de", message: "Unknown language: use en, fr, es or pt." },
    ]);
    expect(issues(set([loot("a", { i18n: {}, boxes: {} })], { languages: [] }))).toEqual([{ path: "languages", message: "A set needs a language." }]);
  });

  it("takes any language as the main one, the first, shown when a player's is missing", () => {
    const french = loot("piece", { boxes: { fr: [box] }, i18n: { fr: { name: "Pièce porte-bonheur" } } });
    expect(validateCustomSetManifest(set([french], { languages: ["fr"] })).success).toBe(true);
    // Each declared language needs its name and boxes, English like the others.
    expect(issues(set([french], { languages: ["fr", "en"] })).map((i) => i.path)).toEqual(["i18n.en", "boxes.en"]);
    expect(customMainLanguage(["fr", "en"])).toBe("fr");
    expect(customDisplayLanguage(["fr", "en"], "en")).toBe("en");
    expect(customDisplayLanguage(["fr", "es"], "en")).toBe("fr");
    expect(customDisplayLanguage(["en", "fr"], "pt")).toBe("en");
  });
});

describe("Number boxes", () => {
  const at = (value: number, type = "effect") => ({ top: 0.7, bottom: 0.25, left: 0.5, right: 0.4, type, value });
  const numberIssues = (card: Record<string, unknown>, languages = ["en"]) => {
    const result = validateCustomSetManifest(set([card], { languages }));
    return result.success ? [] : englishIssues(result.issues.filter((i) => i.path.startsWith("numberBoxes")), { strict: true });
  };

  it("needs one per number in the abilities, in reading order, with its value", () => {
    expect(numberIssues(loot("coin", { numberBoxes: { en: [at(3)] } }))).toEqual([]);
    expect(numberIssues(loot("coin", { numberBoxes: undefined }))).toEqual([
      { cardId: "coin", path: "numberBoxes.en", message: "Missing number boxes: one per number in the abilities (3), in reading order." },
    ]);
    expect(numberIssues(loot("coin", { effectOutcome: ["Gain 3¢. Loot 2."], numberBoxes: { en: [at(3)] } }))[0]!.message)
      .toBe("1 number box for 2 numbers in the abilities (3, 2): one box per number, in reading order.");
    expect(numberIssues(loot("coin", { effectOutcome: ["Gain 3¢. Loot 2."], numberBoxes: { en: [at(2), at(3)] } })).map((i) => i.message)).toEqual([
      "Number box 1 says 2, and the abilities' number 1 is 3 (\"Gain 3\").",
      "Number box 2 says 3, and the abilities' number 2 is 2 (\"Gain 3¢. Loot 2\").",
    ]);
    expect(numberIssues(loot("coin", { numberBoxes: { en: [at(3, "healthPoints")] } }))[0]!.message).toContain("its type is \"effect\"");
  });

  it("counts a roll's faces, as official cards do, and wants none without numbers", () => {
    const roll = "Roll-\n1-3: Loot 1.\n4-6: Gain 4¢.";
    expect(numberIssues(loot("roll", { effectOutcome: [roll], numberBoxes: { en: [1, 3, 1, 4, 6, 4].map((v) => at(v)) } }))).toEqual([]);
    expect(numberIssues(loot("none", { effectOutcome: ["Ambush"], stats: { healthPoints: 2, attackPoints: 1, evasionPoints: 3 }, rewards: { loot: 1 } }))).toEqual([]);
    expect(numberIssues(loot("none", { effectOutcome: ["Ambush"], stats: { healthPoints: 2, attackPoints: 1, evasionPoints: 3 }, rewards: { loot: 1 }, numberBoxes: { en: [at(2)] } }))[0]!.message)
      .toBe("The abilities have no number: remove the number boxes.");
  });

  it("are checked in each declared language", () => {
    const card = loot("coin", { i18n: { en: { name: "Coin" }, fr: { name: "Pièce" } }, boxes: { en: [box], fr: [box] }, numberBoxes: { en: [at(3)] } });
    expect(numberIssues(card, ["en", "fr"])).toEqual([
      { cardId: "coin", path: "numberBoxes.fr", message: "Missing number boxes: one per number in the abilities (3), in reading order." },
    ]);
  });
});

