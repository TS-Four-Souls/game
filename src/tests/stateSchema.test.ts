import { describe, expect, it } from "bun:test";
import { DamageOnStack, DeathOnStack } from "@/models/stackElement";
import { detailedStateSchema } from "@/shared/api";
import { setupTestGame } from "./testHelpers";

/** The state sent to players matches the API's schema (the server doesn't check it: GameStateSerializer.validate). */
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
});
