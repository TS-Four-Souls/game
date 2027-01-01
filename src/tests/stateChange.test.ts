import { describe, expect, it } from "bun:test";
import { Game } from "@/models/game";
import { setupStandardTestGame } from "./testHelpers";
import { playCustomSetGame, DEFAULT_OPTIONS } from "./customSetFuzz";

const nextTurnOfEventLoop = () => new Promise((resolve) => setImmediate(resolve));

describe("state changes sent to clients", () => {
    it("the changes made until the event loop's next turn are one state change, sent then", async () => {
        const { game } = await setupStandardTestGame();
        await nextTurnOfEventLoop(); // the setup's
        let changes = 0;
        game.onStateChange.add(() => changes++);
        game.dispatch();
        game.dispatch();
        game.dispatch();
        expect(changes).toBe(0);
        await nextTurnOfEventLoop();
        expect(changes).toBe(1);
        await nextTurnOfEventLoop();
        expect(changes).toBe(1);
        game.dispatch();
        await nextTurnOfEventLoop();
        expect(changes).toBe(2);
    });

    it("a toast and the end of the game come after the state they follow", async () => {
        const { game, player1 } = await setupStandardTestGame();
        await nextTurnOfEventLoop();
        const order: string[] = [];
        game.onStateChange.add(() => order.push("state"));
        game.onRoomBroadcast.add(() => order.push("toast"));
        game.onEndReached.add(() => order.push("end"));
        game.dispatch();
        game.toast({ type: "info", title: { key: "toast.rollback.message" }, message: { key: "toast.rollback.message" }, players: [player1.id] });
        game.toast({ type: "info", title: { key: "toast.rollback.message" }, message: { key: "toast.rollback.message" }, players: [player1.id] });
        game.dispatch();
        game.win(player1);
        game.dispatch();
        await nextTurnOfEventLoop();
        expect(order).toEqual(["state", "toast", "toast", "state", "end", "state"]);
    });

    it("the states of every player built together (their common parts built once) are the states built one by one", async () => {
        // At each dispatch of fuzz games (3 or 4 players: parts shared by several viewers), animations aside: the first
        // state built takes them.
        const mismatches: string[] = [];
        let compared = 0;
        const dispatch = Game.prototype.dispatch;
        Game.prototype.dispatch = function (this: Game) {
            dispatch.call(this);
            if ((this as unknown as { _encounters?: unknown })._encounters === undefined || this.isGameOver) return;
            const states = (built: () => unknown[]) => built().map((s) => JSON.stringify({ ...(s as object), animations: [] }));
            const oneByOne = states(() => this.players.map((p) => this.detailedStateJSON(p)));
            const together = states(() => this.withSharedStateParts(() => this.players.map((p) => this.detailedStateJSON(p))));
            compared++;
            if (JSON.stringify(together) !== JSON.stringify(oneByOne) && mismatches.length < 3)
                mismatches.push(this.players.map((p, i) => together[i] === oneByOne[i] ? "" : `${p.id}: ${together[i]!.slice(0, 300)}\n vs ${oneByOne[i]!.slice(0, 300)}`).join("\n"));
        };
        try {
            for (const seed of [900002, 900004, 900005]) // 2 + seed % 3 players
                await playCustomSetGame(seed, { ...DEFAULT_OPTIONS, steps: 250, roundTrips: false, serializeEach: false });
        } finally {
            Game.prototype.dispatch = dispatch;
        }
        expect(compared).toBeGreaterThan(1000);
        expect(mismatches).toEqual([]);
    }, 60000);
});
