import { describe, expect, it } from "bun:test";
import type { RoomCard } from "@/models/cards";
import { customCardToEngineJson } from "@/models/customSets";
import type { CustomCard } from "@/shared/customCards";
import { setupTestGame } from "./testHelpers";

/** Fuzz night 2026-12-31, "life" group: wrong HP / death state. */
describe("fuzz night 1: HP and death", () => {
    // Entry 2 (HP out of range Player 2: -1/-1): a room's issuer is the active player. "You have +3 [hp] while this has
    // a counter on it" gave +3 to the player whose turn it was when the counter came, and took it off whoever was the
    // active player when the room left play: that player's maximum HP went negative, the first one kept +3 for ever.
    it("a room's conditional +[hp] comes off the player who got it, not the active player when it leaves play", async () => {
        const room = { id: "lunchroom", type: "room", effectOutcome: ["You have +3 [hp] while this has a counter on it."], boxes: {}, i18n: { en: { name: "Lunch room" } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
        const { game, player1, player2 } = await setupTestGame({ randomSeed: "fuzz-night1-life", characters: ["b2-isaac", "b2-lilith"], rooms: true, customCards: [customCardToEngineJson("life1", room)] });
        const p2 = player2!;
        const card = game.obtainCard("custom-life1-lunchroom") as RoomCard;
        game.rooms!.forceRoomAtSlot(0, card);
        await game.resolveEntireStack();
        const hp1 = player1.healthPoints, hp2 = p2.healthPoints;
        expect(game.currentPlayer).toBe(player1);
        game.cardHandler.addToCounter(player1, card, "normal", 1);
        await game.resolveEntireStack();
        expect(player1.healthPoints).toBe(hp1 + 3);

        await game.endTurn();
        await game.resolveEntireStack();
        expect(game.currentPlayer).toBe(p2);
        game.cardHandler.discard(card);
        await game.resolveEntireStack();
        expect(player1.healthPoints).toBe(hp1);
        expect(p2.healthPoints).toBe(hp2);
        expect(p2.currentHealthPoints).toBeGreaterThanOrEqual(0);
    });
});
