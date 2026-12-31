import { describe, expect, it } from "bun:test";
import type { Card, ItemCard, LootCard } from "@/models/cards";
import { customCardToEngineJson } from "@/models/customSets";
import { effectParser } from "@/models/effects/parsing/effectParser";
import type { Game } from "@/models/game";
import { DiceRoll, DiceWillRoll } from "@/models/stackElement";
import { EffectData, END_OF_TARGETS } from "@/models/types/cardTypes";
import type { CustomCard } from "@/shared/customCards";
import { setupTestGame } from "./testHelpers";

/**
 * Effects whose resolution stopped on an unexpected target or value in the fuzz night of 2026-12-31 (customSetFuzz.ts,
 * group "effects").
 */

const SEED = "fuzz-night1-effects";
const custom = (id: string, type: string, effectOutcome: string[], extra: Record<string, unknown> = {}) =>
    ({ id, type, effectOutcome, boxes: {}, i18n: { en: { name: id } }, count: 1, minimumPlayers: 1, ...extra }) as unknown as CustomCard;

/** Always the first options (as few as allowed, at least one): the tests know what is chosen. */
async function firstSelect<T>(_player: unknown, min: number, max: number, options: T[]): Promise<{ selected: T[]; remaining: T[] }> {
    const n = Math.min(options.length, Math.max(min, Math.min(1, max)));
    return { selected: options.slice(0, n), remaining: options.slice(n) };
}

async function setup(cards: CustomCard[] = []) {
    const result = await setupTestGame({ randomSeed: SEED, characters: ["b2-isaac", "b2-lilith"], customCards: cards.map(c => customCardToEngineJson("night1", c)) });
    await result.game.resolveEntireStack();
    result.game.select = firstSelect as Game["select"];
    return { ...result, player2: result.player2! };
}

async function errorsDuring(f: () => Promise<unknown>): Promise<string[]> {
    const errors: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => { errors.push(args.map(a => (a instanceof Error ? a.message : String(a))).join(" ")); };
    try { await f(); } finally { console.error = original; }
    return errors;
}

async function resolveAll(game: Game) {
    for (let i = 0; i < 60 && !game.stack.isEmpty(); i++) await game.actions.resolveStack();
}

/** A non-eternal item from the treasure deck, put in play for that player. */
function treasureInPlay(game: Game, player: Game["players"][number]): ItemCard {
    const card = game.decks.treasure.draw() as ItemCard;
    game.cardHandler.addInPlay(player, card);
    return card;
}

describe("\"Roll X times-\" keeps what the results read (#8, #12)", () => {
    it("\"Each time a player rolls a 5, roll 2 times- 1-6: They must give you a loot card.\": the player who rolled the 5 gives them", async () => {
        const { game, player1, player2 } = await setup();
        const item = player1.inPlay[0]!;
        const five = new DiceRoll(game.random, player2, item);
        for (let i = 0; i < 2; i++) game.cardHandler.addCardToHand(player2, game.decks.loot.draw());
        const handBefore = player1.hand.length;
        const errors = await errorsDuring(async () => {
            await effectParser("roll 2 times-\n1-6: they must give you a loot card.", game, true).effectFunction(new EffectData(item, () => player1, [five]));
            await resolveAll(game);
        });
        expect(errors).toEqual([]);
        expect(player1.hand.length).toBe(handBefore + 2);
    });
});

describe("\"This gains +X [dc] till end of turn\" on a monster, issued by the attacking player (#18)", () => {
    it("the monster gains it, not the player", async () => {
        const { game, player1 } = await setup();
        const monster = game.monsters[0]!;
        const before = monster.evasion;
        const done = await effectParser("this gains +2 [dc] till end of turn", game, true).effectFunction(new EffectData(monster.card, () => player1, []));
        expect(done).toBe(true);
        expect(monster.evasion).toBe(before + 2);
    });
});

