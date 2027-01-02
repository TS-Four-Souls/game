import { describe, expect, it } from "bun:test";
import type { Card, ItemCard, LootCard, MonsterCard, RoomCard } from "@/models/cards";
import { customCardToEngineJson } from "@/models/customSets";
import { Bot } from "@/models/bots";
import type { Game } from "@/models/game";
import { DiceRoll, EffectOnStack, ReplacementOnStack } from "@/models/stackElement";
import { EffectData } from "@/models/types/cardTypes";
import { chooseOneEffect, putMonsterUnderThisEffect, revealTopLootDeckAndEachPlayerMayPlayFreeCopyEffect } from "@/models/effects/activeEffect";
import { effectParser } from "@/models/effects/parsing/effectParser";
import { rollXChoose1Effect } from "@/models/effects/passiveEffect";
import { TargetBuilder } from "@/models/targetBuilder";
import { END_OF_CHOICE, type SelectionItem } from "@/shared/api";
import { customSetManifestSchema, ONE_TAP_ABILITY, zodIssueMessage, type CustomCard } from "@/shared/customCards";
import * as helper from "@/utils/gameRequestHelpers";
import { renderAbility, validateAbility, validateCard, type AbilityNode, type EffectNode } from "@/shared/effectCatalogue";
import { strictEnglish } from "@/utils/englishMessages";
import { withNumberBoxes } from "./customSetFixtures";
import { customFuzzSet, DEFAULT_OPTIONS, playCustomSetGame, replayCustomSetGame } from "./customSetFuzz";
import { box } from "./randomCustomSet";
import { listenerCallbacks } from "./regressions/fuzzChecks";
import { duplicates } from "./regressions/zones";
import { setupTestGame } from "./testHelpers";

/**
 * Random custom sets in bot games (CUSTOM_CARDS_PLAN.md, M9). Each game has a set of its own, with every kind of custom
 * card (randomCustomSet.ts) and abilities built at random from the effect catalogue, validated as an upload is. The bots
 * play them as players would, with requests they never make and cheats (customSetFuzz.ts): the game must not crash or
 * stall, every player's state must serialize after each step, and the invariant fuzz's checks must hold (no card in two
 * places or lost, refused requests change nothing, no listener left, items' round trips). A few games are also played as
 * the server does and loaded from their saved log now and then: the loaded game must be the same.
 * CUSTOM_FUZZ_GAMES=n plays more games, CUSTOM_FUZZ_SEED=n other ones (sets 1000n+1…), CUSTOM_FUZZ_ONLY=a,b those sets,
 * CUSTOM_FUZZ_REPLAY=n that many saved and loaded games, CUSTOM_FUZZ_PRINT=1 prints each set and game.
 */

const GAMES = Number(process.env.CUSTOM_FUZZ_GAMES ?? 8);
const REPLAYS = Number(process.env.CUSTOM_FUZZ_REPLAY ?? 2);
const BLOCK = 1000 * Number(process.env.CUSTOM_FUZZ_SEED ?? 0);
const ONLY = process.env.CUSTOM_FUZZ_ONLY?.split(",").map(Number);
const SEEDS = ONLY ?? Array.from({ length: GAMES }, (_, g) => BLOCK + g + 1);

describe("Random custom sets in bot games", () => {
    for (const seed of SEEDS) {
        it(`set ${seed}: validates, and its cards are played without a crash, a stall or a broken invariant`, async () => {
            if (process.env.CUSTOM_FUZZ_PRINT)
                for (const c of customFuzzSet(seed).manifest.cards) console.log(seed, c.type, (c as { subtype?: string }).subtype ?? "", JSON.stringify(c.effectOutcome));
            const game = await playCustomSetGame(seed);
            if (process.env.CUSTOM_FUZZ_PRINT) console.log(`set ${seed}: ${game.steps} steps, round ${game.round}, ${game.used}/${game.total} custom cards out of the decks`);
            expect(game.problems).toEqual([]);
            expect(game.steps > 50 || game.won).toBe(true); // played, unless someone won early
            expect(game.used).toBeGreaterThan(0);
        }, 120_000);
    }

    for (const seed of SEEDS.slice(0, REPLAYS)) {
        it(`set ${seed}: a game played as the server does is loaded from its log as it was`, async () => {
            expect(await replayCustomSetGame(seed)).toEqual([]);
        }, 300_000);
    }

    it("a set plays the same game whatever was played before it", async () => {
        const options = { ...DEFAULT_OPTIONS, trace: true };
        const first = await playCustomSetGame(BLOCK + 1, options);
        for (const seed of [BLOCK + 2, BLOCK + 3]) await playCustomSetGame(seed, options);
        const again = await playCustomSetGame(BLOCK + 1, options);
        expect(again.trace.length).toBe(first.trace.length);
        expect(again.trace).toEqual(first.trace);
    }, 300_000);
});

/* What the bot games found: each fix, on its own. */

/** Who starts, the monsters and the treasures drawn: the same in each run (TEST_SEED tries others). */
const SETUP_SEED = process.env.TEST_SEED ?? "found-by-custom-set-bot-games";

/**
 * A game whose decks have a custom card of that kind with those abilities (not validated: a hand-made set's text), and
 * that card, taken from its deck. A real card: a copy (copyCard) would never be discarded.
 */
async function gameWith(type: "loot" | "treasure", effectOutcome: string[]) {
    const custom = { id: "found", type, ...(type === "treasure" ? { subtype: "paidtreasure" } : {}), effectOutcome, boxes: {}, i18n: { en: { name: "Found" } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
    const setup = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("found1", custom)] });
    const deck = (type === "loot" ? setup.game.decks.loot : setup.game.decks.treasure) as unknown as { getCard(f: (c: Card) => boolean): Card | undefined };
    const card = deck.getCard(c => c.slug === "custom-found1-found")!;
    return { ...setup, card };
}

describe("Found by the custom set bot games", () => {
    const resolveAll = async (game: Game) => { for (let i = 0; i < 40 && !game.stack.isEmpty(); i++) await game.actions.resolveStack(); };

    it("a card has one [Tap Effect] ability: the engine would make two one ability doing both", () => {
        const twoTaps = { id: "x", type: "treasure", subtype: "atreasure", effectOutcome: ["[Tap Effect] Gain 1¢.", "[Tap Effect] Loot 1."], boxes: { en: [box, box] }, i18n: { en: { name: "Two taps" } } };
        const parsed = customSetManifestSchema.safeParse({ formatVersion: 1, id: "taps01", name: "Taps", languages: ["en"], cards: withNumberBoxes([twoTaps], ["en"]) });
        expect(parsed.success).toBe(false);
        expect(parsed.error?.issues.map(i => [i.path.join("."), zodIssueMessage(i.message)])).toEqual([["cards.0.effectOutcome.1", ONE_TAP_ABILITY]]);
        const tap = (id: string): AbilityNode => ({ kind: "tap", effect: { kind: "leaf", id, n: [1] } });
        expect(validateCard([tap("gain-xc"), tap("loot-x")], "item")).toEqual([{ path: [1], message: ONE_TAP_ABILITY }]);
    });

    it("\"choose one\" may follow a cost that chooses items (the engine places the option), and \"recharge up to 1 items you control\" may be followed with \"then\"", () => {
        const leaf = (id: string, n?: number[]): EffectNode => ({ kind: "leaf", id, n });
        const chooseOne: EffectNode = { kind: "chooseOne", options: [leaf("gain-xc", [1]), leaf("loot-x", [1])] };
        for (const cost of [{ id: "destroy-an-item" }, { id: "destroy-items", n: [2] }, { id: "give-an-item" }, { id: "pay-coins", n: [1] }])
            expect(validateAbility({ kind: "paid", cost, effect: chooseOne }, "item")).toEqual([]);
        const then: EffectNode = { kind: "sequence", link: "then", parts: [leaf("recharge-up-to-x-items-you-control", [1]), leaf("gain-xc", [1])] };
        expect(validateAbility({ kind: "play", effect: then }, "loot").map(i => strictEnglish(i.message))).toEqual([]);
    });

    it("a loot card that becomes a soul as it is played isn't also discarded, nor once a roll says it", async () => {
        for (const text of ["This becomes a soul. Gain it.", "Roll-\n1-3: This becomes a soul. Gain it.\n4-6: Gain 1¢."]) {
            const { game, player1, card } = await gameWith("loot", [text]);
            game.random = () => 0; // rolls a 1
            game.cardHandler.addCardToHand(player1, card as LootCard);
            game.entityHandler.addLootPlay(player1, 1);
            await game.actions.playCard(player1, player1.hand.length - 1, []);
            await resolveAll(game);
            expect(player1.souls).toContain(card);
            expect(game.decks.loot.discard).not.toContain(card);
            expect(duplicates(game)).toEqual([]);
        }
    });

    it("a $ ability's cost is checked against its own text, whatever the boxes of the ↷ ability before it", async () => {
        const { game, player1, card } = await gameWith("treasure", ["[Tap Effect] Choose one-\nGain 1¢.\nLoot 1.", "[Paid Effect] Discard a loot card:\nGain 2¢."]);
        const item = card as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        const paid = () => TargetBuilder.validTargetExists(game, player1, item, 0, item.activeEffectList.find(e => e.index === 0)!.visualEffectBox.startIndex);
        expect(paid()).not.toBe(true); // no loot card to discard (it read "Loot 1.", the ↷ ability's second box)
        game.cardHandler.addCardToHand(player1, game.decks.loot.draw());
        expect(paid()).toBe(true);
    });

    it("a \"choose one\" option has its own box, even when another ability has its text", async () => {
        const { game, player1, card } = await gameWith("treasure", ["[Paid Effect] Pay 1¢:\nGain 1¢.", "[Tap Effect] Choose one-\nGain 1¢.\nLoot 1."]);
        const item = card as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        await game.gainCoins(player1, 5, item);
        expect(item.activeEffectList.map(e => [e.index, e.visualEffectBox.startIndex, TargetBuilder.validTargetExists(game, player1, item, e.index, e.visualEffectBox.startIndex)]))
            .toEqual([["tap", 1, true], ["tap", 2, true], [0, 0, true]]);
    });

    it("rolls that target each other are sent without looping (\"Roll 2 times- 1-2: Subtract 2 from a roll.\")", async () => {
        const { game, player1, card } = await gameWith("loot", ["Roll 2 times-\n1-2: Subtract 2 from a roll.\n3-6: Gain 1¢."]);
        const [a, b] = [new DiceRoll(game.random, player1, card), new DiceRoll(game.random, player1, card)];
        a.targets = [b];
        b.targets = [a];
        const json = a.json as { targets?: { type: string; payload: { targets?: unknown[] } }[] };
        expect(json.targets?.map(t => [t.type, t.payload.targets?.length])).toEqual([["stackElement", 0]]); // a target is sent without its own
        expect(() => JSON.stringify(a.json)).not.toThrow();
    });
});

/** A game where Player 1 has a custom character (no ability of note) whose eternal card has those abilities. */
async function gameWithEternal(effectOutcome: string[]) {
    const card = (id: string, extra: Record<string, unknown>) => ({ id, boxes: {}, i18n: { en: { name: id } }, count: 1, minimumPlayers: 1, ...extra }) as unknown as CustomCard;
    const hero = card("hero", { type: "character", effectOutcome: ["[Tap Effect] Gain 1¢."], stats: { healthPoints: 2, attackPoints: 1 }, eternalCard: "relic" });
    const relic = card("relic", { type: "eternal", effectOutcome });
    return setupTestGame({ randomSeed: SETUP_SEED, characters: ["custom-start1-hero", "b2-isaac"], customCards: [customCardToEngineJson("start1", hero), customCardToEngineJson("start1", relic)] });
}

