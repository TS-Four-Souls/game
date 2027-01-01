import { describe, expect, it } from "bun:test";
import type { ItemCard, LootCard, MonsterCard, RoomCard } from "@/models/cards";
import { customCardToEngineJson } from "@/models/customSets";
import type { Game } from "@/models/game";
import type { CustomCard } from "@/shared/customCards";
import * as active from "@/models/effects/activeEffect";
import { effectParser } from "@/models/effects/parsing/effectParser";
import { EffectData } from "@/models/types/cardTypes";
import { EffectInterface } from "@/models/effects/effects";
import { tagListenerCards, turnChangeChecks } from "./regressions/fuzzChecks";
import { duplicates } from "./regressions/zones";
import { setupTestGame } from "./testHelpers";

// Bugs found by the 11-hour fuzz of 2027-01-01 (304 440 games of generated custom sets), each reduced to its cards.

const SETUP_SEED = "fuzz-night-2027-01-01";

function custom(id: string, type: string, subtype: string | undefined, effectOutcome: string[], extra: object = {}): CustomCard {
    return { id, type, ...(subtype ? { subtype } : {}), effectOutcome, boxes: {}, i18n: { en: { name: id } }, count: 1, minimumPlayers: 1, ...extra } as unknown as CustomCard;
}

async function drain(game: Game): Promise<void> {
    for (let i = 0; i < 60 && !game.stack.isEmpty(); i++)
        await game.actions.resolveStack();
}

/** What the engine logs as an error while f runs (a resolution stopped by a throw). */
async function quiet(f: () => Promise<void>): Promise<string[]> {
    const errors: string[] = [];
    const log = console.error;
    console.error = (...a: unknown[]) => { errors.push(a.map(x => x instanceof Error ? x.message : String(x)).join(" ")); };
    try { await f(); } finally { console.error = log; }
    return errors;
}

