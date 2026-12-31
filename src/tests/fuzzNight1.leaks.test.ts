import { describe, expect, it } from "bun:test";
import type { Card, ItemCard, MonsterCard, RoomCard } from "@/models/cards";
import { customCardToEngineJson } from "@/models/customSets";
import { putAcounterAndInSlot } from "@/models/effects/monsterEffects";
import { effectParser } from "@/models/effects/parsing/effectParser";
import { EffectData } from "@/models/types/cardTypes";
import type { CustomCard } from "@/shared/customCards";
import { listenerCallbacks } from "./regressions/fuzzChecks";
import { setupTestGame } from "./testHelpers";

/** Fuzz night 2026-12-31, "leaks" group: what a card keeps once it left play, and items' round trips. */

const SEED = "fuzz-night1-leaks";
const live = (card: Card) => card.cleaners.filter(f => f.toString().replace(/\s/g, "") !== "()=>{}");
const listenerCount = (game: Parameters<typeof listenerCallbacks>[0]) => [...listenerCallbacks(game).values()].reduce((n, l) => n + l.length, 0);
const custom = (id: string, extra: Record<string, unknown>) =>
    ({ id, boxes: {}, i18n: { en: { name: id } }, count: 1, minimumPlayers: 1, ...extra }) as unknown as CustomCard;
const GOALS = (needed: number, objective: number) => `Note each goal as players complete them. This room can't be put into discard till ${needed} goals are completed.\n3. Play 2 loot cards.\n2. Kill 3 monsters.\n1. Give at least 1¢ to another player at one time.\n2. Purchase 3 items.\n1. Roll a 2 three times. When ${objective} goals are completed, each player gains 1 treasure.`;

