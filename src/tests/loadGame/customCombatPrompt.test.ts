import { describe, expect, it } from "bun:test";
import type { HistoricEntry } from "@/models/handlers/historyHandler";
import { loadGameFromLogs } from "@/utils/loadGameFromLogs";
import log from "./fixtures/customCombatPrompt.json";

/**
 * Fuzz run of 2027-01-01 (set 535010, the save of step 200 of its server-like game, requests only): the monster a player
 * attacked left play mid-attack, and a prompt opened ("We Need To Go Deeper!") whose answer brought it back into a slot.
 * Live, the state dispatched as the prompt opened ended that combat (Game.dispatch: a combat left without a monster); the
 * replay answered the prompt without that dispatch, the monster came back first, and the player stayed in combat: the
 * end of their turn was refused ("You are currently engaged in combat").
 */
describe("A replayed prompt", () => {
    it("dispatches the state as it opens, as live", async () => {
        const game = await loadGameFromLogs(structuredClone(log) as unknown as HistoricEntry[]);
        expect(game.players.every(p => !p.isEngagedInCombat)).toBe(true);
    });
});