describe("fuzz night 2027-01-01", () => {
    it("an event that becomes a soul, then reveals monsters and discards the rest, is only a soul", async () => {
        const ev = custom("ev", "monster", "gevent", [
            "This becomes a soul. Gain it. If you do, look at the top 2 cards of the treasure deck. You may put them back in any order.",
            "Reveal cards from the top of the monster deck till you reveal 1 boss cards. Put them in one or more monster slots not being attacked and the rest into discard. The active player must make an additional attack on one of them this turn.",
        ]);
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("ev1", ev)] });
        await game.resolveEntireStack();
        const card = game.obtainCard("custom-ev1-ev") as MonsterCard;
        game.decks.monster.addTopPosition(card);
        game.actions.declareAttack(player1);
        await game.actions.declareAttackOnEntity(player1, "topDeck", 0);
        await drain(game);
        expect(player1.souls).toContain(card);
        expect(game.decks.monster.discard).not.toContain(card);
        expect(duplicates(game)).toEqual([]);
    });

    it("a monster's \"If this would be destroyed, if it has no counters on it, put a counter on it instead.\" works", async () => {
        const mob = custom("mob", "monster", "bmonster", [
            "At the end of each turn, roll-\n1-2: Destroy this.\n3-6: Put the top card of the monster deck in a monster slot not being attacked.",
            "If this would be destroyed, if it has no counters on it, put a counter on it instead.",
        ], { stats: { healthPoints: 4, attackPoints: 1, evasionPoints: 3 }, rewards: { coin: 1 } });
        const { game } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("mob1", mob)] });
        await game.resolveEntireStack();
        const card = game.obtainCard("custom-mob1-mob") as MonsterCard;
        game.encounters.forceSetMonsterAtSlot(0, card);
        game.random = () => 0; // rolls a 1
        const errors = await quiet(async () => {
            await game.endTurn();
            await game.resolveEntireStack();
        });
        expect(errors).toEqual([]);
        expect(game.encounters.visible).toContain(card);
        expect(card.counters.value("normal")).toBe(1);
    });

    it("\"Play 1 additional loot card this turn.\" said by a monster (a loot card that ambushed first) does nothing", async () => {
        const { game } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"] });
        await game.resolveEntireStack();
        const mob = game.monsters[0]!;
        const parsed = effectParser("play 1 additional loot card this turn", game);
        expect(await parsed.effectFunction(new EffectData(mob.card, () => mob, []))).toBe(true);
    });

    it("a copy ended again by one of the cleaners its end runs (an item made a D6 by an Isaac-like ability) ends once", async () => {
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"] });
        await game.resolveEntireStack();
        const item = player1.inPlay.find(c => c.type !== "eternal" && c !== player1.character) ?? player1.inPlay[0]!;
        const other = game.obtainCard("b2-the_d6")!;
        const { restore } = item.becomesCopyOf(other, (c) => game.cardHandler.attachEffectsToCard(c, true));
        let ran = 0;
        item.cleaners.push(() => { ran++; });
        item.cleaners.push(() => { restore(); }); // runs first, and ends the copy itself
        expect(() => restore()).not.toThrow();
        expect(ran).toBe(1);
        expect(item.isCopyOfAnotherCard).toBe(false);
    });

    for (const choice of [0, 1, 2, 3])
    it(`a loot card with "Destroy an item you control:" as its cost resolves after Magic Marker changed its number ${choice}`, async () => {
        const loot = custom("pay", "loot", undefined, ["[Paid Effect] Destroy an item you control:\nRoll-\n1: The active player chooses a player. That player destroys a soul they control.\n2-6: Gain 1 treasures."]);
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("pay1", loot)] });
        await game.resolveEntireStack();
        const card = game.obtainCard("custom-pay1-pay") as LootCard;
        game.cardHandler.addCardToHand(player1, card);
        game.cardHandler.addCardToHand(player1, game.obtainCard("r-magic_marker") as LootCard);
        game.entityHandler.addLootPlay(player1, 2);
        const item = game.obtainCard("b2-spoon_bender") as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        await game.resolveEntireStack();
        let asked = 0;
        game.select = (async (_p: unknown, min: number, _max: number, options: unknown[]) => {
            const pick = asked++ === 0 ? [options[Math.min(choice, options.length - 1)]] : options.slice(0, Math.max(min, 1));
            return { selected: pick, remaining: [] };
        }) as never;
        const errors = await quiet(async () => {
            await game.actions.playCard(player1, player1.hand.cards.indexOf(card), [item]);
            const marker = player1.hand.cards.findIndex(c => c.slug === "r-magic_marker");
            await game.actions.playCard(player1, marker, [game.stack.peek()!]);
            await drain(game);
        });
        expect(errors).toEqual([]);
        expect(player1.inPlay).not.toContain(item);
        // The first two make two results of the roll overlap, which doesn't parse: no change, the text is as it was
        // (fuzz set 396545: the text kept, re-reading the card later threw).
        if (choice < 2) expect(card.effectOutcomes).toEqual((loot as unknown as { effectOutcome: string[] }).effectOutcome);
    });

    // "When this dies, after gaining rewards, repeat 3 times: This gains +3 [atk]. Put a monster not being attacked or a
    // shop item into discard, then put this in the monster deck 1 cards from the top.": the repeats after the first one
    // gave +3 [atk] to the monster put in the deck, whose card kept the cleaner.
    it("\"This gains +3 [atk]\" by a monster whose card went into the monster deck gives nothing and leaves nothing on the card", async () => {
        const { game } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"] });
        await game.resolveEntireStack();
        const monster = game.monsters[0]!;
        const card = monster.card as MonsterCard;
        game.encounters.removeCard(card);
        card.cleanup();
        game.decks.monster.addTopPosition(card);
        card.entity = undefined; // no longer that monster's card
        const live = () => card.cleaners.filter(f => f.toString().replace(/\s/g, "") !== "()=>{}");
        expect(await effectParser("this gains 3 [atk]", game).effectFunction(new EffectData(card, () => monster, []))).toBe(false);
        expect(live()).toEqual([]);
    });

    // The fuzz's own check: a listener a "while …" ability adds as the state is checked (another card's set-up dispatched
    // it) was taken for the listener of the card being set up, reported as left listening once that card was discarded.
    it("the fuzz doesn't take a listener added as the state is checked for the card being set up", async () => {
        const tags = tagListenerCards();
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"] });
        await game.resolveEntireStack();
        const heard = () => {};
        let added = false;
        const checker = () => { if (!added) { added = true; game.emitter.on("on:turn:start", heard); } };
        game.stateCheckers.add(checker);
        try {
            // A card whose set-up dispatches the state (as "… must attack an additional time this turn" does).
            const card = player1.character;
            const setUp = { it: card, passiveEffects: { subscribeAll: () => game.dispatch() } };
            EffectInterface.prototype.subscribeAll.call(setUp as never, () => player1);
        } finally { game.stateCheckers.delete(checker); }
        expect(added).toBe(true);
        expect(tags.get(heard)).toBeUndefined();
    });

    it("a room's \"While you have 2 loot cards in your hand, you have +4 [atk].\" is the active player's: it moves as the turn changes", async () => {
        const den = custom("den", "room", undefined, ["While you have 2 loot cards in your hand, you have +4 [atk]."]);
        const { game, player1, player2: p2 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("den1", den)], rooms: true });
        const player2 = p2!;
        await game.resolveEntireStack();
        const handOf = async (p: typeof player1, n: number) => {
            while (p.hand.cards.length > n) game.cardHandler.discard(p.hand.cards[0]!);
            while (p.hand.cards.length < n) game.loot(p, 1);
            await game.resolveEntireStack();
        };
        await handOf(player1, 2);
        await handOf(player2, 0);
        const base = [player1.attackPoints, player2.attackPoints];
        game.rooms!.forceRoomAtSlot(0, game.obtainCard("custom-den1-den") as RoomCard);
        await game.resolveEntireStack();
        expect([player1.attackPoints, player2.attackPoints]).toEqual([base[0]! + 4, base[1]!]);
        await game.endTurn();
        await game.resolveEntireStack();
        await handOf(player1, 2);
        await handOf(player2, 0);
        // Player 2's turn: player 1 isn't "you" any more.
        expect(game.currentPlayer).toBe(player2);
        expect([player1.attackPoints, player2.attackPoints]).toEqual(base);
        await handOf(player2, 2);
        expect(player2.attackPoints).toBe(base[1]! + 4);
    });

    it("an eternal event's \"Roll- … 5-6: Put this into discard and lose 4¢.\" leaves the event in the discard, not nowhere", async () => {
        const ev = custom("ev", "monster", "bevent", ["Roll-\n1-4: This becomes an item with \"[Tap Effect] Destroy an item or soul.\" and loses all other abilities. Gain it.\n5-6: Put this into discard and lose 4¢."], { eternal: true });
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("ev2", ev)] });
        await game.resolveEntireStack();
        const card = game.obtainCard("custom-ev2-ev") as MonsterCard;
        game.decks.monster.addTopPosition(card);
        game.random = () => 0.9; // rolls a 6
        game.actions.declareAttack(player1);
        await game.actions.declareAttackOnEntity(player1, "topDeck", 0);
        await drain(game);
        expect(game.decks.monster.discard).toContain(card);
        expect(duplicates(game)).toEqual([]);
    });

    // The fuzz's own check: "Choose one- Rewards are doubled till end of turn. / This copies a ↷ ability of a non-eternal
    // item." copied "+1 to your next roll", shown with the copier's text: taken for a "till end of turn" effect left over.
    it("the fuzz doesn't take a copied ability's effect for a \"till end of turn\" one of the copier's text", async () => {
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"] });
        await game.resolveEntireStack();
        const item = game.obtainCard("b2-spoon_bender") as ItemCard;
        item.effectOutcomes = ["[Tap Effect] Choose one-\nRewards are doubled till end of turn.\nThis copies a ↷ ability of a non-eternal item."];
        game.cardHandler.addInPlay(player1, item);
        player1.addTemporaryEffect({ card: { globalId: item.globalId, slug: item.slug }, issuer: player1.id } as never);
        expect(turnChangeChecks(game, { temporary: true })).toEqual([]);
    });

    // "Roll 3 times- … 3-6: This becomes an item with "Damage you would take is reduced to 3." Gain it.": the item of the
    // first 6 made an eternal D6 by "each item has ↷ … and eternal" before the next 5 said it again.
    it("\"This becomes an item with …\" said again by a loot card already an item, now another card's copy, does nothing", async () => {
        const text = "This becomes an item with \"Damage you would take is reduced to 3.\"\nGain it.";
        const loot = custom("twice", "loot", undefined, [text]);
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("tw1", loot)] });
        await game.resolveEntireStack();
        const card = game.obtainCard("custom-tw1-twice") as LootCard;
        game.cardHandler.addCardToHand(player1, card);
        await game.actions.playCard(player1, player1.hand.cards.indexOf(card), []);
        await drain(game);
        expect(player1.inPlay).toContain(card);
        card.becomesCopyOf(game.obtainCard("b2-the_d6")!, (c) => game.cardHandler.attachEffectsToCard(c, true), undefined, true);
        const errors = await quiet(async () => {
            expect(await effectParser(text, game).effectFunction(new EffectData(card, () => player1, []))).toBe(false);
        });
        expect(errors).toEqual([]);
        expect(player1.inPlay).toContain(card);
    });

    // "[Tap Effect] Destroy 2 items you control: Choose another player. Roll- 1-3: Look at their hand and steal a loot card
    // from them. …" copied by "? Card": a copy pays no cost, and the items chosen for it came first among the targets.
    it("\"Look at their hand and steal a loot card from them\" skips a copied ability's cost targets", async () => {
        const { game, player1, player2: p2 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"] });
        const player2 = p2!;
        await game.resolveEntireStack();
        const items = [game.obtainCard("b2-spoon_bender") as ItemCard, game.decks.treasure.cards[0] as ItemCard];
        while (player2.hand.cards.length < 1) game.loot(player2, 1);
        await game.resolveEntireStack();
        const hand = player1.hand.cards.length;
        game.select = (async (_p: unknown, _min: number, max: number, options: unknown[]) => ({ selected: options.slice(0, max), remaining: [] })) as never;
        const errors = await quiet(async () => {
            expect(await active.lookAtHandAndStealLootEffect(game)(new EffectData(player1.character, () => player1, [...items, player2]))).toBe(true);
        });
        expect(errors).toEqual([]);
        expect(player1.hand.cards.length).toBe(hand + 1);
    });
});
