import { describe, expect, it } from "bun:test";
import type { ItemCard } from "@/models/cards";
import { GameEventEmitter } from "@/models/eventEmmitter";
import { parseCost } from "@/models/targetBuilder";
import { setupTestGame } from "./testHelpers";

/** What is kept between updates instead of being built again each time follows the changes. */
describe("kept lists follow the changes", () => {
    it("an item's activated abilities, read before and after it gains another item's, and while it has lost them", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-isaac", "b2-samson"], monsters: ["b2-fly", "b2-fatty"] });
        const bag = game.obtainCard("r-bag_of_crafting") as ItemCard;
        game.cardHandler.addInPlay(player1, bag);
        const boxes = () => bag.activeEffectList.map(e => [e.index, e.visualEffectBox.startIndex]);
        expect(boxes()).toEqual([[0, 0], [1, 1]]);
        game.cardHandler.gainAbilities(player1, bag, game.obtainCard("b2-book_of_sin") as ItemCard);
        expect(boxes()).toEqual([["tap", 2], [0, 0], [1, 1]]);
        const regain = bag.loseAllAbilities();
        expect(boxes()).toEqual([]);
        regain();
        expect(boxes()).toEqual([["tap", 2], [0, 0], [1, 1]]);
    });

    it("a cost read once answers the same for the same text, and by its own text", () => {
        const text = "[Paid Effect] Pay 3¢: Loot 1.";
        expect(parseCost(text)).toEqual({ coins: 3, health: null, counters: null, loots: null, destroyThis: false, giveItem: false });
        expect(parseCost(text)).toBe(parseCost(text));
        expect(parseCost("[Tap Effect] Remove 2 counters from this:\nLoot 1.").counters).toBe(2);
        expect(parseCost("[Paid Effect] Discard a loot card: Gain 1¢.").loots).toBe(1);
        expect(parseCost("[Paid Effect] Destroy this: Gain 3¢.").destroyThis).toBe(true);
        expect(parseCost("[Tap Effect] Loot 1.")).toEqual({ coins: null, health: null, counters: null, loots: null, destroyThis: false, giveItem: false });
    });
});

describe("the event emitter calls the listeners there were as an emit started", () => {
    const event = "on:turn:start" as const;
    const data = {} as never;

    it("one unsubscribed by another during an emit is still called in it, not in the next", () => {
        const emitter = new GameEventEmitter();
        const calls: string[] = [];
        let offB: () => void = () => {};
        emitter.on(event, () => { calls.push("a"); offB(); });
        offB = emitter.on(event, () => calls.push("b"));
        expect(emitter.emit(event, data)).toBe(2);
        expect(emitter.emit(event, data)).toBe(1);
        expect(calls).toEqual(["a", "b", "a"]);
    });

    it("one subscribed during an emit is called from the next on", () => {
        const emitter = new GameEventEmitter();
        const calls: string[] = [];
        let subscribed = false;
        emitter.on(event, () => {
            calls.push("a");
            if (!subscribed) { subscribed = true; emitter.on(event, () => calls.push("b")); }
        });
        emitter.emit(event, data);
        emitter.emit(event, data);
        expect(calls).toEqual(["a", "a", "b"]);
    });

    it("unsubscribing takes off one subscription of that function, the first", () => {
        const emitter = new GameEventEmitter();
        const calls: number[] = [];
        let n = 0;
        const f = () => calls.push(n);
        const off = emitter.on(event, f);
        emitter.on(event, f);
        off();
        n = 1;
        expect(emitter.emit(event, data)).toBe(1);
        off(); // the last one
        expect(emitter.emit(event, data)).toBe(0);
        off(); // none left: nothing happens
        expect(calls).toEqual([1]);
    });

    it("an emit inside a listener of the same event uses the list as it is then", () => {
        const emitter = new GameEventEmitter();
        const calls: string[] = [];
        let inner = true;
        emitter.on(event, () => {
            calls.push("outer");
            if (inner) { inner = false; emitter.on(event, () => calls.push("late")); emitter.emit(event, data); }
        });
        emitter.emit(event, data);
        expect(calls).toEqual(["outer", "outer", "late"]);
    });
});