describe("fuzz night 1: leaks", () => {
    // Entries 4, 5, 9, 25, 29, 36: "[Paid Effect] Destroy this: Note each goal … This room can't be put into discard till
    // N goals are completed …". The cost put the room into discard; the goals were then noted on the room in discard:
    // its listeners and cleaner stayed there for the rest of the game (and it could no longer be discarded).
    it("a room's goals noted as its own ability resolves after it left play: nothing is set up on the room in discard", async () => {
        const room = custom("goals", { type: "room", effectOutcome: [`[Paid Effect] Destroy this:\n${GOALS(4, 4)}`] });
        const { game, player1 } = await setupTestGame({ randomSeed: SEED, characters: ["b2-isaac", "b2-lilith"], rooms: true, customCards: [customCardToEngineJson("goals1", room)] });
        await game.resolveEntireStack();
        const card = game.obtainCard("custom-goals1-goals") as RoomCard;
        game.rooms!.forceRoomAtSlot(0, card);
        await game.resolveEntireStack();
        game.cardHandler.destroyCardsOrSouls([card]); // its cost
        await game.resolveEntireStack();
        expect(game.rooms!.activeRooms).not.toContain(card);
        const listeners = listenerCount(game);

        await effectParser(GOALS(4, 4).toLowerCase(), game).effectFunction(new EffectData(card, () => player1, []));
        expect(live(card)).toEqual([]);
        expect(listenerCount(game)).toBe(listeners);
        expect(card.canBeDiscarded).toBe(true);
    });

    // Seed 198374: "[Paid Effect] Destroy this:" on a room kept in play till its goals are met ("This room can't be put
    // into discard till …"). The cost counted as paid with the room still there: the ability was activated 13 times.
    it("\"Destroy this\" can't be paid with a room that can't be put into discard", async () => {
        const room = custom("kept", { type: "room", effectOutcome: ["[Paid Effect] Destroy this:\nGain 3¢."] });
        const { game, player1 } = await setupTestGame({ randomSeed: SEED, characters: ["b2-isaac", "b2-lilith"], rooms: true, customCards: [customCardToEngineJson("kept1", room)] });
        await game.resolveEntireStack();
        const card = game.obtainCard("custom-kept1-kept") as RoomCard;
        game.rooms!.forceRoomAtSlot(0, card);
        await game.resolveEntireStack();
        card.canBeDiscarded = false; // its goals not met yet
        const cost = new EffectData(card, () => player1, []);
        cost.isPayment = true;
        expect(await effectParser("destroy this", game).effectFunction(cost)).toBe(false);
        expect(game.rooms!.activeRooms).toContain(card);
        // Once it can be put into discard, the cost is paid.
        card.canBeDiscarded = true;
        const paid = new EffectData(card, () => player1, []);
        paid.isPayment = true;
        expect(await effectParser("destroy this", game).effectFunction(paid)).toBe(true);
        expect(game.rooms!.activeRooms).not.toContain(card);
    });

    // The same ability with its goals already met as it begins (0 needed): it discarded the room before its listeners and
    // cleaner were set up, which then stayed on the room in discard.
    it("a room whose goals are met as soon as it is in play goes to discard with nothing left on it", async () => {
        const room = custom("goals", { type: "room", effectOutcome: [GOALS(0, 0)] });
        const { game } = await setupTestGame({ randomSeed: SEED, characters: ["b2-isaac", "b2-lilith"], rooms: true, customCards: [customCardToEngineJson("goals2", room)] });
        await game.resolveEntireStack();
        const card = game.obtainCard("custom-goals2-goals") as RoomCard;
        const listeners = listenerCount(game);
        game.rooms!.forceRoomAtSlot(0, card);
        await game.resolveEntireStack();
        expect(game.rooms!.activeRooms).not.toContain(card);
        expect(live(card)).toEqual([]);
        expect(listenerCount(game)).toBe(listeners);
    });

    // Entry 7 (The Butcher): "Each time this kills a player, put a counter on it. This gains +1 [ATK]." resolved after it
    // was put into discard (e.g. a character's "put a monster into discard"): the +1 [atk] and its cleaner went on the card
    // in discard, never taken off.
    it("\"This gains +1 [atk]\" resolving after its monster left its slot gives nothing and leaves nothing on the card", async () => {
        const mob = custom("mob", { type: "monster", subtype: "cmonster", stats: { healthPoints: 3, attackPoints: 1, evasionPoints: 3 }, rewards: { coin: 1 }, effectOutcome: [] });
        const { game, player1 } = await setupTestGame({ randomSeed: SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("mob1", mob)] });
        await game.resolveEntireStack();
        const card = game.obtainCard("custom-mob1-mob") as MonsterCard;
        game.encounters.forceSetMonsterAtSlot(0, card);
        const monster = game.monsters.find(m => m.card === card)!;
        const gain = effectParser("this gains 1 [atk]", game).effectFunction;
        // In its slot it gains it, till it leaves play.
        expect(await gain(new EffectData(card, () => monster, []))).toBe(true);
        expect(monster.attackPoints).toBe(2);
        expect(game.encounters.flushMonster(monster, "discard")).toBe(true);
        expect(live(card)).toEqual([]);

        expect(await gain(new EffectData(card, () => monster, []))).toBe(false);
        expect(live(card)).toEqual([]);
        expect(player1.attackPoints).toBeGreaterThan(0);
    });

    // Entry 16 (Ballos!): back in another slot by its death trigger while its dead copy's death finishes, the new one was
    // put into discard first (a flush: its dead copy, dying, stays). Cleaning the card ran the dead copy's cleaners and put
    // the new one's back on it, in discard, for good ("+2 [atk] while it has a counter on it" listening to counters).
    it("Ballos back in another slot, put into discard before its dead copy's death finishes, keeps nothing in discard", async () => {
        const { game, player1 } = await setupTestGame({ randomSeed: SEED, characters: ["b2-samson", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"] });
        await game.resolveEntireStack();
        const ballos = game.obtainCard("rwz-ballos") as MonsterCard;
        game.encounters.forceSetMonsterAtSlot(0, ballos);
        const dying = game.monsters[0]!;
        const fatty = game.monsters[1]!.card;
        dying.die();
        game.select = (async (_p: unknown, _min: number, _max: number, opts: unknown[]) => ({ selected: [opts.includes(fatty) ? fatty : ballos], remaining: [] })) as never;
        const callbacks = () => [...listenerCallbacks(game).values()].flat();
        const before = new Set(callbacks());
        expect(await putAcounterAndInSlot(game)(new EffectData(ballos, () => player1, []))).toBe(true);
        const newOnes = callbacks().filter(f => !before.has(f)); // the new monster's abilities
        expect(newOnes.length).toBeGreaterThan(0);
        const back = game.monsters[1]!;
        expect(back.card).toBe(ballos);
        expect(back).not.toBe(dying);

        game.encounters.flush(); // the new one goes; the dying one stays till its death finishes
        expect(game.decks.monster.discard).toContain(ballos);
        expect(live(ballos)).toEqual([]);
        // Its death finishes.
        game.encounters.refillAfterDeath(game.encounters.takeKilled(dying));
        expect(live(ballos)).toEqual([]);
        expect(callbacks().filter(f => newOnes.includes(f))).toEqual([]);
    });

    // Entry 11 (ROUNDTRIP control b2-the_d6): two cards saying "Each character is named isaac, and each item has
    // '↷: Choose a dice roll. Its controller rerolls it' and eternal and loses all other abilities". The first one made the
    // second a D6 (it lost that ability). The first changing control undid its D6s meanwhile: the second got its ability
    // back and made the first a D6, which it stayed. A change of control isn't leaving play: nothing changes.
    it("an Isaac item changing control keeps its D6s: another one it made a D6 doesn't make it a D6", async () => {
        const isaacText = "Each character is named isaac, and each item has \" ↷ : Choose a dice roll. Its controller rerolls it\" and eternal and loses all other abilities.";
        const a = custom("isaaca", { type: "treasure", subtype: "ptreasure", effectOutcome: [isaacText] });
        const b = custom("isaacb", { type: "treasure", subtype: "ptreasure", effectOutcome: [isaacText] });
        const { game, player1, player2 } = await setupTestGame({ randomSeed: SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("rt1", a), customCardToEngineJson("rt1", b)] });
        await game.resolveEntireStack();
        const p2 = player2!;
        const first = game.obtainCard("custom-rt1-isaaca") as ItemCard;
        const second = game.obtainCard("custom-rt1-isaacb") as ItemCard;
        game.cardHandler.addInPlay(player1, first);
        await game.resolveEntireStack();
        game.cardHandler.addInPlay(p2, second);
        await game.resolveEntireStack();
        const items = () => game.players.map(p => p.inPlay.map(i => i.slug).sort().join(","));
        expect(first.slug).toBe("custom-rt1-isaaca");
        expect(second.slug).toBe("b2-the_d6");
        const before = items();
        const listeners = listenerCount(game);

        game.cardHandler.removeInPlay(player1, first, false, true);
        game.cardHandler.addInPlay(p2, first, true);
        game.cardHandler.removeInPlay(p2, first, false, true);
        game.cardHandler.addInPlay(player1, first, true);
        await game.resolveEntireStack();
        expect(first.slug).toBe("custom-rt1-isaaca");
        expect(second.slug).toBe("b2-the_d6");
        expect(items()).toEqual(before);
        expect(listenerCount(game)).toBe(listeners);

        // Leaving play for good, it undoes them: the other one, given its ability back, makes every other item a D6.
        game.cardHandler.discard(first);
        await game.resolveEntireStack();
        expect(second.slug).toBe("custom-rt1-isaacb");
        expect(live(first)).toEqual([]);
        for (const p of game.players)
            for (const item of p.inPlay)
                if (item !== second) expect(item.slug).toBe("b2-the_d6");
    });

    // Same game, ROUNDTRIP lose: the first one losing all its abilities undid its D6s one by one. The second, given its
    // ability back on the way, made D6s of the items not undone yet; undoing those took that D6 off too: they had their own
    // abilities while the second one said they don't.
    it("an Isaac item losing its abilities: the other one it made a D6 makes a D6 of every other item, the first one included", async () => {
        const isaacText = "Each character is named isaac, and each item has \" ↷ : Choose a dice roll. Its controller rerolls it\" and eternal and loses all other abilities.";
        const a = custom("isaaca", { type: "treasure", subtype: "ptreasure", effectOutcome: [isaacText] });
        const b = custom("isaacb", { type: "treasure", subtype: "ptreasure", effectOutcome: [isaacText] });
        const plain = custom("plain", { type: "treasure", subtype: "ptreasure", effectOutcome: ["You have +1 [hp]."] });
        const { game, player1, player2 } = await setupTestGame({ randomSeed: SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("rt2", a), customCardToEngineJson("rt2", b), customCardToEngineJson("rt2", plain)] });
        await game.resolveEntireStack();
        const p2 = player2!;
        const first = game.obtainCard("custom-rt2-isaaca") as ItemCard;
        const second = game.obtainCard("custom-rt2-isaacb") as ItemCard;
        const third = game.obtainCard("custom-rt2-plain") as ItemCard;
        game.cardHandler.addInPlay(player1, first);
        game.cardHandler.addInPlay(p2, second); // a D6 of the first
        game.cardHandler.addInPlay(p2, third); // a D6 of the first, undone after the second
        await game.resolveEntireStack();
        expect(second.slug).toBe("b2-the_d6");
        expect(third.slug).toBe("b2-the_d6");

        const regain = first.loseAllAbilities();
        regain();
        await game.resolveEntireStack();
        expect(second.slug).toBe("custom-rt2-isaacb");
        for (const p of game.players)
            for (const item of p.inPlay)
                if (item !== second) expect(item.slug).toBe("b2-the_d6");
        expect(first.slug).toBe("b2-the_d6");
        expect(third.slug).toBe("b2-the_d6");
    });
});
