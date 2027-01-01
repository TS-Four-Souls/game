import type { ItemCard } from "@/models/cards";
import { describe, expect, it } from "bun:test";
import * as passive from "../models/effects/passiveEffect";
import type { Game } from "../models/game";
import type { Player } from "../models/entities/player";
import { EffectOnStack } from "../models/stackElement";
import { EffectData, type EffectFunction } from "../models/types/cardTypes";
import { mockGameSelections, setupTestGame } from "./testHelpers";

// What a triggered ability puts on the stack each time, and with which data: the ability's own, shared by every trigger,
// or each trigger's own.

async function setup() {
    const s = await setupTestGame({ characters: ["b2-samson", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"], monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"], treasureDeck: ["b2-blank_card", "b2-placebo", "b2-tech_x"], rooms: false, randomSeed: "triggers" });
    mockGameSelections(s.game);
    while (!s.game.stack.isEmpty()) await s.game.actions.resolveStack();
    const item = s.game.obtainCard("b2-placebo") as ItemCard;
    s.game.cardHandler.addInPlay(s.player1, item);
    while (!s.game.stack.isEmpty()) await s.game.actions.resolveStack();
    return { game: s.game, p1: s.player1, p2: s.player2!, item };
}
const onStack = (game: Game): EffectOnStack[] => game.stack.elements.filter((e): e is EffectOnStack => e instanceof EffectOnStack);
const damageTaken = (game: Game, eventIssuer: Player, target: Player, damage: number): void =>
    game.emit("on:damage:taken", { eventIssuer, target, source: target, damage }, false);

describe("triggered abilities", () => {
    it("each damage taken gets its own data, with that damage as its target; none for no damage", async () => {
        const { game, p1, p2, item } = await setup();
        const ran: unknown[] = [];
        const record: EffectFunction = (d: EffectData) => { ran.push(d.targets[0]); return true; };
        const data = new EffectData(item, () => p1, []);
        passive.onDamageTakenEffect([record, record], game)(data);
        damageTaken(game, p1, p2, 2);
        damageTaken(game, p2, p1, 5); // another's damage
        damageTaken(game, p1, p2, 0);
        damageTaken(game, p1, p2, 3);
        const triggers = onStack(game);
        expect(triggers.map(t => t.data.targets)).toEqual([[2], [3]]);
        expect(triggers.every(t => t.data !== data && t.data.issuer === p1 && t.data.it === item)).toBe(true);
        expect(new Set(triggers.map(t => t.data)).size).toBe(2);
        while (!game.stack.isEmpty()) await game.actions.resolveStack();
        expect(ran).toEqual([3, 3, 2, 2]); // the last trigger resolves first; each runs every effect, in order
    });

    it("the damage you deal: every trigger shares the ability's data, each runs its effects in order", async () => {
        const { game, p1, p2, item } = await setup();
        const ran: string[] = [];
        const data = new EffectData(item, () => p1, []);
        passive.onDamageYouDealtEffect([() => { ran.push("a"); return false; }, () => { ran.push("b"); return true; }], game, "dealt")(data);
        damageTaken(game, p2, p1, 1);
        damageTaken(game, p1, p2, 1); // dealt to p1
        damageTaken(game, p2, p1, 4);
        expect(onStack(game).map(t => t.data)).toEqual([data, data]);
        while (!game.stack.isEmpty()) await game.actions.resolveStack();
        expect(ran).toEqual(["a", "b", "a", "b"]); // a false doesn't stop the rest
    });

    it("any event: checked each time even with no effects; its issuer is the event's when asked", async () => {
        const { game, p1, p2, item } = await setup();
        const checked: unknown[] = [];
        const condition = (_: EffectData, eventData: { damage: number } | null): boolean => { checked.push(eventData?.damage ?? "now"); return true; };
        passive.onAnyEventEffect("on:damage:taken", [], game, "none", condition, true, true)(new EffectData(item, () => p1, []));
        damageTaken(game, p2, p1, 1);
        expect(checked).toEqual(["now", 1]);
        expect(onStack(game)).toHaveLength(0);

        const data = new EffectData(item, () => p1, []);
        passive.onAnyEventEffect("on:damage:taken", [() => true], game, "some", () => true, true, true)(data);
        expect(onStack(game).map(t => t.data)).toEqual([data]); // "and now"
        damageTaken(game, p2, p1, 1);
        damageTaken(game, p1, p2, 1);
        const [, first, second] = onStack(game);
        expect([first!.data.issuer, second!.data.issuer]).toEqual([p2, p1]);
        expect(first!.data).not.toBe(data);
    });

    it("the ability stops with the card's cleaners", async () => {
        const { game, p1, p2, item } = await setup();
        passive.onDamageTakenEffect([() => true], game)(new EffectData(item, () => p1, []));
        passive.onDamageYouDealtEffect([() => true], game, "dealt")(new EffectData(item, () => p1, []));
        item.cleanup();
        damageTaken(game, p1, p2, 2);
        damageTaken(game, p2, p1, 2);
        expect(onStack(game)).toHaveLength(0);
    });
});
