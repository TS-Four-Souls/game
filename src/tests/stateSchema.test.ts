import { describe, expect, it } from "bun:test";
import type { ItemCard } from "@/models/cards";
import { Entity } from "@/models/entities/entity";
import { DamageOnStack, DeathOnStack, EffectOnStack } from "@/models/stackElement";
import { EffectData } from "@/models/types/cardTypes";
import { GameStateSerializer } from "@/models/gameStateSerializer";
import { detailedStateSchema } from "@/shared/api";
import { beyondSchema } from "./customSetFuzz";
import { setupTestGame } from "./testHelpers";

/** The state sent to players matches the API's schema (the server checks 1% of them: GameStateSerializer.validateRate). */
describe("Detailed state schema", () => {
    it("damage and a death from a card with no effect box (null) on the stack", async () => {
        const { game, player1, player2 } = await setupTestGame({ randomSeed: "state-schema", characters: ["b2-isaac", "b2-lilith"] });
        await game.resolveEntireStack();
        const source = { card: player1.character, visualEffectBox: null } as never;
        game.addToStack(new DamageOnStack(player1, player2!, [1], source, game));
        game.addToStack(new DeathOnStack(player2!, player1, source, game));
        const checked = detailedStateSchema.safeParse(game.detailedStateJSON(player1));
        expect(checked.success ? [] : checked.error.issues.map(i => `${i.path.join(".")} ${i.code}`)).toEqual([]);
    });

    it("has nothing the schema leaves out (the server sends it as built): other players, bonus souls, effect boxes", async () => {
        const { game, player1, player2 } = await setupTestGame({ randomSeed: "state-schema", characters: ["b2-isaac", "b2-lilith"], bonusSouls: ["b2-soul_of_greed"] });
        await game.resolveEntireStack();
        game.cardHandler.addSoul(player1, game.bonusSouls![0]!);
        game.addToStack(new DamageOnStack(player1, player2!, [1], { card: player1.character, visualEffectBox: { startIndex: 0, endIndex: 0, description: "text" } } as never, game));
        for (const p of [player1, player2!]) {
            const state = game.detailedStateJSON(p);
            const checked = detailedStateSchema.safeParse(state);
            expect(checked.success).toBe(true);
            expect([...beyondSchema(state, checked.data)]).toEqual([]);
        }
    });

    it("an animated entity (Gus) as a target on the stack is a monster selection", async () => {
        const { game, player1 } = await setupTestGame({ randomSeed: "state-schema", characters: ["b2-isaac", "b2-lilith"] });
        await game.resolveEntireStack();
        const gus = game.obtainCard("r-gus") as ItemCard;
        game.cardHandler.addInPlay(player1, gus);
        expect(gus.entity).toBeInstanceOf(Entity);
        game.addToStack(new EffectOnStack(() => true, new EffectData(player1.character, () => player1, [gus.entity]), "effect", "passive"));
        const checked = detailedStateSchema.safeParse(game.detailedStateJSON(player1));
        expect(checked.success ? [] : checked.error.issues.map(i => `${i.path.join(".")} ${i.code}`)).toEqual([]);
    });

    it("a state that doesn't match is reported as a bug, once per game", async () => {
        const { game, player1, player2 } = await setupTestGame({ randomSeed: "state-schema", characters: ["b2-isaac", "b2-lilith"] });
        await game.resolveEntireStack();
        // Built by hand: dealDamage refuses such a receiver.
        game.addToStack(new DamageOnStack(player1, 3 as never, [1], { card: player1.character, visualEffectBox: undefined } as never, game));
        const reports: string[] = [];
        const errors: string[] = [];
        const original = { report: GameStateSerializer.onSchemaMismatch, error: console.error };
        GameStateSerializer.onSchemaMismatch = (g, issues) => { expect(g).toBe(game); reports.push(issues); };
        console.error = (...args: unknown[]) => { errors.push(args.join(" ")); };
        try {
            game.detailedStateJSON(player1);
            game.detailedStateJSON(player2!);
        } finally {
            GameStateSerializer.onSchemaMismatch = original.report;
            console.error = original.error;
        }
        expect(reports.length).toBe(1);
        expect(reports[0]).toContain("stack.0");
        expect(errors.length).toBe(2);
    });

    it("beyondSchema finds a field and an object the schema doesn't keep", () => {
        class Thing { x = 1; }
        expect([...beyondSchema({ a: [{ b: 1, c: 2 }], d: new Thing() }, { a: [{ b: 1 }], d: { x: 1 } })]).toEqual(["extra .a.N.c", "object .d (Thing)"]);
    });

    it("damage to something that isn't a player or a monster isn't dealt (\"them\" read a trigger's number)", async () => {
        const { game, player1 } = await setupTestGame({ randomSeed: "state-schema", characters: ["b2-isaac", "b2-lilith"] });
        await game.resolveEntireStack();
        const source = { card: player1.character, visualEffectBox: undefined } as never;
        expect(game.entityHandler.dealDamage(player1, 3 as never, source, 4)).toBeUndefined();
        expect(game.stack.isEmpty()).toBe(true);
    });
});
