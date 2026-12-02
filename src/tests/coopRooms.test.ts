import { setupTestGame } from "@/tests/testHelpers";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "../models/entities/player";
import { Game } from "../models/game";

// Rulebook (Solitaire/Co-op Mode, Other Rules): after step 3 of the end phase, if the top card of a room slot
// hasn't changed for a whole round, put that room into discard.
describe("Co-op: a room unchanged for a whole round is discarded", () => {
    let game: Game;
    let player1: Player;
    let player2: Player;

    beforeEach(async () => {
        const setup = await setupTestGame({
            characters: ["b2-isaac", "b2-cain"],
            rooms: true,
            monsters: ["b2-fly", "b2-fatty"], // plain monsters: no forced attack or turn trigger
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        (player2 as unknown as { _team: unknown })._team = player1.team; // co-op: every player on the same team
    });

    async function endTurn(): Promise<void> {
        await game.endTurn();
        await game.resolveEntireStack();
    }

    it("a room in place since the start of the game is discarded after a whole round", async () => {
        const room = game.rooms!.activeRooms[0]!;
        await endTurn();
        expect(game.rooms!.activeRooms[0]).toBe(room);
        await endTurn();
        expect(game.rooms!.activeRooms[0]).not.toBe(room);
    });

    it("a room that appeared during a turn: that turn doesn't count toward the round", async () => {
        game.cardHandler.discard(game.rooms!.activeRooms[0]!); // the room changes during the first player's action phase
        const room = game.rooms!.activeRooms[0]!;
        await endTurn(); // first player's turn: only partly with this room
        await endTurn(); // second player's turn: whole
        expect(game.rooms!.activeRooms[0]).toBe(room);
        await endTurn(); // first player's turn: whole, the round is complete
        expect(game.rooms!.activeRooms[0]).not.toBe(room);
    });
});
