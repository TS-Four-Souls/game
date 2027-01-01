import { describe, expect, it } from "bun:test";
import { Bot, UseItemAction } from "@/models/bots";
import type { ItemCard } from "@/models/cards";
import { Game } from "@/models/game";
import { TargetBuilder } from "@/models/targetBuilder";
import { playCustomSetGame, DEFAULT_OPTIONS } from "./customSetFuzz";
import { setupStandardTestGame } from "./testHelpers";

type Walker = { walkToValidTargets: (...args: unknown[]) => unknown; withWalksRemembered: <T>(game: Game, f: () => T) => T };
const builder = TargetBuilder as unknown as Walker;

/** The walks through item's targets (TargetBuilder.walkToValidTargets) made while f runs. */
function walksOf(item: ItemCard, f: () => unknown): number {
    const walk = builder.walkToValidTargets;
    let walks = 0;
    builder.walkToValidTargets = function (this: unknown, ...args: unknown[]) {
        if (args[2] === item) walks++;
        return walk.apply(this, args);
    };
    try {
        f();
    } finally {
        builder.walkToValidTargets = walk;
    }
    return walks;
}

describe("walks through an ability's targets", () => {
    it("are made once for an item whose state says whether it can be activated, then lists its ability", async () => {
        const { game, player1 } = await setupStandardTestGame();
        const isaac = player1.character; // one ↷ ability
        expect(isaac.activeEffectList.length).toBe(1);
        expect(game.actions.canActivate(isaac, player1)).toBe(true);
        expect(walksOf(isaac, () => game.detailedStateJSON(player1))).toBe(1);
    });

    it("are made once for an item a bot weighs using", async () => {
        const { game, player1 } = await setupStandardTestGame();
        const isaac = player1.character;
        const action = new UseItemAction(player1, isaac);
        expect(walksOf(isaac, () => expect(Bot.feasible(action, game)).toBe(true))).toBe(1);
    });

    it("remembered, answer as walked each time: every player's state at each dispatch of fuzz games", async () => {
        const mismatches: string[] = [];
        let compared = 0;
        const dispatch = Game.prototype.dispatch;
        const remembering = builder.withWalksRemembered;
        const states = (game: Game) => game.withSharedStateParts(() => game.players.map((p) => JSON.stringify({ ...game.detailedStateJSON(p), animations: [] })));
        Game.prototype.dispatch = function (this: Game) {
            dispatch.call(this);
            if ((this as unknown as { _encounters?: unknown })._encounters === undefined || this.isGameOver) return;
            const remembered = states(this);
            builder.withWalksRemembered = (_game, f) => f();
            let walked: string[];
            try {
                walked = states(this);
            } finally {
                builder.withWalksRemembered = remembering;
            }
            compared++;
            for (const [i, state] of remembered.entries())
                if (state !== walked[i] && mismatches.length < 3) mismatches.push(`${this.players[i]!.id}: ${state.slice(0, 300)}\n vs ${walked[i]!.slice(0, 300)}`);
        };
        try {
            for (const seed of [900002, 900004, 900005, 900008]) // 2 + seed % 3 players
                await playCustomSetGame(seed, { ...DEFAULT_OPTIONS, steps: 250, roundTrips: false, serializeEach: false });
        } finally {
            Game.prototype.dispatch = dispatch;
            builder.withWalksRemembered = remembering;
        }
        expect(compared).toBeGreaterThan(1000);
        expect(mismatches).toEqual([]);
    }, 60000);
});