describe("A loot card's paid cost keeps where its \"up to\" targets end (#20, #31, #40, #43)", () => {
    it("\"[Paid Effect] Discard a loot card: Recharge up to 3 other items in play, then steal a non-eternal item from a player.\": one item recharged, the other stolen", async () => {
        const text = "[Paid Effect] Discard a loot card:\nRecharge up to 3 other items in play, then steal a non-eternal item from a player.";
        const { game, player1, player2 } = await setup([custom("upto", "loot", [text]), custom("tapper", "treasure", ["[Tap Effect] Gain 1¢."], { subtype: "atreasure" }),
            custom("theirs", "treasure", ["You have +1 [hp]."], { subtype: "ptreasure" })]);
        const take = (slug: string) => (game.decks.treasure as unknown as { getCard(f: (c: Card) => boolean): Card }).getCard(c => c.slug === slug) as ItemCard;
        const tapped = take("custom-night1-tapper");
        game.cardHandler.addInPlay(player1, tapped);
        (tapped as unknown as { _charged: boolean })._charged = false;
        const theirs = take("custom-night1-theirs");
        game.cardHandler.addInPlay(player2, theirs);
        const loot = (game.decks.loot as unknown as { getCard(f: (c: Card) => boolean): Card }).getCard(c => c.slug === "custom-night1-upto") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.entityHandler.addLootPlay(player1, 1);
        game.cardHandler.addCardToHand(player1, game.decks.loot.draw()); // discarded to pay (chosen as it is paid)
        const errors = await errorsDuring(async () => {
            await game.actions.playCard(player1, player1.hand.playableCards.indexOf(loot), [tapped, END_OF_TARGETS, theirs]);
            await resolveAll(game);
        });
        expect(errors).toEqual([]);
        expect(tapped.charged).toBe(true);
        expect(player1.inPlay).toContain(theirs);
        expect(player2.inPlay).not.toContain(theirs);
    });
});

describe("\"Reroll an item you control\" with a monster as \"you\" (#21)", () => {
    it("a monster controls no item: nothing is rerolled, the resolution goes on", async () => {
        const { game } = await setup();
        const monster = game.monsters[0]!;
        const done = await effectParser("reroll an item you control", game, true).effectFunction(new EffectData(monster.card, () => monster, []));
        expect(done).toBe(false);
    });
});

describe("A sentence naming a player read before it (#26, #27, #33, #35, #39)", () => {
    it("\"They must give you a loot card. Swap a non-eternal item you control with a non-eternal item they control.\": they are who rolled", async () => {
        const { game, player1, player2 } = await setup();
        const item = player1.inPlay[0]!;
        const mine = treasureInPlay(game, player1);
        const theirs = treasureInPlay(game, player2);
        const roll = new DiceRoll(game.random, player2, item);
        const errors = await errorsDuring(async () => {
            await effectParser("they must give you a loot card. swap a non-eternal item you control with a non-eternal item they control.", game, true)
                .effectFunction(new EffectData(item, () => player1, [roll]));
        });
        expect(errors).toEqual([]);
        expect([player1.inPlay.includes(theirs), player2.inPlay.includes(mine)]).toEqual([true, true]);
    });

    it("\"They must give you a loot card, then force that player to reroll it.\": the roll is rerolled", async () => {
        const { game, player1, player2 } = await setup();
        const item = player1.inPlay[0]!;
        const roll = new DiceRoll(game.random, player2, item);
        roll.value = 1;
        roll._TEST_setRandom(() => 0.99);
        await effectParser("they must give you a loot card, then force that player to reroll it.", game, true).effectFunction(new EffectData(item, () => player1, [roll]));
        expect(roll.value).toBe(6);
    });

    it("\"Destroy a curse. That player or monster take 4 damage.\" (a roll's trigger): who rolled takes it", async () => {
        const { game, player1, player2 } = await setup();
        const item = player1.inPlay[0]!;
        const roll = new DiceRoll(game.random, player2, item);
        const curse = game.decks.monster.cards.find(c => (c as unknown as { isCurse: boolean }).isCurse);
        expect(curse).toBeDefined();
        player1.addCurse(curse as never);
        const hp = player2.healthPoints;
        const errors = await errorsDuring(async () => {
            await effectParser("destroy a curse. that player or monster take 4 damage.", game, true).effectFunction(new EffectData(item, () => player1, [roll]));
            await resolveAll(game);
        });
        expect(errors).toEqual([]);
        expect(player2.isDead || player2.healthPoints < hp).toBe(true);
    });

    it("\"Give another non-eternal item you control to another player, then that player dies.\": the player given to dies", async () => {
        const { game, player1, player2 } = await setup();
        const item = player1.inPlay[0]!;
        const given = treasureInPlay(game, player1);
        const roll = new DiceRoll(game.random, player1, item);
        const errors = await errorsDuring(async () => {
            await effectParser("give another non-eternal item you control to another player, then that player dies.", game, true)
                .effectFunction(new EffectData(item, () => player1, [roll]));
            await resolveAll(game);
        });
        expect(errors).toEqual([]);
        expect(player1.inPlay).not.toContain(given); // given (then lost as player 2's death penalty)
        expect(player2.isDead).toBe(true);
        expect(player1.isDead).toBe(false);
    });

    it("\"Give another player a loot card, then that player dies.\": the player chosen as it resolves (not a target) dies", async () => {
        const { game, player1, player2 } = await setup();
        const item = player1.inPlay[0]!;
        game.cardHandler.addCardToHand(player1, game.decks.loot.draw());
        const errors = await errorsDuring(async () => {
            await effectParser("give another player a loot card, then that player dies.", game, true)
                .effectFunction(new EffectData(item, () => player1, []));
            await resolveAll(game);
        });
        expect(errors).toEqual([]);
        expect(player2.isDead).toBe(true);
        expect(player1.isDead).toBe(false);
    });
});

