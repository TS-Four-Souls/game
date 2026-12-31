import { describe, expect, it } from "bun:test";
import { effectParser } from "@/models/effects/parsing/effectParser";
import type { Game } from "@/models/game";
import { EffectData } from "@/models/types/cardTypes";
import { renderEffect, validateAbility, type EffectNode } from "@/shared/effectCatalogue";
import { setupTestGame } from "./testHelpers";

/**
 * Trees the validator accepts though they read oddly: they do what their text says.
 */

const leaf = (id: string, ...n: number[]): EffectNode => ({ kind: "leaf", id, n });

async function setup(answer: boolean) {
    const result = await setupTestGame({ randomSeed: "odd-trees", characters: ["b2-isaac", "b2-lilith"] });
    await result.game.resolveEntireStack();
    // "You may": the card is chosen (yes) or not (no).
    result.game.select = (async <T,>(_p: unknown, _min: number, _max: number, options: T[]) =>
        answer ? { selected: options.slice(0, 1), remaining: options.slice(1) } : { selected: [], remaining: options }) as unknown as Game["select"];
    return { ...result, player2: result.player2! };
}

async function run(tree: EffectNode, answer: boolean, dead = false) {
    expect(validateAbility({ kind: "play", effect: tree }, "loot")).toEqual([]);
    const { game, player1, player2 } = await setup(answer);
    if (dead) (player2 as unknown as { _died: boolean })._died = true;
    const item = player1.inPlay[0]!;
    const hand = player1.hand.cards.length, coins = player1.coins;
    await effectParser(renderEffect(tree), game, true).effectFunction(new EffectData(item, () => player1, []));
    await game.resolveEntireStack();
    return { looted: player1.hand.cards.length - hand, gained: player1.coins - coins };
}

describe("Odd but accepted trees", () => {
    const twice: EffectNode = { kind: "condition", id: "a-non-active-player-died", effect: { kind: "condition", id: "a-non-active-player-died", effect: leaf("loot-x", 1) } };
    it("\"If a non-active player died, if a non-active player died, loot 1.\": loots only if one died", async () => {
        expect(renderEffect(twice)).toBe("if a non-active player died, if a non-active player died, loot 1");
        expect((await run(twice, true)).looted).toBe(0);
        expect((await run(twice, true, true)).looted).toBe(1);
    });

    const mayIfYouDo: EffectNode = { kind: "youMay", effect: { kind: "conditional", link: "ifYouDo", first: leaf("loot-x", 1), second: leaf("gain-xc", 1) } };
    it("\"You may loot 1. If you do, gain 1¢.\": both if you do, neither if you don't", async () => {
        expect(renderEffect(mayIfYouDo)).toBe("you may loot 1. if you do, gain 1¢");
        expect(await run(mayIfYouDo, true)).toEqual({ looted: 1, gained: 1 });
        expect(await run(mayIfYouDo, false)).toEqual({ looted: 0, gained: 0 });
    });
});