describe("Found by the custom set bot games, second round (heavy M9)", () => {
    const quietly = <T,>(f: () => T): { result: T; logged: string[] } => {
        const error = console.error;
        const logged: string[] = [];
        console.error = (...args: unknown[]) => { logged.push(args.map(String).join(" ")); };
        try { return { result: f(), logged }; } finally { console.error = error; }
    };

    it("an ability whose targets can't be walked through is shown unusable: validTargetExists answers, it never throws", async () => {
        // The clicked option comes first, the cost's item and player first in the ability: the walk was refused ("Invalid target choice").
        const { game, player1, card } = await gameWith("treasure", ["[Paid Effect] Give another non-eternal item you control to another player:\nChoose one-\nRemove a counter from this.\nSteal a non-eternal item a player controls."]);
        const item = card as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        game.cardHandler.addInPlay(player1, game.decks.treasure.draw());
        // Two items it could give: the cost's item is chosen, not filled in.
        game.cardHandler.addInPlay(player1, game.decks.treasure.draw());
        for (const e of item.activeEffectList)
            expect(() => TargetBuilder.validTargetExists(game, player1, item, e.index, e.visualEffectBox.startIndex)).not.toThrow();
        expect(() => JSON.stringify(game.detailedStateJSON(player1))).not.toThrow();
    });

    it("a capability check that throws doesn't stop the state update, nor the bots", async () => {
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"] });
        game.cardHandler.addInPlay(player1, game.decks.treasure.draw());
        game.actions.canActivate = () => { throw new TypeError("a check the engine can't make"); };
        const { result: state, logged } = quietly(() => game.detailedStateJSON(player1) as unknown as { me: { inPlay: { capabilities: { activate: unknown } }[] } });
        expect(state.me.inPlay.map(c => c.capabilities.activate)).toContainEqual({ key: "capability.cannotActivate" });
        expect(logged.some(l => l.includes("can't make"))).toBe(true);
        const throwing = { type: "use_item", isFeasible: () => { throw new TypeError("no"); } } as unknown as Parameters<typeof Bot.feasible>[0];
        expect(quietly(() => Bot.feasible(throwing, game)).result).toBe(false);
    });

    it("a loot card whose cost can't be paid can't be played, and stays in the hand", async () => {
        for (const text of ["[Paid Effect] Discard a loot card:\nGain 3¢.", "[Paid Effect] Destroy this:\nGain 3¢."]) {
            const { game, player1, card } = await gameWith("loot", [text]);
            const loot = card as LootCard;
            game.cardHandler.addCardToHand(player1, loot);
            game.entityHandler.addLootPlay(player1, 1);
            const plays = player1.remainingLootPlay;
            const stack = game.stack.size; // what the setup left there (a starting monster's trigger)
            // Alone in the hand, nothing else pays "discard a loot card"; a loot card being played isn't in play to be destroyed.
            expect(TargetBuilder.validTargetExists(game, player1, loot, "tap")).not.toBe(true);
            expect(() => game.actions.playCard(player1, 0, [])).toThrow();
            expect(player1.hand.cards).toEqual([loot]);
            expect(player1.remainingLootPlay).toBe(plays);
            expect(game.stack.size).toBe(stack);
        }
        // With another card to discard, it is paid and played.
        const { game, player1, card } = await gameWith("loot", ["[Paid Effect] Discard a loot card:\nGain 3¢."]);
        game.cardHandler.addCardToHand(player1, card as LootCard);
        game.cardHandler.addCardToHand(player1, game.decks.loot.draw());
        game.entityHandler.addLootPlay(player1, 1);
        expect(TargetBuilder.validTargetExists(game, player1, card as LootCard, "tap")).toBe(true);
        const coins = player1.coins;
        await game.actions.playCard(player1, 0, []);
        for (let i = 0; i < 40 && !game.stack.isEmpty(); i++) await game.actions.resolveStack();
        expect(player1.coins).toBe(coins + 3);
        expect(player1.hand.cards).toEqual([]);
    });

    it("a loot card whose cost is refused once taken is given back, where it was", async () => {
        const { game, player1, card } = await gameWith("loot", ["[Paid Effect] Discard a loot card:\nGain 3¢."]);
        const other = game.decks.loot.draw();
        game.cardHandler.addCardToHand(player1, other);
        game.cardHandler.addCardToHand(player1, card as LootCard);
        game.entityHandler.addLootPlay(player1, 1);
        // The check before it is taken says yes (as a cost could stop being payable in between): the payment refuses.
        const check = TargetBuilder.verifyPaiementCanBeMade;
        TargetBuilder.verifyPaiementCanBeMade = () => true;
        game.cardHandler.removeCardFromHand(player1, other);
        try {
            expect(() => game.actions.playCard(player1, 0, [])).toThrow();
        } finally { TargetBuilder.verifyPaiementCanBeMade = check; }
        expect(player1.hand.cards).toEqual([card as LootCard]);
        expect(player1.hand.playedThisTurn()).not.toContain(card);
    });

    it("a starting item's ability that needs the active player, the monster slots or the other players' characters waits for them", async () => {
        for (const text of [
            "You may attack players who control more souls than you. They have +3 [dc] for the attack.",
            "The first time the active player declares an attack each turn, they must attack an additional time this turn.",
            "If you would gain any amount of ¢, this levels up by that much instead.",
            "Monsters have +2 [dc].",
            "Shop items the active player purchases cost 1¢ less.",
            "Players who control the fewest souls or tied for fewest may purchase a shop item for 5¢ on their turn.",
        ]) {
            const { game, player1 } = await gameWithEternal([text]);
            expect(player1.inPlay.some(c => c.slug === "custom-start1-relic")).toBe(true);
            expect(() => JSON.stringify(game.detailedStateJSON(player1))).not.toThrow();
        }
        // Given before the monster slots existed, kept for them.
        const { game } = await gameWithEternal(["Monsters have +2 [dc]."]);
        expect(game.encounters.dcModifier).toBe(2);
    });

    it("\"choose one\" after a cost that chooses items: the option clicked comes first, the cost is paid with its own targets, the option resolves", async () => {
        for (const cost of ["Destroy an item you control", "Destroy 2 items you control", "Give another non-eternal item you control to another player"]) {
            const { game, player1, player2, card } = await gameWith("treasure", [`[Paid Effect] ${cost}:\nChoose one-\nGain 3¢.\nLoot 2.`]);
            const item = card as ItemCard;
            game.cardHandler.addInPlay(player1, item);
            const others = [game.decks.treasure.draw(), game.decks.treasure.draw(), game.decks.treasure.draw()];
            for (const other of others) game.cardHandler.addInPlay(player1, other);
            expect(game.stack.isEmpty()).toBe(true);
            const [gain, loot] = item.activeEffectList.map(e => e.visualEffectBox.startIndex);
            expect(TargetBuilder.validTargetExists(game, player1, item, 0, gain)).toBe(true);
            expect(TargetBuilder.validTargetExists(game, player1, item, 0, loot)).toBe(true);
            // As the client does: the box clicked, then each selector answered with its first options, each request sending all.
            const coins = player1.coins, hand = player1.hand.length;
            let choices: SelectionItem[] = [];
            const asked: string[] = [];
            for (let i = 0; i < 6; i++) {
                const next = await helper.executeActivateWithIdRequest(game, { type: "inPlay", index: player1.inPlay.indexOf(item), effectIndex: loot!, targetChoices: [...choices] }, player1);
                if (next.complete) break;
                asked.push(JSON.stringify(next.description));
                expect(next.isChooseOne).toBe(false); // the option was clicked: never asked again
                // Not the card itself (it could pay for itself).
                const options = next.options.filter(o => (o.payload as { slug?: string }).slug !== item.slug);
                choices = [...choices, ...options.slice(0, next.max)];
            }
            expect(game.stack.isEmpty()).toBe(false);
            for (let i = 0; i < 40 && !game.stack.isEmpty(); i++) await game.actions.resolveStack();
            // The cost: items destroyed, or given to the other player; the option clicked: "Loot 2.", not "Gain 3¢.".
            const gone = others.filter(o => !player1.inPlay.includes(o));
            expect(gone.length).toBe(cost.includes("2 items") ? 2 : 1);
            if (cost.startsWith("Give")) expect(player2!.inPlay).toContain(gone[0]!);
            expect(player1.hand.length).toBe(hand + 2);
            expect(player1.coins).toBe(coins);
            expect(asked.length).toBeGreaterThan(0);
        }
    });

    it("a monster's \"each time another player gains ¢, they must give you 1¢\" doesn't stop the gain, and isn't offered on a monster", async () => {
        const text = "Each time another player gains ¢, they must give you 1¢.";
        const magnet = { id: "magnet", type: "monster", subtype: "bmonster", effectOutcome: [text], stats: { healthPoints: 2, attackPoints: 1, evasionPoints: 3 }, rewards: { coin: 1 }, boxes: {}, i18n: { en: { name: "Magnet" } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("steal1", magnet)], monsters: ["custom-steal1-magnet"] });
        expect(game.encounters.monsters.some(m => m.card.slug === "custom-steal1-magnet")).toBe(true);
        const coins = player1.coins;
        expect(() => game.gainCoins(player1, 3, player1.character)).not.toThrow();
        expect(player1.coins).toBe(coins + 3);
        expect(validateAbility({ kind: "static", id: "each-time-another-player-gains-c-they-must-give-you-xc", n: [1] }, "monster")).not.toEqual([]);
        expect(validateAbility({ kind: "static", id: "each-time-another-player-gains-c-they-must-give-you-xc", n: [1] }, "item")).toEqual([]);
    });

    it("an event that becomes an item as it enters play has an item's abilities: an event's effect would run as the item enters play", () => {
        const gain: EffectNode = { kind: "leaf", id: "gain-xc", n: [1] };
        expect(validateCard([{ kind: "entersAsItem" }, { kind: "event", effect: gain }], "event").map(i => strictEnglish(i.message))).toEqual(["An item card can't have this kind of ability."]);
        expect(validateCard([{ kind: "entersAsItem" }, { kind: "tap", effect: gain }], "event")).toEqual([]);
        expect(validateCard([{ kind: "event", effect: gain }], "event")).toEqual([]);
    });

    it("a character stays in play: the card maker refuses what would move it (the engine leaves it in place)", () => {
        const leaf = (id: string, n?: number[]): EffectNode => ({ kind: "leaf", id, n });
        const destroyed: AbilityNode = { kind: "paid", cost: { id: "destroy-this" }, effect: leaf("loot-x", [2]) };
        const given: AbilityNode = { kind: "tap", effect: leaf("give-this-to-another-player") };
        const swapped: AbilityNode = { kind: "tap", effect: leaf("swap-this-with-a-non-eternal-item-another-player-controls") };
        const loot: AbilityNode = { kind: "tap", effect: leaf("loot-x", [1]) };
        const character = (a: AbilityNode) => validateCard([a], "item", { character: true }).map(i => strictEnglish(i.message));
        expect(character(destroyed)).toEqual(["A character always stays in play: \"destroy this\" can't move it."]);
        expect(character(given)).toEqual(["A character always stays in play: \"give this to\" can't move it."]);
        expect(character(swapped)).toEqual(["A character always stays in play: \"swap this with\" can't move it."]);
        expect(character(loot)).toEqual([]);
        // An item may.
        for (const a of [destroyed, given, swapped]) expect(validateCard([a], "item")).toEqual([]);
    });

    it("a character stays a character: the card maker refuses what would make it a copy of an item (the engine leaves it)", () => {
        const copied: AbilityNode = { kind: "tap", effect: { kind: "leaf", id: "choose-a-non-eternal-passive-item-this-becomes-a-copy-of-that-it" } };
        expect(validateCard([copied], "item", { character: true }).map(i => strictEnglish(i.message))).toEqual(["A character always stays a character: \"this becomes a copy\" can't make it an item."]);
        // An item may.
        expect(validateCard([copied], "item")).toEqual([]);
    });

    it("attack modifiers come off in any order: a +1 leaving play after a -2 doesn't throw (a room discarded mid-resolution)", async () => {
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"] });
        const base = player1.attackPoints;
        const card = player1.character;
        game.entityHandler.addAttack(player1, 1, card); // a room's "+1 [atk]"
        game.entityHandler.addAttack(player1, -(base + 1), card); // down to 0
        expect(player1.attackPoints).toBe(0);
        expect(() => game.entityHandler.addAttack(player1, -1, card)).not.toThrow(); // the room leaves play
        expect(player1.attackPoints).toBe(0);
        game.entityHandler.addAttack(player1, base + 1, card); // the other modifier ends
        expect(player1.attackPoints).toBe(base);
    });

    it("a lasting ability about a player isn't offered on a monster, nor one about a monster's [dc] on a player's card (the audit never triggered them)", () => {
        const on = (id: string, kind: "monster" | "item", n?: number[]) => validateAbility({ kind: "static", id, n }, kind).length === 0;
        for (const id of ["each-time-a-player-dies-before-paying-penalties-loot-x", "if-another-player-declares-an-attack-on-a-monster-you-may-choose"]) {
            const n = id.endsWith("-x") ? [1] : undefined;
            expect([on(id, "monster", n), on(id, "item", n)]).toEqual([false, true]);
        }
        expect([on("every-other-time-this-takes-damage-each-turn-it-gains-x-dc-till", "monster", [1]), on("every-other-time-this-takes-damage-each-turn-it-gains-x-dc-till", "item", [1])]).toEqual([true, false]);
    });

    it("a loot card's \"the next time a player would roll a dice …\" leaves no cleaner on the discarded card (the effect lasts till that roll)", async () => {
        const { game, player1, card } = await gameWith("loot", ["The next time a player would roll a dice, they instead roll 2 dice. You choose one of the rolls as the result."]);
        game.cardHandler.addCardToHand(player1, card as LootCard);
        game.entityHandler.addLootPlay(player1, 1);
        await game.actions.playCard(player1, player1.hand.length - 1, []);
        for (let i = 0; i < 40 && !game.stack.isEmpty(); i++) await game.actions.resolveStack();
        expect(game.decks.loot.discard).toContain(card as LootCard);
        expect(card.cleaners.filter(f => f.toString().replace(/\s/g, "") !== "()=>{}")).toEqual([]);
    });

    it("an item's \"if the active player would gain this soul …\" stops listening when the item is destroyed as its player is dead", async () => {
        const { game, player1, card } = await gameWith("treasure", ["If the active player would gain this soul, they instead choose another player. That player gains this soul."]);
        const listening = () => (listenerCallbacks(game).get("on:soul:gained:before") ?? []).length;
        const before = listening();
        game.cardHandler.addInPlay(player1, card as ItemCard);
        expect(listening()).toBe(before + 1);
        (player1 as unknown as { _died: boolean })._died = true; // destroyed by the death penalty
        game.cardHandler.destroyCardsOrSouls([card]);
        (player1 as unknown as { _died: boolean })._died = false;
        expect(listening()).toBe(before);
    });

    it("Curse of the Soulless shuffled into the monster deck stops listening: discarded from the deck, it isn't given away", async () => {
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"] });
        const soulless = game.obtainCard("r-curse_of_the_soulless") as MonsterCard;
        const listening = () => (listenerCallbacks(game).get("on:card:discarded:before") ?? []).length;
        const before = listening();
        await game.cardHandler.addCurse(player1, soulless);
        game.cardHandler.removeCurse(player1, soulless); // out of play without being discarded
        game.decks.monster.addTopPosition(soulless);
        await Promise.resolve();
        expect(listening()).toBe(before);
        game.cardHandler.discard(soulless);
        expect(game.decks.monster.discard).toContain(soulless);
        expect(game.stack.isEmpty()).toBe(true);
    });

    it("an event's \"Roll- 4 or 4: Put this on top of the monster deck.\" that misses puts the event into discard, not nowhere", async () => {
        const ev = { id: "ev", type: "monster", subtype: "gevent", effectOutcome: ["Roll-\n4 or 4: Put this on top of the monster deck."], boxes: {}, i18n: { en: { name: "Ev" } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("ev1", ev)] });
        await game.resolveEntireStack();
        const card = game.obtainCard("custom-ev1-ev") as MonsterCard;
        game.decks.monster.addTopPosition(card);
        game.random = () => 0; // rolls a 1
        game.actions.declareAttack(player1);
        await game.actions.declareAttackOnEntity(player1, "topDeck", 0);
        for (let i = 0; i < 30 && !game.stack.isEmpty(); i++) await game.actions.resolveStack();
        expect(game.decks.monster.discard).toContain(card);
    });

    it("the monster attacked put into discard mid-attack (\"put each other monster into discard\") is out of the combat", async () => {
        const custom = { id: "found", type: "loot", effectOutcome: ["Put each other monster into discard."], boxes: {}, i18n: { en: { name: "Found" } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("found1", custom)], monsters: ["b2-fly", "b2-fatty"] });
        const card = (game.decks.loot as unknown as { getCard(f: (c: Card) => boolean): Card }).getCard(c => c.slug === "custom-found1-found");
        await game.resolveEntireStack();
        const monster = game.monsters[0]!;
        game.actions.declareAttack(player1);
        await game.actions.declareAttackOnEntity(player1, monster);
        expect(game.entitiesInCombat).toContain(monster);
        game.cardHandler.addCardToHand(player1, card as LootCard);
        game.entityHandler.addLootPlay(player1, 1);
        await game.actions.playCard(player1, player1.hand.length - 1, []);
        for (let i = 0; i < 40 && !game.stack.isEmpty(); i++) await game.actions.resolveStack();
        expect(game.monsters).not.toContain(monster);
        expect(game.entitiesInCombat).not.toContain(monster);
    });

    it("Keke Is You's \"this turn, if this would die …\" leaves no cleaner on the card once the turn is over (one more each turn)", async () => {
        const { game } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"] });
        await game.resolveEntireStack();
        const keke = game.obtainCard("rwz-keke_is_you") as MonsterCard;
        game.encounters.forceSetMonsterAtSlot(0, keke);
        const live = () => keke.cleaners.filter(f => f.toString().replace(/\s/g, "") !== "()=>{}").length;
        const counts: number[] = [];
        for (let turn = 0; turn < 3; turn++) {
            await game.endTurn();
            await game.resolveEntireStack();
            counts.push(live());
        }
        expect(counts[2]).toBe(counts[0]);
    });

    it("the owner of an item entering play is found while a later player has no character yet (setup: a room makes each item a D6 as it enters play)", async () => {
        const { game, player1, player2 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"] });
        const item = game.decks.treasure.cards[0] as ItemCard; // entering play: in no one's area yet
        const kept = (player2 as unknown as { _character: unknown })._character;
        (player2 as unknown as { _character: unknown })._character = undefined; // given after player 1's starting item
        try {
            expect(() => game.cardHandler.getOwner(item)).not.toThrow();
            expect(game.cardHandler.getOwner(player1.character)).toBe(player1);
        } finally { (player2 as unknown as { _character: unknown })._character = kept; }
    });

    it("a custom character's \"Swap this with a non-eternal item another player controls.\" leaves the character where it is", async () => {
        const card = (id: string, extra: Record<string, unknown>) => ({ id, boxes: {}, i18n: { en: { name: id } }, count: 1, minimumPlayers: 1, ...extra }) as unknown as CustomCard;
        const hero = card("hero", { type: "character", effectOutcome: ["[Tap Effect] Swap this with a non-eternal item another player controls."], stats: { healthPoints: 2, attackPoints: 1 }, eternalCard: "relic" });
        const relic = card("relic", { type: "eternal", effectOutcome: ["[Tap Effect] Loot 1."] });
        const { game, player1, player2 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["custom-start1-hero", "b2-isaac"], customCards: [customCardToEngineJson("start1", hero), customCardToEngineJson("start1", relic)] });
        await game.resolveEntireStack();
        const item = game.decks.treasure.cards.find(c => !c.eternal) as ItemCard;
        game.cardHandler.addInPlay(player2!, item);
        const character = player1.character;
        const stats = [player1.healthPoints, player1.attackPoints];
        const target = TargetBuilder.buildRandomValidTargets(game, player1, character, "inPlay") as { index: number | "tap"; targets: never[] };
        await game.actions.useCard("character", player1, 0, target.targets, target.index);
        for (let i = 0; i < 40 && !game.stack.isEmpty(); i++) await game.actions.resolveStack();
        expect(player1.character).toBe(character);
        expect(player2!.inPlay).not.toContain(character);
        expect(player2!.inPlay).toContain(item);
        expect([player1.healthPoints, player1.attackPoints]).toEqual(stats);
    });

    // Set 1042231 (a fuzz night): "… Choose a non-eternal passive item. This becomes a copy of that item till end of turn."
    // on the custom character made it that item, with the item's stats (none: its player had 0 [hp]).
    it("a custom character's \"This becomes a copy of that item\" leaves the character as it is", async () => {
        const card = (id: string, extra: Record<string, unknown>) => ({ id, boxes: {}, i18n: { en: { name: id } }, count: 1, minimumPlayers: 1, ...extra }) as unknown as CustomCard;
        const hero = card("hero", { type: "character", effectOutcome: ["[Tap Effect] Choose a non-eternal passive item. This becomes a copy of that item till end of turn."], stats: { healthPoints: 2, attackPoints: 1 }, eternalCard: "relic" });
        const relic = card("relic", { type: "eternal", effectOutcome: ["[Tap Effect] Loot 1."] });
        const { game, player1, player2 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["custom-start1-hero", "b2-isaac"], customCards: [customCardToEngineJson("start1", hero), customCardToEngineJson("start1", relic)] });
        await game.resolveEntireStack();
        const item = game.obtainCard("b2-belly_button") as ItemCard; // passive: no ↷ or paid ability
        game.cardHandler.addInPlay(player2!, item);
        const character = player1.character;
        const before = [character.slug, player1.healthPoints, player1.attackPoints];
        const target = TargetBuilder.buildRandomValidTargets(game, player1, character, "inPlay") as { index: number | "tap"; targets: never[] };
        expect(target.targets as unknown[]).toContain(item);
        await game.actions.useCard("character", player1, 0, target.targets, target.index);
        for (let i = 0; i < 40 && !game.stack.isEmpty(); i++) await game.actions.resolveStack();
        expect(player1.character).toBe(character);
        expect(character.isCopyOfAnotherCard).toBe(false);
        expect([character.slug, player1.healthPoints, player1.attackPoints]).toEqual(before);
    });

    it("an item destroyed while its \"this gains all of that item's abilities\" is on the stack gains nothing in the discard", async () => {
        const { game, player1, player2, card } = await gameWith("treasure", ["[Paid Effect] Pay 1¢:\nChoose an eternal item another player controls. This gains all of that item's abilities till the start of your next turn."]);
        await game.resolveEntireStack();
        game.cardHandler.addInPlay(player1, card as ItemCard);
        game.gainCoins(player1, 3, "debug");
        expect(player2!.inPlay.some(c => c.eternal)).toBe(true);
        await game.actions.useCard("inPlay", player1, player1.inPlay.indexOf(card as ItemCard), [], 0);
        game.cardHandler.destroyCardsOrSouls([card]); // its player died: the death penalty destroyed it
        for (let i = 0; i < 40 && !game.stack.isEmpty(); i++) await game.actions.resolveStack();
        expect(game.decks.treasure.discard).toContain(card as ItemCard);
        expect(card.cleaners.filter(f => f.toString().replace(/\s/g, "") !== "()=>{}")).toEqual([]);
    });

    it("a monster that becomes an item with \"Each time a player is killed by another player, …\" is read: \"killed\" in the item's ability isn't about its killer", async () => {
        const text = "When this dies, this becomes an item with \"Each time a player is killed by another player, loot 1.\" and loses all other abilities. The active player gains it.";
        const nail = { id: "nail", type: "monster", subtype: "bmonster", effectOutcome: [text], stats: { healthPoints: 2, attackPoints: 1, evasionPoints: 3 }, rewards: { coin: 1 }, boxes: {}, i18n: { en: { name: "Nail" } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
        const { game, player1, player2 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("kill1", nail)], monsters: ["custom-kill1-nail"] });
        const drain = async () => { for (let i = 0; i < 40 && !game.stack.isEmpty(); i++) await game.actions.resolveStack(); };
        await drain();
        const mob = game.monsters.find(m => m.card.slug === "custom-kill1-nail")!;
        const [active, other] = game.currentPlayer === player1 ? [player1, player2!] : [player2!, player1];
        game.entityHandler.kill(active, mob, { card: active.character, visualEffectBox: undefined });
        await drain();
        expect(active.inPlay.some(c => c.slug === "custom-kill1-nail")).toBe(true);
        const hand = active.hand.cards.length;
        game.entityHandler.kill(active, other, { card: active.character, visualEffectBox: undefined });
        await drain();
        expect(active.hand.cards.length).toBe(hand + 1);
    });

    it("Soul of Greed goes to one player when a gain makes each player gain ¢: the check a gain inside it made doesn't run again", async () => {
        const card = (id: string, extra: Record<string, unknown>) => ({ id, boxes: {}, i18n: { en: { name: id } }, count: 1, minimumPlayers: 1, ...extra }) as unknown as CustomCard;
        const banker = card("banker", { type: "character", effectOutcome: ["[Tap Effect] Loot 1."], stats: { healthPoints: 2, attackPoints: 1 }, eternalCard: "vault" });
        const vault = card("vault", { type: "eternal", effectOutcome: ["If a player would gain any amount of ¢, instead each player gains that much ¢."] });
        const { game, player1, player2 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["custom-greed1-banker", "b2-isaac"], customCards: [customCardToEngineJson("greed1", banker), customCardToEngineJson("greed1", vault)], bonusSouls: ["b2-soul_of_greed"] });
        await game.resolveEntireStack();
        for (const p of [player1, player2!]) (p as unknown as { _coin: number })._coin = 20;
        game.gainCoins(player1, 5, "debug"); // each player has 25¢: the first check run gives the soul
        const holders = game.players.filter(p => p.souls.some(s => s.slug === "b2-soul_of_greed"));
        expect(holders.length).toBe(1);
        expect(duplicates(game)).toEqual([]);
    });

    it("a roll after a cost that chooses items reads the player chosen before it: \"Destroy 2 items you control: Choose a player. Roll- That player gains ¢ equal to the result.\"", async () => {
        const { game, player1, card } = await gameWith("treasure", ["[Paid Effect] Destroy 2 items you control:\nChoose a player. Roll-\nThat player gains ¢ equal to the result."]);
        await game.resolveEntireStack();
        const item = card as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        const paying = game.decks.treasure.cards.filter(c => !c.eternal && c.effectOutcomes.every(t => !t.toLowerCase().includes("enters play"))).slice(0, 2);
        for (const c of paying) game.cardHandler.addInPlay(player1, c);
        const built = TargetBuilder.buildRandomValidTargets(game, player1, item, "inPlay") as { index: number | "tap"; targets: unknown[] };
        expect(typeof built).toBe("object");
        const chosen = built.targets.at(-1) as typeof player1;
        expect(game.players).toContain(chosen);
        const coins = new Map(game.players.map(p => [p, p.coins]));
        // The cost's two items (the random ones may name one twice), then the player.
        await game.actions.useCard("inPlay", player1, player1.inPlay.indexOf(item), [...paying, chosen] as never[], built.index);
        game.random = () => 0.4; // rolls a 3
        const { logged } = await (async () => { const out: string[] = []; const error = console.error; console.error = (...a: unknown[]) => { out.push(a.map(String).join(" ")); }; try { for (let i = 0; i < 40 && !game.stack.isEmpty(); i++) await game.actions.resolveStack(); } finally { console.error = error; } return { logged: out }; })();
        expect(logged).toEqual([]);
        expect(chosen.coins).toBe(coins.get(chosen)! + 3);
    });

    it("an event whose only ability is \"The active player may attack an additional time this turn.\" has it as its effect (XL Floor has it beside another)", async () => {
        const ev = { id: "ev", type: "monster", subtype: "bevent", effectOutcome: ["The active player may attack an additional time this turn."], boxes: {}, i18n: { en: { name: "Ev" } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
        const attacksAfter = async (slug: string) => {
            const { game } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("ev2", ev)] });
            await game.resolveEntireStack();
            game.decks.monster.addTopPosition(game.obtainCard(slug) as MonsterCard);
            const p = game.currentPlayer;
            game.actions.declareAttack(p);
            await game.actions.declareAttackOnEntity(p, "topDeck", 0);
            const logged: string[] = [];
            const error = console.error;
            console.error = (...a: unknown[]) => { logged.push(a.map(String).join(" ")); };
            try { for (let i = 0; i < 30 && !game.stack.isEmpty(); i++) await game.actions.resolveStack(); } finally { console.error = error; }
            return { logged, attacks: p.attackThisTurn };
        };
        const official = await attacksAfter("b2-xl_floor");
        const custom = await attacksAfter("custom-ev2-ev");
        expect(custom.logged).toEqual([]);
        expect(custom.attacks).toBe(official.attacks);
    });

    it("a ↷ ability whose cost can't be paid (\"[Tap Effect] Remove 1 counter from this: …\", \"Discard 2 loot cards: …\") can't be used (Golden Trinket's choice makes the same check)", async () => {
        for (const text of ["[Tap Effect] Remove 1 counter from this:\nLoot 1.", "[Tap Effect] Discard 2 loot cards:\nGain 3¢."]) {
            const { game, player1, card } = await gameWith("treasure", [text]);
            await game.resolveEntireStack();
            const item = card as ItemCard;
            game.cardHandler.addInPlay(player1, item);
            expect(item.counters.value("normal")).toBe(0);
            expect(player1.hand.cards.length).toBe(0);
            expect(game.actions.canActivate(item, player1)).not.toBe(true);
            expect(TargetBuilder.verifyPaiementCanBeMade(game, player1, item, text)).not.toBe(true);
            // Paid, it can.
            game.cardHandler.addToCounter(player1, item, "normal", 1);
            game.cardHandler.loot(player1, 2);
            expect(TargetBuilder.verifyPaiementCanBeMade(game, player1, item, text)).toBe(true);
        }
    });

    it("an item's \"Give this card to another player.\" asks which player with the ability's other targets, and gives it to that player (not to the cost's item)", async () => {
        for (const cost of ["Pay 1¢", "Destroy an item you control"]) {
            const { game, player1, player2, card } = await gameWith("treasure", [`[Paid Effect] ${cost}:\nGive this card to another player, then loot 1.`]);
            await game.resolveEntireStack();
            const item = card as ItemCard;
            game.cardHandler.addInPlay(player1, item);
            const other = game.decks.treasure.cards.find(c => !c.eternal && c.effectOutcomes.every(t => !t.toLowerCase().includes("enters play")))!;
            game.cardHandler.addInPlay(player1, other);
            game.gainCoins(player1, 2, "debug");
            const built = TargetBuilder.buildRandomValidTargets(game, player1, item, "inPlay") as { index: number | "tap"; targets: unknown[] };
            expect(built.targets).toContain(player2);
            const targets = built.targets.map(t => t === item ? other : t); // the other item pays, not this one
            const hand = player1.hand.cards.length;
            await game.actions.useCard("inPlay", player1, player1.inPlay.indexOf(item), targets as never[], built.index);
            for (let i = 0; i < 40 && !game.stack.isEmpty(); i++) await game.actions.resolveStack();
            expect(player2!.inPlay).toContain(item);
            expect(player1.hand.cards.length).toBe(hand + 1);
        }
    });

    it("a curse whose \"Each time a monster or player dies, this becomes a soul. Gain it.\" resolves leaves its player's curses: it's a soul only", async () => {
        const hex = { id: "hex", type: "monster", subtype: "curse", effectOutcome: ["Each time a monster or player dies, this becomes a soul. Gain it."], boxes: {}, i18n: { en: { name: "Hex" } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
        const { game, player1, player2 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("hex1", hex)] });
        await game.resolveEntireStack();
        const curse = game.obtainCard("custom-hex1-hex") as MonsterCard;
        await game.cardHandler.addCurse(player1, curse);
        await game.resolveEntireStack();
        game.entityHandler.kill(player1, player2!, { card: player1.character, visualEffectBox: undefined });
        for (let i = 0; i < 40 && !game.stack.isEmpty(); i++) await game.actions.resolveStack();
        expect(player1.souls).toContain(curse);
        expect(player1.curses).not.toContain(curse);
        expect(duplicates(game)).toEqual([]);
    });

    it("a trinket's \"Each time you would die, put this on the bottom of the loot deck.\" takes it out of play: it stops listening in the deck", async () => {
        const charm = { id: "charm", type: "loot", trinket: true, effectOutcome: ["Each time you would die, put this on the bottom of the loot deck."], boxes: {}, i18n: { en: { name: "Charm" } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
        const { game, player1, player2 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("charm1", charm)] });
        await game.resolveEntireStack();
        const trinket = game.obtainCard("custom-charm1-charm") as LootCard;
        expect(trinket.trinket).toBe(true);
        game.cardHandler.addInPlay(player1, trinket);
        game.entityHandler.kill(player2!, player1, { card: player2!.character, visualEffectBox: undefined });
        for (let i = 0; i < 40 && !game.stack.isEmpty(); i++) await game.actions.resolveStack();
        expect(game.decks.loot.cards).toContain(trinket);
        expect(player1.inPlay).not.toContain(trinket);
        expect(trinket.cleaners.filter(f => f.toString().replace(/\s/g, "") !== "()=>{}")).toEqual([]);
    });

    it("a player with a counter of one type and a character with another (\"Put a gut counter on the active player.\") has their state built", async () => {
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"] });
        player1.counters.addToCounter(1, "gut");
        player1.character.counters.addToCounter(2, "normal");
        expect(() => JSON.stringify(game.detailedStateJSON(player1))).not.toThrow();
        expect(player1.countersJson?.map(c => [c.type, c.value]).sort()).toEqual([["gut", 1], ["normal", 2]]);
    });

    it("a curse's own \"destroy this\" (\"Each time a player rolls a 6, you may destroy this.\") takes it out of its player's curses", async () => {
        const jinx = { id: "jinx", type: "monster", subtype: "curse", effectOutcome: ["Each time a player rolls a 6, you may destroy this."], boxes: {}, i18n: { en: { name: "Jinx" } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("jinx1", jinx)] });
        await game.resolveEntireStack();
        const curse = game.obtainCard("custom-jinx1-jinx") as MonsterCard;
        await game.cardHandler.addCurse(player1, curse);
        await game.resolveEntireStack();
        expect(game.cardHandler.destroyCardsOrSouls([curse])).toBe(true);
        expect(player1.curses).not.toContain(curse);
        expect(game.decks.monster.discard).toContain(curse);
        expect(duplicates(game)).toEqual([]);
    });

    it("\"Give this card to another player, then …\" that gives nothing (the card changed hands meanwhile) leaves the next effect its own target", async () => {
        const { game, player1, player2, card } = await gameWith("treasure", ["[Paid Effect] Pay 1¢:\nGive this card to another player, then deal 1 damage to a player."]);
        await game.resolveEntireStack();
        const item = card as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        game.gainCoins(player1, 2, "debug");
        const built = TargetBuilder.buildRandomValidTargets(game, player1, item, "inPlay") as { index: number | "tap"; targets: unknown[] };
        // Given to player 2, the damage to player 1.
        await game.actions.useCard("inPlay", player1, player1.inPlay.indexOf(item), [player2, player1] as never[], built.index);
        game.cardHandler.give(player1, player2!, item); // given meanwhile: this gives nothing
        const hp = [player1.currentHealthPoints, player2!.currentHealthPoints];
        for (let i = 0; i < 40 && !game.stack.isEmpty(); i++) await game.actions.resolveStack();
        expect([player1.currentHealthPoints, player2!.currentHealthPoints]).toEqual([hp[0]! - 1, hp[1]!]);
    });

    /** What the game logs as errors while f runs (an effect whose resolution stopped). */
    const errorsDuring = async (f: () => Promise<unknown>): Promise<string[]> => {
        const errors: string[] = [];
        const original = console.error;
        console.error = (...args: unknown[]) => { errors.push(args.map(a => (a instanceof Error ? a.message : String(a))).join(" ")); };
        try { await f(); } finally { console.error = original; }
        return errors;
    };
    const resolveAll = async (game: Game) => { for (let i = 0; i < 40 && !game.stack.isEmpty(); i++) await game.actions.resolveStack(); };
    const liveCleaners = (card: Card) => card.cleaners.filter(f => f.toString().replace(/\s/g, "") !== "()=>{}");

    it("Sisters Vis' \"if this dies this turn\" leaves nothing on the card once the turn is over (it was kept, and went with it to the discard pile)", async () => {
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"] });
        await game.resolveEntireStack();
        const mob = game.obtainCard("r-sisters_vis") as MonsterCard;
        game.encounters.forceSetMonsterAtSlot(0, mob);
        const ent = game.monsters.find(m => m.card === mob)!;
        const own = liveCleaners(mob).length; // its abilities' subscription, while it is in play
        game.actions.declareAttack(player1);
        await game.actions.declareAttackOnEntity(player1, ent);
        await resolveAll(game); // the other player is chosen
        expect(liveCleaners(mob)).toHaveLength(own + 1);
        game.entityHandler.endCombat();
        await resolveAll(game);
        await game.endTurn();
        for (let i = 0; i < 20 && game.currentPlayer === player1; i++) await game.actions.resolveStack();
        expect(game.currentPlayer).not.toBe(player1);
        expect(liveCleaners(mob)).toHaveLength(own);
    });

    it("\"each player may play a copy of it\" while replacement effects wait to be ordered: nobody plays it, as nothing goes above them", async () => {
        const { game, player1, player2 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"] });
        await game.resolveEntireStack();
        const penny = game.obtainCard("b2-a_penny") as LootCard;
        game.decks.loot.addTopPosition(penny);
        const waiting = new ReplacementOnStack(game, { data: new EffectData(penny, () => player1, []), apply: async () => {}, listener: null }, () => true);
        game.stack.push(waiting);
        game.select = (async (_p: unknown, _min: number, max: number, options: unknown[]) => ({ selected: options.slice(0, max), remaining: options.slice(max) })) as never;
        const coins = [player1.coins, player2!.coins];
        const played = await revealTopLootDeckAndEachPlayerMayPlayFreeCopyEffect(game)(new EffectData(player1.character, () => player1, []));
        expect(played).toBe(true);
        expect(game.stack.peek()).toBe(waiting);
        expect([player1.coins, player2!.coins]).toEqual(coins);
    });

    it("\"Cancel your attack, then cancel an attack on a monster and put that monster card on the bottom of the monster deck.\": the second has no attack left to cancel, and does nothing", async () => {
        const { game, player1, card } = await gameWith("loot", ["Cancel your attack, then cancel an attack on a monster and put that monster card on the bottom of the monster deck."]);
        await game.resolveEntireStack();
        const ent = game.monsters[0]!;
        game.actions.declareAttack(player1);
        await game.actions.declareAttackOnEntity(player1, ent);
        await resolveAll(game);
        game.cardHandler.addCardToHand(player1, card as LootCard);
        game.entityHandler.addLootPlay(player1, 1);
        const built = TargetBuilder.buildRandomValidTargets(game, player1, card as LootCard, "hand") as { targets: unknown[] };
        expect(built.targets).toEqual([ent]);
        const errors = await errorsDuring(async () => {
            await game.actions.playCard(player1, player1.hand.length - 1, built.targets as never[]);
            await resolveAll(game);
        });
        expect(errors).toEqual([]);
        expect(player1.isEngagedInCombat).toBe(false);
        expect(game.monsters).toContain(ent);
    });

    it("\"At the end of each turn, this becomes a soul and loses all abilities.\" on a monster: refused by the catalogue, and nothing happens in a game", async () => {
        expect(validateAbility({ kind: "trigger", id: "end-of-each-turn", effect: { kind: "leaf", id: "this-becomes-a-soul-and-loses-all-abilities" } }, "monster").length).toBeGreaterThan(0);
        expect(validateAbility({ kind: "paid", cost: { id: "pay-coins", n: [1] }, effect: { kind: "leaf", id: "this-becomes-a-soul-and-loses-all-abilities" } }, "item")).toEqual([]);
        const soulless = { id: "ghost", type: "monster", subtype: "bmonster", stats: { healthPoints: 2, attackPoints: 1, evasionPoints: 3 }, rewards: { coin: 1 }, effectOutcome: ["At the end of each turn, this becomes a soul and loses all abilities."], boxes: {}, i18n: { en: { name: "Ghost" } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("ghost1", soulless)] });
        await game.resolveEntireStack();
        const mob = game.obtainCard("custom-ghost1-ghost") as MonsterCard;
        game.encounters.forceSetMonsterAtSlot(0, mob);
        const errors = await errorsDuring(async () => {
            await game.endTurn();
            for (let i = 0; i < 20 && game.currentPlayer === player1; i++) await game.actions.resolveStack();
        });
        expect(errors).toEqual([]);
        expect(game.monsters.some(m => m.card === mob)).toBe(true);
        expect(game.players.some(p => p.souls.includes(mob))).toBe(false);
    });

    it("\"Put counters on this equal to the amount of damage taken\" after a cost has no amount: no counters (they became NaN), and \"remove any number of counters\" with none does nothing", async () => {
        const { game, player1, card } = await gameWith("treasure", [
            "[Paid Effect] Discard a loot card:\nPut counters on this equal to the amount of damage taken. Then, if this has 1+ counters, remove 1 counters from this and gain 1 treasure.",
            "[Paid Effect] Discard 2 loot cards:\nYou may remove any number of counters from this. Gain +3 [atk] for your next attack roll this turn for each counter removed this way.",
        ]);
        await game.resolveEntireStack();
        const item = card as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        for (let i = 0; i < 3; i++) game.cardHandler.addCardToHand(player1, game.decks.loot.draw());
        const use = async (index: number) => {
            const built = TargetBuilder.buildRandomValidTargets(game, player1, item, "inPlay") as { index: number | "tap"; targets: unknown[] };
            const ability = item.activeEffectList.find(e => e.index === index)!;
            expect(TargetBuilder.validTargetExists(game, player1, item, ability.index, ability.visualEffectBox.startIndex)).toBe(true);
            const targets = index === built.index ? built.targets : [player1.hand.cards[0]!, player1.hand.cards[1]].slice(0, index + 1);
            await game.actions.useCard("inPlay", player1, player1.inPlay.indexOf(item), targets as never[], index);
            await resolveAll(game);
        };
        const errors = await errorsDuring(async () => {
            await use(0);
            expect(item.counters.value("normal")).toBe(0);
            game.cardHandler.recharge(item);
            await use(1);
        });
        expect(errors).toEqual([]);
        expect(Number.isInteger(item.counters.value("normal"))).toBe(true);
    });

    it("Ballos' \"if it had no counters on it, put a counter on it, and put it in a monster slot not being attacked\" only once this died: alive, it was in two slots", async () => {
        const leaf: EffectNode = { kind: "leaf", id: "if-it-had-no-counters-on-it-put-a-counter-on-it-and-put-it-in-a" };
        expect(validateAbility({ kind: "trigger", id: "this-dies-after-rewards", effect: leaf }, "monster")).toEqual([]);
        expect(validateAbility({ kind: "trigger", id: "this-takes-damage", effect: leaf }, "monster").map(i => strictEnglish(i.message))).toContain("Only once this monster died: after \"when this dies, after gaining rewards, \".");
        const runner = { id: "runner", type: "monster", subtype: "bmonster", stats: { healthPoints: 3, attackPoints: 1, evasionPoints: 3 }, rewards: { coin: 1 }, effectOutcome: ["Each time this takes damage, if it had no counters on it, put a counter on it, and put it in a monster slot not being attacked."], boxes: {}, i18n: { en: { name: "Runner" } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("runner1", runner)] });
        await game.resolveEntireStack();
        const mob = game.obtainCard("custom-runner1-runner") as MonsterCard;
        game.encounters.forceSetMonsterAtSlot(0, mob);
        const ent = game.monsters.find(m => m.card === mob)!;
        game.entityHandler.dealDamage(player1, ent, { card: player1.character, visualEffectBox: undefined }, 1);
        await resolveAll(game);
        expect(game.monsters.filter(m => m.card === mob)).toHaveLength(1);
        expect(duplicates(game)).toEqual([]);
    });

    it("\"Players can't play more than one loot card each turn.\" coming into play, or changing control, mid-turn counts the loot cards already played this turn", async () => {
        const famine = { id: "famine", type: "loot", trinket: true, effectOutcome: ["Players can't play more than one loot card each turn."], boxes: {}, i18n: { en: { name: "Famine" } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
        const { game, player1, player2 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("famine1", famine)] });
        await game.resolveEntireStack();
        const trinket = game.obtainCard("custom-famine1-famine") as LootCard;
        const penny = game.obtainCard("b2-a_penny") as LootCard;
        game.cardHandler.addCardToHand(player1, penny);
        game.entityHandler.addLootPlay(player1, 2);
        await game.actions.playCard(player1, player1.hand.cards.indexOf(penny), []);
        await resolveAll(game);
        expect(player1.canIUseLootThisTurn).toBe(true);
        game.cardHandler.addInPlay(player2!, trinket);
        expect(player1.canIUseLootThisTurn).toBe(false);
        // Given to player 1 and back: still the same turn.
        game.cardHandler.give(player2!, player1, trinket);
        game.cardHandler.give(player1, player2!, trinket);
        expect(player1.canIUseLootThisTurn).toBe(false);
        expect(player2!.canIUseLootThisTurn).toBe(true);
    });

    it("a loot card's cost reads its own targets: \"[Paid Effect] Destroy an item you control:\\nChoose one-…\" resolves the option chosen, not the item destroyed", async () => {
        const { game, player1, card } = await gameWith("loot", ["[Paid Effect] Destroy an item you control:\nChoose one-\nGain 1¢.\nGain 2¢."]);
        await game.resolveEntireStack();
        const item = game.decks.treasure.cards.find(c => !c.eternal && c.effectOutcomes.every(t => !t.toLowerCase().includes("enters play")))! as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        game.cardHandler.addCardToHand(player1, card as LootCard);
        game.entityHandler.addLootPlay(player1, 1);
        const built = TargetBuilder.buildRandomValidTargets(game, player1, card as LootCard, "hand") as { targets: unknown[] };
        expect(built.targets).toContain(item);
        const coins = player1.coins;
        const errors = await errorsDuring(async () => {
            await game.actions.playCard(player1, player1.hand.cards.indexOf(card as LootCard), built.targets as never[]);
            await resolveAll(game);
        });
        expect(errors).toEqual([]);
        expect(player1.inPlay).not.toContain(item);
        expect(player1.coins).toBeGreaterThan(coins);
    });

    it("\"Flip an eternal item you control if able, then deal 1 damage to a player.\": the damage goes to the player chosen, not to the item flipped", async () => {
        const custom = { id: "found", type: "loot", effectOutcome: ["Flip an eternal item you control if able, then deal 1 damage to a player."], boxes: {}, i18n: { en: { name: "Found" } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
        const { game, player1, player2 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["rwz-quote", "b2-lilith"], customCards: [customCardToEngineJson("found1", custom)] });
        await game.resolveEntireStack();
        const card = game.obtainCard("custom-found1-found") as LootCard;
        const eternal = player1.inPlay[0]! as ItemCard;
        expect(eternal.eternal).toBe(true);
        const flipped = eternal.flipped;
        game.cardHandler.addCardToHand(player1, card);
        game.entityHandler.addLootPlay(player1, 1);
        const hp = player2!.currentHealthPoints;
        const errors = await errorsDuring(async () => {
            await game.actions.playCard(player1, player1.hand.cards.indexOf(card), [eternal, player2] as never[]);
            await resolveAll(game);
        });
        expect(errors).toEqual([]);
        expect(eternal.flipped).toBe(!flipped);
        expect(player2!.currentHealthPoints).toBe(hp - 1);
    });

    it("\"[Paid Effect] Destroy an item you control: Choose a shop item. This gains the abilities of that item …\" that destroyed itself gains nothing in the discard", async () => {
        const { game, player1, card } = await gameWith("treasure", ["[Paid Effect] Destroy an item you control:\nChoose a shop item. This gains the abilities of that item till the start of your next turn. Recharge this."]);
        await game.resolveEntireStack();
        const item = card as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        const errors = await errorsDuring(async () => {
            await game.actions.useCard("inPlay", player1, player1.inPlay.indexOf(item), [item] as never[], 0);
            await resolveAll(game);
        });
        expect(errors).toEqual([]);
        expect(game.decks.treasure.discard).toContain(item);
        expect(liveCleaners(item)).toEqual([]);
    });

    it("two cards with \"If a player would gain any amount of ¢, instead each player gains that much ¢.\" don't give each other's gains back forever", async () => {
        const echo = { id: "echo", type: "treasure", subtype: "ptreasure", effectOutcome: ["If a player would gain any amount of ¢, instead each player gains that much ¢."], boxes: {}, i18n: { en: { name: "Echo" } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
        const { game, player1, player2 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("echo1", echo)], rooms: true });
        await game.resolveEntireStack();
        game.rooms!.forceRoomAtSlot(0, game.obtainCard("r-equality") as RoomCard);
        game.cardHandler.addInPlay(player2!, game.obtainCard("custom-echo1-echo") as ItemCard);
        const coins = [player1.coins, player2!.coins];
        const errors = await errorsDuring(async () => { game.gainCoins(player1, 1, "debug"); await resolveAll(game); });
        expect(errors).toEqual([]);
        // Player 1's gain, then each other player's, once for each card.
        expect([player1.coins, player2!.coins]).toEqual([coins[0]! + 1, coins[1]! + 2]);
    });

    it("an item's ability with a line break of its own (\"each non-active player rolls:\\n3-4: …\") is refused inside \"becomes an item with\" (read on one line, it couldn't be parsed), and its faces are in order", () => {
        const leaf = (n: number[]): EffectNode => ({ kind: "leaf", id: "each-non-active-player-rolls-x-x-they-must-make-an-attack-roll-a", n });
        const asItem = (n: number[]): AbilityNode => ({ kind: "trigger", id: "this-dies", effect: { kind: "becomesItem", card: "monster", ability: { kind: "trigger", id: "you-declare-an-attack", effect: leaf(n) } } });
        expect(validateAbility(asItem([3, 4]), "monster").map(i => strictEnglish(i.message))).toEqual(["Takes several lines: the item's ability is written on one line."]);
        const own: AbilityNode = { kind: "trigger", id: "you-declare-an-attack", effect: leaf([3, 4]) };
        expect(validateAbility(own, "item")).toEqual([]);
        expect(renderAbility(own)).toContain("rolls:\n3-4: ");
        expect(validateAbility({ ...own, effect: leaf([4, 3]) }, "item").map(i => strictEnglish(i.message))).toEqual(["Faces from 1 to 6, in order, each at most once."]);
    });

    it("a monster's \"the next time a player would roll a dice, they instead roll 2 dice. You choose one of the rolls as the result.\": the active player chooses", async () => {
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"] });
        await game.resolveEntireStack();
        const ent = game.monsters[0]!;
        rollXChoose1Effect(game, 2, true, "issuer")(new EffectData(ent.card, () => ent, []));
        const choosers: unknown[] = [];
        game.select = (async (player: unknown, _min: number, max: number, options: unknown[]) => { choosers.push(player); return { selected: options.slice(0, max), remaining: options.slice(max) }; }) as never;
        game.actions.declareAttack(player1);
        await game.actions.declareAttackOnEntity(player1, ent);
        const errors = await errorsDuring(async () => { game.actions.attackRoll(player1); await resolveAll(game); });
        expect(errors).toEqual([]);
        expect(choosers).toContain(player1);
    });

    it("a copy's targets chosen as it resolves: \"Choose one-\" after a cost's item and player has its options (the targets chosen so far were read raw: none fit)", async () => {
        const custom = { id: "found", type: "loot", effectOutcome: ["[Paid Effect] Give another non-eternal item you control to another player:\nChoose one-\nRecharge each item a player controls.\nDeal 1 damage to a monster. Flip a dice roll."], boxes: {}, i18n: { en: { name: "Found" } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, playerCount: 3, characters: ["b2-isaac", "b2-lilith", "b2-eve"], customCards: [customCardToEngineJson("found1", custom)] });
        await game.resolveEntireStack();
        const card = game.obtainCard("custom-found1-found") as LootCard;
        const items = game.decks.treasure.cards.filter(c => !c.eternal && c.effectOutcomes.every(t => !t.toLowerCase().includes("enters play"))).slice(0, 2) as ItemCard[];
        for (const item of items) game.cardHandler.addInPlay(player1, item);
        expect(TargetBuilder.validTargetExists(game, player1, card, "tap")).toBe(true);
        game.select = (async (_p: unknown, min: number, _max: number, options: unknown[]) => ({ selected: options.slice(0, Math.max(min, 1)), remaining: [] })) as never;
        const targets = await TargetBuilder.buildTargetsOnResolve(game, player1, card, "tap");
        expect(targets).toContain(items[0]);
        expect(targets).toContain("recharge each item a player controls.");
    });

    it("a test game whose first turn ends as it starts (\"As your turn starts, end the turn. …\") goes on to the next turn: setting it up kept the end of the turn", async () => {
        const { game, player1 } = await gameWithEternal(["As your turn starts, end the turn. Cancel everything that hasn't resolved."]);
        expect(game.isEndPhase).toBe(true);
        await resolveAll(game);
        expect(game.currentPlayer).not.toBe(player1);
        expect(game.isEndPhase).toBe(false);
    });

    it("\"Put this on the bottom of the loot deck\" after the card moved (a roll resolves once it is in the discard, or twice) puts it there once", async () => {
        const { game, player1, card } = await gameWith("loot", ["Roll 2 times-\n1-3: Put this on the bottom of the loot deck.\n4-6: Put this on the bottom of the loot deck."]);
        await game.resolveEntireStack();
        game.cardHandler.addCardToHand(player1, card as LootCard);
        game.entityHandler.addLootPlay(player1, 1);
        const errors = await errorsDuring(async () => {
            await game.actions.playCard(player1, player1.hand.cards.indexOf(card as LootCard), []);
            await resolveAll(game);
        });
        expect(errors).toEqual([]);
        expect(game.decks.loot.cards.filter(c => c === card)).toHaveLength(1);
        expect(game.decks.loot.cards.at(-1)).toBe(card as LootCard);
        expect(game.decks.loot.discard).not.toContain(card as LootCard);
    });

    it("a room's \"If this would be destroyed, it becomes a soul instead.\" takes it out of its slot: it was a soul and a room", async () => {
        const vault = { id: "vault", type: "room", effectOutcome: ["If this would be destroyed, it becomes a soul instead."], boxes: {}, i18n: { en: { name: "Vault" } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("vault1", vault)], rooms: true });
        await game.resolveEntireStack();
        const room = game.obtainCard("custom-vault1-vault") as RoomCard;
        game.rooms!.forceRoomAtSlot(0, room);
        expect(game.rooms!.activeRooms).toContain(room);
        const errors = await errorsDuring(async () => { game.cardHandler.destroyCardsOrSouls([room]); await resolveAll(game); });
        expect(errors).toEqual([]);
        expect(game.rooms!.activeRooms).not.toContain(room);
        expect(player1.souls.filter(c => c === room)).toHaveLength(1);
    });

    it("\"At the end of each turn, destroy this.\" on a monster put under an item meanwhile destroys nothing: it was discarded and stayed under the item", async () => {
        const mobCard = { id: "mob", type: "monster", subtype: "cmonster", stats: { healthPoints: 2, attackPoints: 1, evasionPoints: 3 }, rewards: { coin: 1 }, effectOutcome: ["At the end of each turn, destroy this."], boxes: {}, i18n: { en: { name: "Mob" } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("mob1", mobCard)] });
        await game.resolveEntireStack();
        const mob = game.obtainCard("custom-mob1-mob") as MonsterCard;
        game.encounters.forceSetMonsterAtSlot(0, mob);
        const ent = game.monsters.find(m => m.card === mob)!;
        const item = player1.inPlay[0]! as ItemCard;
        expect(putMonsterUnderThisEffect(game)(new EffectData(item, () => player1, [ent]))).toBe(true);
        for (const text of ["destroy this.", "destroy this"])
            expect(await effectParser(text, game).effectFunction(new EffectData(mob, () => player1, []))).toBe(false);
        expect(game.decks.monster.discard).not.toContain(mob);
        expect(item.tags.underThis).toEqual([mob]);
    });

    it("a character's \"Take 2 damage and put a counter on this. Then, if this has 1+ counters, it becomes a soul and loses all abilities.\" leaves it its player's character, not a soul", async () => {
        const card = (id: string, extra: Record<string, unknown>) => ({ id, boxes: {}, i18n: { en: { name: id } }, count: 1, minimumPlayers: 1, ...extra }) as unknown as CustomCard;
        const hero = card("hero", { type: "character", effectOutcome: ["[Tap Effect] Take 2 damage and put a counter on this. Then, if this has 1+ counters, it becomes a soul and loses all abilities."], stats: { healthPoints: 4, attackPoints: 1 }, eternalCard: "relic" });
        const relic = card("relic", { type: "eternal", effectOutcome: ["[Tap Effect] Gain 1¢."] });
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["custom-soul1-hero", "b2-isaac"], customCards: [customCardToEngineJson("soul1", hero), customCardToEngineJson("soul1", relic)] });
        await game.resolveEntireStack();
        const character = player1.character;
        const errors = await errorsDuring(async () => {
            await game.actions.useCard("character", player1, 0, [], "tap");
            await resolveAll(game);
        });
        expect(errors).toEqual([]);
        expect(player1.character).toBe(character);
        expect(player1.souls).not.toContain(character);
        expect(player1.healthPoints).toBe(4);
    });

    it("\"Deal 1 damage to another player, then look at the top 3 cards of the monster or room deck …\" reads the player chosen with it: the deck was read from the player", async () => {
        const { game, player1, player2, card } = await gameWith("treasure", ["[Paid Effect] Pay 1¢:\nDeal 1 damage to another player, then look at the top 3 cards of the monster or room deck and put them back in any order."]);
        await game.resolveEntireStack();
        const item = card as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        game.gainCoins(player1, 2, "debug");
        game.select = (async (_p: unknown, min: number, max: number, options: unknown[]) => ({ selected: options.slice(0, Math.max(min, Math.min(max, 1))), remaining: [] })) as never;
        const hp = player2!.currentHealthPoints;
        const errors = await errorsDuring(async () => {
            await game.actions.useCard("inPlay", player1, player1.inPlay.indexOf(item), [player2, game.decks.monster] as never[], 0);
            await resolveAll(game);
        });
        expect(errors).toEqual([]);
        expect(player2!.currentHealthPoints).toBe(hp - 1);
    });

    it("\"Players can't activate more than one ability each turn.\" coming into play, or changing control, mid-turn counts the abilities already activated this turn", async () => {
        const limit = { id: "limit", type: "treasure", subtype: "ptreasure", effectOutcome: ["Players can't activate more than one ability each turn."], boxes: {}, i18n: { en: { name: "Limit" } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
        const tapper = { id: "tapper", type: "treasure", subtype: "atreasure", effectOutcome: ["[Tap Effect] Gain 1¢."], boxes: {}, i18n: { en: { name: "Tapper" } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
        const { game, player1, player2 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("limit1", limit), customCardToEngineJson("limit1", tapper)] });
        await game.resolveEntireStack();
        const item = game.obtainCard("custom-limit1-tapper") as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        await game.actions.useCard("inPlay", player1, player1.inPlay.indexOf(item), [], "tap");
        await resolveAll(game);
        expect(player1.canIActivateThisTurn).toBe(true);
        const card = game.obtainCard("custom-limit1-limit") as ItemCard;
        game.cardHandler.addInPlay(player2!, card);
        expect(player1.canIActivateThisTurn).toBe(false);
        // Given to player 1 and back: still the same turn.
        game.cardHandler.give(player2!, player1, card);
        game.cardHandler.give(player1, player2!, card);
        expect(player1.canIActivateThisTurn).toBe(false);
        expect(player2!.canIActivateThisTurn).toBe(true);
    });

    it("\"Choose a player, then roll-\\n1-3: Swap a non-eternal item you control with a non-eternal item they control.\\n4-6: Roll again.\": rolled again, the results still read that player", async () => {
        const { game, player1, player2, card } = await gameWith("loot", ["Choose a player, then roll-\n1-3: Swap a non-eternal item you control with a non-eternal item they control.\n4-6: Roll again."]);
        await game.resolveEntireStack();
        const [mine, theirs] = game.decks.treasure.cards.filter(c => !c.eternal && c.effectOutcomes.every(t => !t.toLowerCase().includes("enters play"))).slice(0, 2) as ItemCard[];
        game.cardHandler.addInPlay(player1, mine!);
        game.cardHandler.addInPlay(player2!, theirs!);
        game.cardHandler.addCardToHand(player1, card as LootCard);
        game.entityHandler.addLootPlay(player1, 1);
        game.select = (async (_p: unknown, min: number, max: number, options: unknown[]) => ({ selected: options.slice(0, Math.max(min, Math.min(max, 1))), remaining: [] })) as never;
        const rolls = [0.99, 0.99, 0.01, 0.01]; // a 6 (roll again), then a 1: a roll draws twice
        game.random = () => rolls.shift() ?? 0.5;
        const errors = await errorsDuring(async () => {
            await game.actions.playCard(player1, player1.hand.cards.indexOf(card as LootCard), [player2] as never[]);
            await resolveAll(game);
        });
        expect(errors).toEqual([]);
        expect(player1.inPlay).toContain(theirs!);
        expect(player2!.inPlay).toContain(mine!);
    });

    it("\"Each time a player would roll a 1, put each monster not being attacked on the bottom of the monster deck. Swap a non-eternal item you control with a non-eternal item they control.\": after the period, \"they\" is the player who rolled", async () => {
        const { game, player1, player2, card } = await gameWith("treasure", ["Each time a player would roll a 1, put each monster not being attacked on the bottom of the monster deck. Swap a non-eternal item you control with a non-eternal item they control."]);
        await game.resolveEntireStack();
        const [mine, theirs] = game.decks.treasure.cards.filter(c => !c.eternal && c.effectOutcomes.every(t => !t.toLowerCase().includes("enters play"))).slice(0, 2) as ItemCard[];
        game.cardHandler.addInPlay(player1, card as ItemCard);
        game.cardHandler.addInPlay(player1, mine!);
        game.cardHandler.addInPlay(player2!, theirs!);
        game.select = (async (_p: unknown, min: number, max: number, options: unknown[]) => ({ selected: options.filter(o => o !== card).slice(0, Math.max(min, Math.min(max, 1))), remaining: [] })) as never;
        game.random = () => 0.01;
        const errors = await errorsDuring(async () => {
            game.rollDice(player2!, player2!.character);
            await resolveAll(game);
        });
        expect(errors).toEqual([]);
        expect(player1.inPlay).toContain(theirs!);
        expect(player2!.inPlay).toContain(mine!);
    });

    it("\"[Paid Effect] Pay 1¢:\nYou may choose a monster. … Otherwise, deal X damage divided …, where X is the number of loot cards discarded to play this and deal 2 damage to a monster.\": no loot discarded, X is 0 and the monster chosen takes 2", async () => {
        const { game, player1, card } = await gameWith("loot", ["[Paid Effect] Pay 1¢:\nYou may choose a monster. Prevent the next instance of damage it would take this turn. Otherwise, deal X damage divided as you choose to any number of monsters or players, where X is the number of loot cards discarded to play this and deal 2 damage to a monster."]);
        await game.resolveEntireStack();
        game.cardHandler.addCardToHand(player1, card as LootCard);
        game.entityHandler.addLootPlay(player1, 1);
        game.gainCoins(player1, 2, "debug");
        game.select = (async (_p: unknown, min: number, max: number, options: unknown[]) => ({ selected: options.slice(0, min), remaining: [] })) as never;
        const monster = game.encounters.monstersNotBeingAttacked[0]!;
        const hp = monster.currentHealthPoints;
        const errors = await errorsDuring(async () => {
            await game.actions.playCard(player1, player1.hand.cards.indexOf(card as LootCard), [] as never[]);
            await resolveAll(game);
        });
        expect(errors).toEqual([]);
        expect(monster.currentHealthPoints).toBe(hp - 2);
    });

    it("\"Put the top card of a deck into discard, then choose a player. Until the start of their next turn, their character is named cow …\": the deck chosen as it was played is the one read, and the player after it", async () => {
        const { game, player1, player2, card } = await gameWith("loot", ["Put the top card of a deck into discard, then choose a player. Until the start of their next turn, their character is named cow and loses all abilities, and each item they control is named trash and loses all abilities, except eternal."]);
        await game.resolveEntireStack();
        game.cardHandler.addCardToHand(player1, card as LootCard);
        game.entityHandler.addLootPlay(player1, 1);
        const asked: unknown[][] = [];
        game.select = (async (_p: unknown, min: number, max: number, options: unknown[]) => { asked.push(options); return { selected: options.slice(0, Math.max(min, Math.min(max, 1))), remaining: [] }; }) as never;
        const deck = game.decks.treasure;
        const size = deck.cards.length;
        const errors = await errorsDuring(async () => {
            await game.actions.playCard(player1, player1.hand.cards.indexOf(card as LootCard), [deck, player2] as never[]);
            await resolveAll(game);
        });
        expect(errors).toEqual([]);
        expect(deck.cards.length).toBe(size - 1);
        expect(asked.filter(options => options.includes(deck))).toEqual([]);
    });

    it("\"Each time you deal damage, the active player deals 1 damage divided as they choose …\" feeding itself: each time it triggers shows its own choices, not every earlier one (the state grew without end and the game slowed down)", async () => {
        const custom = { id: "found", type: "treasure", subtype: "ptreasure", effectOutcome: ["Each time you deal damage, the active player deals 1 damage divided as they choose to any number of monsters or players."], boxes: {}, i18n: { en: { name: "Found" } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("found1", custom)] });
        await game.resolveEntireStack();
        const card = game.obtainCard("custom-found1-found") as ItemCard;
        game.cardHandler.addInPlay(player1, card);
        game.select = (async (_p: unknown, min: number, _max: number, options: unknown[]) => ({ selected: options.slice(-Math.max(min, 1)), remaining: [] })) as never;
        game.selectMultiple = (async (requests: unknown[]) => requests.map(() => ({ selected: [false], remaining: [] }))) as never; // the loop goes on
        game.entityHandler.dealDamage(player1, game.encounters.monstersNotBeingAttacked[0]!, { card, box: 0 } as never, 1);
        const shown: number[] = [];
        for (let i = 0; i < 40 && !game.stack.isEmpty(); i++) {
            const top = game.stack.elements.at(-1)!;
            await game.actions.resolveStack();
            if (top.json.type === "effect") shown.push((top.json as { targets: unknown[] }).targets.length);
        }
        expect(shown.length).toBeGreaterThan(10);
        expect(Math.max(...shown)).toBeLessThanOrEqual(1);
    });

    it("an item's \"Each character is named isaac, and each item has \" ↷ : Choose a dice roll. Its controller rerolls it\" and eternal and loses all other abilities.\" never makes itself a D6, even once its abilities are subscribed again", async () => {
        const { game, player1, card } = await gameWith("treasure", ["Each character is named isaac, and each item has \" ↷ : Choose a dice roll. Its controller rerolls it\" and eternal and loses all other abilities."]);
        await game.resolveEntireStack();
        const item = card as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        expect(item.isCopyOfAnotherCard).toBe(false);
        // Becoming a copy of itself and back (a copy ending) subscribes its abilities again: the items in play are D6s.
        const { restore } = item.becomesCopyOf(item, (c) => game.cardHandler.attachEffectsToCard(c, true), undefined, true);
        item.resubscribe(() => player1);
        if (!restore()) item.resubscribe(() => player1);
        await Promise.resolve();
        expect(item.isCopyOfAnotherCard).toBe(false);
        expect(item.slug).toBe("custom-found1-found");
        expect(player1.inPlay.filter(c => c !== item && c.type !== "eternal").every(c => c.isCopyOfAnotherCard)).toBe(true);
    });

    it("\"Choose a non-active player. The next time the active player declares an attack this turn, the chosen player must make an attack roll after each attack roll … If you do, choose a player. Recharge each item they control.\": the chosen player is read as it resolves, not left to what follows", async () => {
        const { game, player1, player2, card } = await gameWith("loot", ["Choose a non-active player. The next time the active player declares an attack this turn, the chosen player must make an attack roll after each attack roll the active player makes for the attack. If that monster dies this attack, the chosen player also gains the rewards. If you do, choose a player. Recharge each item they control."]);
        await game.resolveEntireStack();
        game.cardHandler.addCardToHand(player1, card as LootCard);
        game.entityHandler.addLootPlay(player1, 1);
        game.select = (async (_p: unknown, min: number, max: number, options: unknown[]) => ({ selected: options.slice(0, Math.max(min, Math.min(max, 1))), remaining: [] })) as never;
        const errors = await errorsDuring(async () => {
            await game.actions.playCard(player1, player1.hand.cards.indexOf(card as LootCard), [player2] as never[]);
            await resolveAll(game);
            await game.actions.declareAttack(player1);
            await resolveAll(game);
        });
        expect(errors).toEqual([]);
    });

    it("abilities targeting abilities on the stack (\"each time a monster or player dies, cancel the triggered ability of a monster or non-eternal item\" many times over): a target is sent without its own targets, or the state grew with each one and checking it took minutes", async () => {
        const { game, player1, card } = await gameWith("treasure", ["Gain 1¢."]);
        await game.resolveEntireStack();
        let below: EffectOnStack | undefined;
        for (let i = 0; i < 12; i++) {
            const element = new EffectOnStack(() => true, new EffectData(card, () => player1, below ? [below] : []), "Cancel the triggered ability of a monster or non-eternal item.", "passive");
            game.stack.push(element);
            below = element;
        }
        const top = below!.json as { targets: { type: string, payload: { targets: unknown[] } }[] };
        expect(top.targets.map(t => t.type)).toEqual(["stackElement"]);
        expect(top.targets[0]!.payload.targets).toEqual([]);
        const start = performance.now();
        expect(() => JSON.stringify(game.detailedStateJSON(player1))).not.toThrow();
        expect(performance.now() - start).toBeLessThan(1000);
    });

    it("an item's \"Your max hand size is 2.\" stays once Curse of Tiny Hands (\"Your max hand size is 2.\") leaves: ending one ended both", async () => {
        const { game, player1, card } = await gameWith("treasure", ["Your max hand size is 2."]);
        await game.resolveEntireStack();
        game.cardHandler.addInPlay(player1, card as ItemCard);
        const curse = game.obtainCard("g2-curse_of_tiny_hands") as MonsterCard;
        await game.cardHandler.addCurse(player1, curse);
        expect(player1.maxHandSize).toBe(2);
        game.cardHandler.removeCurse(player1, curse);
        expect(player1.maxHandSize).toBe(2);
        game.cardHandler.discard(card as ItemCard);
        expect(player1.maxHandSize).toBe(game.gameParameters.maxHandSize.value);
    });

    it("\"When you die, choose one-\" of an item made a monster (Keke Is You) that dies: \"you\" on a monster is the active player, who chooses", async () => {
        const { game, player1, card } = await gameWith("treasure", ["Gain 1¢."]);
        await game.resolveEntireStack();
        const monster = game.encounters.monstersNotBeingAttacked[0]!;
        game.select = (async (_p: unknown, min: number, max: number, options: unknown[]) => ({ selected: options.slice(0, Math.max(min, Math.min(max, 1))), remaining: [] })) as never;
        const coins = player1.coins;
        const chooseOne = chooseOneEffect("choose one-\nGain 3¢.\nLoot 1.", game, true);
        const errors = await errorsDuring(async () => { await chooseOne.effectFunction(new EffectData(card, () => monster, [])); });
        expect(errors).toEqual([]);
        expect(game.currentPlayer).toBe(player1);
        expect(player1.coins).toBe(coins + 3);
    });

    it("\"This becomes an item with \"Each time a monster dies, ambush.\"\nGain it.\": the item in play stays in play (ambush is the loot card being played becoming a monster)", async () => {
        const { game, player1, card } = await gameWith("loot", ["This becomes an item with \"Each time a monster dies, ambush.\"\nGain it."]);
        await game.resolveEntireStack();
        game.cardHandler.addCardToHand(player1, card as LootCard);
        game.entityHandler.addLootPlay(player1, 1);
        game.select = (async (_p: unknown, min: number, max: number, options: unknown[]) => ({ selected: options.slice(0, Math.max(min, Math.min(max, 1))), remaining: [] })) as never;
        const errors = await errorsDuring(async () => {
            await game.actions.playCard(player1, player1.hand.cards.indexOf(card as LootCard), [] as never[]);
            await resolveAll(game);
        });
        expect(errors).toEqual([]);
        expect(player1.inPlay).toContain(card as ItemCard);
        const monster = game.encounters.monstersNotBeingAttacked[0]!;
        await errorsDuring(async () => {
            game.entityHandler.kill(player1, monster, { card: player1.character, visualEffectBox: undefined });
            await resolveAll(game);
        });
        expect(player1.inPlay).toContain(card as ItemCard);
        // Not in a slot as a monster standing for it either (killed, that monster put the item into the loot discard).
        expect(game.encounters.monsters.map(m => m.card.slug)).not.toContain(card.slug);
    });

    it("\"The first time you would gain ¢ on each of your turns, choose a player.\nThey gain +1 [ATK] … Gain double the number of ¢ you would've gained.\": the ¢ is the gain's, read after the player chosen", async () => {
        const { game, player1, player2, card } = await gameWith("treasure", ["The first time you would gain ¢ on each of your turns, choose a player.\nThey gain +1 [atk] and 2 to dice rolls till end of turn. If you do, swap this with a non-eternal item another player controls. Gain double the number of ¢ you would've gained."]);
        await game.resolveEntireStack();
        game.cardHandler.addInPlay(player1, card as ItemCard);
        const theirs = game.decks.treasure.cards.find(c => !c.eternal && c.effectOutcomes.every(t => !t.toLowerCase().includes("enters play"))) as ItemCard;
        game.cardHandler.addInPlay(player2!, theirs);
        game.select = (async (_p: unknown, min: number, max: number, options: unknown[]) => ({ selected: options.slice(0, Math.max(min, Math.min(max, 1))), remaining: [] })) as never;
        const coins = player1.coins;
        const errors = await errorsDuring(async () => {
            game.gainCoins(player1, 2, "debug");
            await resolveAll(game);
        });
        expect(errors).toEqual([]);
        expect(player1.inPlay).toContain(theirs);
        expect(player1.coins).toBe(coins + 4);
    });

    it("two items with \"Each character is named isaac, and each item has \" ↷ : … rerolls it\" and eternal and loses all other abilities.\": the one destroyed isn't made a D6 by the other as it leaves (a treasure was put into the eternal discard)", async () => {
        const isaac = "Each character is named isaac, and each item has \" ↷ : Choose a dice roll. Its controller rerolls it\" and eternal and loses all other abilities.";
        const card = (id: string) => ({ id, type: "treasure", subtype: "ptreasure", effectOutcome: [isaac], boxes: {}, i18n: { en: { name: id } }, count: 1, minimumPlayers: 1 }) as unknown as CustomCard;
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("isaac1", card("first")), customCardToEngineJson("isaac1", card("second"))] });
        await game.resolveEntireStack();
        const first = game.obtainCard("custom-isaac1-first") as ItemCard;
        const second = game.obtainCard("custom-isaac1-second") as ItemCard;
        game.cardHandler.addInPlay(player1, first);
        game.cardHandler.addInPlay(player1, second);
        expect(second.isCopyOfAnotherCard).toBe(true); // a D6: the first's
        expect(() => game.cardHandler.destroyCardsOrSouls([first])).not.toThrow();
        expect(first.isCopyOfAnotherCard).toBe(false);
        expect(game.decks.treasure.discard).toContain(first);
        expect(() => game.decks.eternal.discard).not.toThrow();
        expect(second.isCopyOfAnotherCard).toBe(false); // its own ability again
    });

    it("four items with \"Each character is named isaac, and each item has \" ↷ : … rerolls it\" and eternal and loses all other abilities.\": one destroyed, the others make each other D6s one at a time (they overflowed the call stack)", async () => {
        const isaac = "Each character is named isaac, and each item has \" ↷ : Choose a dice roll. Its controller rerolls it\" and eternal and loses all other abilities.";
        const ids = ["a", "b", "c", "d"];
        const card = (id: string) => ({ id, type: "treasure", subtype: "ptreasure", effectOutcome: [isaac], boxes: {}, i18n: { en: { name: id } }, count: 1, minimumPlayers: 1 }) as unknown as CustomCard;
        const { game, player1, player2 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: ids.map(id => customCardToEngineJson("isaac4", card(id))) });
        await game.resolveEntireStack();
        const items = ids.map(id => game.obtainCard(`custom-isaac4-${id}`) as ItemCard);
        items.forEach((item, i) => game.cardHandler.addInPlay(i % 2 === 0 ? player1 : player2!, item));
        expect(items.filter(i => !i.isCopyOfAnotherCard)).toHaveLength(1); // the first: it made the others D6s
        expect(() => game.cardHandler.destroyCardsOrSouls([items[0]!])).not.toThrow();
        const left = items.slice(1);
        expect(left.filter(i => !i.isCopyOfAnotherCard)).toHaveLength(1); // one of the others is itself again, and makes the rest D6s
        await game.endTurn();
        await game.resolveEntireStack();
        expect(left.filter(i => !i.isCopyOfAnotherCard)).toHaveLength(1);
    });

    it("a player killed during setup (an eternal's \"When this enters play, … deal 2 damage to the player to your left.\") is alive as the first turn starts", async () => {
        const { game } = await gameWithEternal(["When this enters play, this levels up, then deal 2 damage to the player to your left."]);
        await game.resolveEntireStack();
        for (const p of game.players) {
            expect(p.isDead).toBe(false);
            expect(p.currentHealthPoints).toBe(p.healthPoints);
        }
    });

    it("r-golden_trinket using an item's \"[Tap Effect] Give another non-eternal item you control to another player:\" by giving itself: no copy granted since then is activated (its cost was refused, the resolution stopped)", async () => {
        const donor = { id: "donor", type: "treasure", subtype: "ptreasure", effectOutcome: ["[Tap Effect] Give another non-eternal item you control to another player:\nLoot 1."], boxes: {}, i18n: { en: { name: "donor" } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
        const { game, player1, player2 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-samson", "b2-isaac"], customCards: [customCardToEngineJson("gt1", donor)] });
        await game.resolveEntireStack();
        const item = game.obtainCard("custom-gt1-donor") as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        await game.resolveEntireStack();
        const trinket = game.obtainCard("r-golden_trinket") as ItemCard;
        // The gold counter on the donor, then the trinket as the item given, to Player 2.
        game.select = (async (_p: unknown, _min: number, _max: number, options: unknown[]) =>
            ({ selected: [options.includes(trinket) ? trinket : options.includes(item) ? item : options.find(o => o === player2) ?? options[0]], remaining: [] })) as never;
        game.cardHandler.addInPlay(player1, trinket);
        await game.resolveEntireStack();
        expect(item.counters.value("golden")).toBe(1);
        const hand = player1.hand.cards.length;
        const errors = await errorsDuring(async () => {
            game.addToStack(await trinket.tryActivateEffect([item], "tap"));
            await game.resolveEntireStack();
        });
        expect(errors).toEqual([]);
        expect(player2!.inPlay).toContain(trinket);
        expect(player1.hand.cards.length).toBe(hand + 1);
    });

    it("a monster's \"When an attack is declared on this, … it gains -2 [dc] till end of turn.\": the monster gains it, not the attacking player who is the issuer (it threw)", async () => {
        const mobCard = { id: "mob", type: "monster", subtype: "bmonster", effectOutcome: ["When an attack is declared on this, it gains -2 [dc] till end of turn."], stats: { healthPoints: 2, attackPoints: 1, evasionPoints: 5 }, rewards: { coin: 1 }, boxes: {}, i18n: { en: { name: "Mob" } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
        const { game } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("dc1", mobCard)] });
        await game.resolveEntireStack();
        game.encounters.forceSetMonsterAtSlot(0, game.obtainCard("custom-dc1-mob") as MonsterCard);
        const mob = game.encounters.monsterIn(0)!;
        expect(mob.evasion).toBe(5);
        const active = game.currentPlayer;
        const errors = await errorsDuring(async () => {
            game.actions.declareAttack(active);
            await game.actions.declareAttackOnEntity(active, mob);
            await resolveAll(game);
        });
        expect(errors).toEqual([]);
        expect(mob.evasion).toBe(3);
    });

    it("a character's \"This gains all of that item's abilities till the start of your next turn.\" (an eternal item) leaves its [hp] and [atk] as they are: they were given again", async () => {
        const card = (id: string, extra: Record<string, unknown>) => ({ id, boxes: {}, i18n: { en: { name: id } }, count: 1, minimumPlayers: 1, ...extra }) as unknown as CustomCard;
        const hero = card("hero", { type: "character", effectOutcome: ["[Tap Effect] Choose an eternal item another player controls. This gains all of that item's abilities till the start of your next turn."], stats: { healthPoints: 4, attackPoints: 2 }, eternalCard: "relic" });
        const relic = card("relic", { type: "eternal", effectOutcome: ["[Tap Effect] Loot 1."] });
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["custom-gains1-hero", "b2-blue_baby"], customCards: [customCardToEngineJson("gains1", hero), customCardToEngineJson("gains1", relic)] });
        await game.resolveEntireStack();
        const stats = () => [player1.healthPoints, player1.attackPoints];
        const before = stats();
        game.select = (async (_p: unknown, _min: number, _max: number, options: unknown[]) =>
            ({ selected: [options.find(o => (o as Card | undefined)?.slug === "b2-forever_alone") ?? options[0]], remaining: [] })) as never;
        game.addToStack(await player1.character.tryActivateEffect([], "tap"));
        await game.resolveEntireStack();
        expect(player1.character.slug).toBe("b2-forever_alone"); // it has Forever Alone's abilities
        expect(stats()).toEqual(before);
        player1.character.loseAllAbilities()();
        expect(stats()).toEqual(before);
        for (let i = 0; i < 4 && (game.currentPlayer !== player1 || i === 0); i++) { await game.endTurn(); await game.resolveEntireStack(); }
        expect(game.currentPlayer).toBe(player1);
        expect(player1.character.slug).toBe("custom-gains1-hero");
        expect(stats()).toEqual(before);
    });

    it("a trigger's \"discard any number of loot cards\" leaves its ability's targets as they were: each time added the number discarded (a game's state grew till each step took seconds)", async () => {
        const item = { id: "rag", type: "treasure", subtype: "ptreasure", effectOutcome: ["Each time you deal damage, discard any number of loot cards."], boxes: {}, i18n: { en: { name: "rag" } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("rag1", item)], monsters: ["b2-fatty", "b2-fly"] });
        await game.resolveEntireStack();
        const rag = game.obtainCard("custom-rag1-rag") as ItemCard;
        game.cardHandler.addInPlay(player1, rag);
        await game.resolveEntireStack();
        game.select = (async () => ({ selected: [], remaining: [] })) as never;
        const triggers: EffectOnStack[] = [];
        const addToStack = game.addToStack.bind(game);
        game.addToStack = ((element: Parameters<Game["addToStack"]>[0]) => {
            if (element instanceof EffectOnStack && element.data.it === rag) triggers.push(element);
            return addToStack(element);
        }) as Game["addToStack"];
        const lengths: number[] = [];
        for (let i = 0; i < 3; i++) {
            game.entityHandler.dealDamage(player1, game.monsters[0]!, { card: player1.character, visualEffectBox: undefined } as never, 1);
            await game.resolveEntireStack();
            lengths.push(triggers.at(-1)!.data.targets.length);
            game.monsters[0]!.heal();
        }
        expect(triggers.length).toBe(3);
        expect(lengths).toEqual([0, 0, 0]);
    });

    it("\"Each time a player rolls a 3, put a monster not being attacked or a shop item into discard. If you do, reroll an item they control.\": \"they\" is the player who rolled, read past the first effect's own target (it threw)", async () => {
        const { game, player1, player2, card } = await gameWith("treasure", ["Each time a player rolls a 3, put a monster not being attacked or a shop item into discard. If you do, reroll an item they control."]);
        await game.resolveEntireStack();
        const theirs = game.decks.treasure.cards.find(c => !c.eternal && c.effectOutcomes.every(t => !t.toLowerCase().includes("enters play"))) as ItemCard;
        game.cardHandler.addInPlay(player1, card as ItemCard);
        game.cardHandler.addInPlay(player2!, theirs);
        game.select = (async (_p: unknown, min: number, max: number, options: unknown[]) => ({ selected: options.includes(theirs) ? [theirs] : options.filter(o => o !== card).slice(0, Math.max(min, Math.min(max, 1))), remaining: [] })) as never;
        game.random = () => 0.4; // a 3
        const errors = await errorsDuring(async () => {
            game.rollDice(player2!, player2!.character);
            await resolveAll(game);
        });
        expect(errors).toEqual([]);
        expect(player2!.inPlay).not.toContain(theirs); // rerolled
    });
    it("\"Deal 1 damage to up to 2 monsters or players\": choosing 1 or none activates it (it asked again forever), and what follows reads its own targets", async () => {
        const activate = (game: Game, player: Game["players"][number], item: ItemCard, targetChoices: SelectionItem[]) =>
            helper.executeActivateRequest(game, { type: "inPlay", index: player.inPlay.indexOf(item), effectIndex: "tap", targetChoices } as never, player);
        const item = (s: Awaited<ReturnType<typeof gameWith>>) => { s.game.cardHandler.addInPlay(s.player1, s.card as ItemCard); return s.card as ItemCard; };
        const asItem = (target: unknown) => TargetBuilder.convertToSelectionItems([target])[0]!;

        // Alone (Hemoptysis): one target, then done.
        const alone = await gameWith("treasure", ["[Tap Effect] Deal 1 damage to up to 2 monsters or players."]);
        const aloneItem = item(alone);
        const p2 = alone.player2!;
        const health = p2.currentHealthPoints;
        expect((await activate(alone.game, alone.player1, aloneItem, [asItem(p2), END_OF_CHOICE])).complete).toBe(true);
        await resolveAll(alone.game);
        expect(p2.currentHealthPoints).toBe(health - 1);

        // Followed by "then kill a monster": 1 target, or none, then the monster.
        for (const chosen of [1, 0]) {
            const s = await gameWith("treasure", ["[Tap Effect] Deal 1 damage to up to 2 monsters or players, then kill a monster."]);
            const it = item(s);
            const other = s.player2!;
            const monster = s.game.monsters[0]!;
            const before = other.currentHealthPoints;
            const first: SelectionItem[] = chosen === 1 ? [asItem(other), END_OF_CHOICE] : [END_OF_CHOICE];
            const next = await activate(s.game, s.player1, it, first);
            expect(next.complete).toBe(false);
            expect(next.max).toBe(1); // the kill's monster, not the damage's targets again
            expect((await activate(s.game, s.player1, it, [...first, asItem(monster)])).complete).toBe(true);
            await resolveAll(s.game);
            expect(other.currentHealthPoints).toBe(before - chosen);
            expect(monster.isDead || !s.game.monsters.includes(monster)).toBe(true);
        }
    });
    it("\"Each time a player rolls a 3, choose one- … Deal 1 damage to up to 2 monsters or players, then kill a monster.\": chosen as it resolves, 1 of up to 2 leaves the monster to the kill (it took it, the kill had none)", async () => {
        const { game, player1, player2, card } = await gameWith("treasure", ["Each time a player rolls a 3, choose one-\nGain 1¢.\nDeal 1 damage to up to 2 monsters or players, then kill a monster."]);
        await game.resolveEntireStack();
        game.cardHandler.addInPlay(player1, card as ItemCard);
        const monster = game.monsters[0]!;
        const health = player2!.currentHealthPoints;
        let fired = 0; // the trigger fires again (a 3 each roll): player 2 is chosen the first time only
        game.select = (async (_p: unknown, _min: number, max: number, options: unknown[]) => {
            const option = options.find(o => typeof (o as { description?: unknown }).description === "string" && (o as { description: string }).description.startsWith("deal"));
            if (option) return { selected: [option], remaining: [] }; // the option
            return { selected: max === 2 ? (fired++ === 0 ? [player2] : []) : [options.includes(monster) ? monster : options[0]], remaining: [] };
        }) as never;
        const damaged: unknown[] = [];
        const dealDamage = game.entityHandler.dealDamage.bind(game.entityHandler);
        game.entityHandler.dealDamage = ((...args: Parameters<typeof dealDamage>) => { damaged.push(args[1]); return dealDamage(...args); }) as never;
        game.random = () => 0.4; // a 3
        const errors = await errorsDuring(async () => {
            game.rollDice(player2!, player2!.character);
            await resolveAll(game);
        });
        expect(errors).toEqual([]);
        expect(damaged).not.toContain(monster); // killed, not damaged
        expect(player2!.currentHealthPoints).toBe(health - 1);
        expect(monster.isDead || !game.monsters.includes(monster)).toBe(true);
    });
});