describe("\"Before a dice is rolled, choose a number\" with targets chosen as it resolves (#38)", () => {
    it("an event's \"choose a number. Till the end of turn, each time that number is rolled, deal 4 damage…\" chooses the roll and the number", async () => {
        const { game, player1 } = await setup();
        const item = player1.inPlay[0]!;
        const roll = new DiceRoll(game.random, player1, item);
        game.addToStack(new DiceWillRoll(roll, () => {}));
        const effect = effectParser("before a dice is rolled, choose a number. till the end of turn, each time that number is rolled, deal 4 damage to a monster or player.", game, true);
        expect(effect.targetSelectors).toEqual([]);
        expect(await effect.effectFunction(new EffectData(item, () => player1, []))).toBe(true);
    });
});

describe("Golden Trinket's copied ↷ abilities activated with the chosen one (#45)", () => {
    it("are paid by who activates Golden Trinket, not whoever had it when it copied them", async () => {
        const plain = custom("plain", "treasure", ["[Tap Effect] Gain 1¢."], { subtype: "atreasure" });
        const giver = custom("giver", "treasure", ["[Tap Effect] Give another non-eternal item you control to another player:\nGain 3¢."], { subtype: "atreasure" });
        const { game, player1, player2 } = await setup([plain, giver]);
        const take = (slug: string) => (game.decks.treasure as unknown as { getCard(f: (c: Card) => boolean): Card }).getCard(c => c.slug === slug) as ItemCard;
        const a = take("custom-night1-plain");
        const b = take("custom-night1-giver");
        for (const item of [a, b]) { game.cardHandler.addInPlay(player2, item); game.cardHandler.addToCounter(player2, item, "golden", 1); }
        const trinket = game.obtainCard("r-golden_trinket") as LootCard;
        game.cardHandler.addCardToHand(player1, trinket);
        game.entityHandler.addLootPlay(player1, 1);
        await game.actions.playCard(player1, player1.hand.playableCards.indexOf(trinket), []);
        await resolveAll(game);
        expect(player1.inPlay).toContain(trinket);
        treasureInPlay(game, player1);
        const copies = trinket.tags.copiedCards as ItemCard[];
        const copyOfA = copies.find(c => c.slug === a.slug)!;
        // A copy keeps the owner it had (whoever had Golden Trinket then: the fuzz game's had changed hands since).
        copies.find(c => c.slug === b.slug)!.owner = player2;
        const coins = player1.coins;
        const p1Items = player1.inPlay.length;
        const errors = await errorsDuring(async () => {
            await game.activateItem(player1, trinket, [copyOfA]);
            await resolveAll(game);
        });
        expect(errors.filter(e => e.includes("Payment denied"))).toEqual([]);
        expect(player1.inPlay.length).toBe(p1Items - 1); // player 1 gave an item to pay the copied "giver"…
        expect(player1.coins).toBe(coins + 4); // …and gained 1¢ (plain) and 3¢ (giver)
    });
});
