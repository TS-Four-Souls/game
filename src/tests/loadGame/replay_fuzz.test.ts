import { Bot } from "@/models/bots";
import type { Player } from "@/models/entities/player";
import { Game } from "@/models/game";
import { GameParameters } from "@/models/gameParameters";
import { TargetBuilder } from "@/models/targetBuilder";
import * as helper from "@/utils/gameRequestHelpers";
import { loadGameFromLogs } from "@/utils/loadGameFromLogs";
import { describe, it } from "bun:test";
import fs from "fs";
import { jsonLosses, throughJson } from "./jsonLoss";
import { idle, sendRandomRequest } from "./simulationHelpers";
import { shuffle } from "@/utils/auxiliary";

/**
 * Opt-in (FUZZ_REPLAY=<number of games>): random games played through the request helpers, as the server does.
 * Every FUZZ_REPLAY_EVERY steps with no selection pending, the saved log is loaded into a new game,
 * and each player's view of it must equal the live game's: a replay that diverges breaks saved games,
 * rollbacks and bug reports. The log goes through JSON text first, as saveGame sends it and loadGame reads it,
 * and must hold no value that JSON would change (see jsonLosses).
 * FUZZ_PLAYERS (2-4), FUZZ_OFFSET (seed offset), FUZZ_SEED (one seed), FUZZ_STEPS, FUZZ_OUT (JSON summary),
 * FUZZ_PARAMS (1: random game parameters; or a comma-separated list of the parameters to randomize),
 * FUZZ_CHEATS (probability of a cheat request per step),
 * FUZZ_ROLLBACK_RATE (probability per quiet step of a rollback, which must give back the state from right before the
 * request it undoes, hidden deck orders included), FUZZ_TEAMS (players share teams), FUZZ_RNGTRACE (a failed load tells the first random draw that differs from the live game).
 */
const NB_GAMES = Number(process.env.FUZZ_REPLAY ?? 0);
const STEPS = Number(process.env.FUZZ_STEPS ?? 600);
const EVERY = Number(process.env.FUZZ_REPLAY_EVERY ?? 40);
const seedrandom = require("seedrandom");

// FUZZ_RNGTRACE: records each draw of each game's random generator with its call site, so that a replay that
// draws differently from the live game shows where (see firstRngDifference).
const rngLog: { live: boolean; site: string }[] = [];
let liveGame: Game | null = null;
if (process.env.FUZZ_RNGTRACE) {
    const descriptor = Object.getOwnPropertyDescriptor(Game.prototype, "seed")!;
    Object.defineProperty(Game.prototype, "seed", {
        ...descriptor,
        set(this: Game, value: string) {
            descriptor.set!.call(this, value);
            const self = this as unknown as { _random: () => number };
            const draw = self._random;
            self._random = () => {
                const site = new Error().stack!.split("\n").slice(3).filter(l => l.includes("src/models/") && !/at start \(/.test(l)).slice(0, 3)
                    .map(l => l.trim().replace(/^at /, "").replace(/\(.*src\//, "(")).join(" < ");
                rngLog.push({ live: this === liveGame, site });
                return draw();
            };
        },
    });
}
function firstRngDifference(): string {
    const live = rngLog.filter(e => e.live), loaded = rngLog.filter(e => !e.live);
    const n = loaded.findIndex((e, i) => live[i]?.site !== e.site);
    if (n === -1) return `no difference in ${loaded.length} draws (live ${live.length})`;
    return `draw #${n}: live=${live[n]?.site ?? "(none)"} || loaded=${loaded[n]!.site} || before: ${live[n - 1]?.site}`;
}

/** First differences between two JSON values, as paths (wall-clock timestamps aside). */
function diff(a: unknown, b: unknown, path = "", out: string[] = [], max = 5): string[] {
    if (out.length >= max) return out;
    if (a === b) return out;
    if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) {
        out.push(`${path}: live=${JSON.stringify(a)?.slice(0, 150)} loaded=${JSON.stringify(b)?.slice(0, 150)}`);
        return out;
    }
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) if (!/timestamp/i.test(k)) diff((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`, out, max);
    return out;
}

const ROLLBACK_RATE = Number(process.env.FUZZ_ROLLBACK_RATE ?? 0);
const STATS = { saves: 0, promptSaves: 0, promptSavesCompared: 0, rollbacks: 0, rollbacksCompared: 0 };

/** What no player sees but a save or a rollback must restore too: the order of each deck and discard pile. */
function hiddenState(game: Game): unknown {
    return Object.fromEntries(game.deckNames.map((name) => {
        const deck = (game.decks as any)[name];
        return [name, { deck: deck?.cards?.map((c: any) => c.globalId), discard: deck?.discard?.map((c: any) => c.globalId) }];
    }));
}

/** The parts of a player's view that a replay must reproduce (animations and request ids are per session). */
function view(game: Game, player: Player): unknown {
    const state = JSON.parse(JSON.stringify(game.detailedStateJSON(player))) as Record<string, unknown>;
    delete state.animations;
    return state;
}

async function play(seed: string, nbPlayers: number): Promise<string[]> {
    const findings: string[] = [];
    const rng: () => number = seedrandom(seed);
    const uuidRng: () => number = seedrandom(`${seed}-uuid`);
    crypto.randomUUID = (() => `uuid-${Math.floor(uuidRng() * 1e12).toString(36)}`) as typeof crypto.randomUUID;
    Math.random = rng;
    const pick = <T>(array: T[]): T => array[Math.floor(rng() * array.length)]!;

    const params = new GameParameters(() => {});
    if (rng() < 0.5) params.setParameterByKey("playWithRooms", true);
    // FUZZ_PARAMS: random game parameters within their allowed ranges; FUZZ_TEAMS: players share teams.
    if (process.env.FUZZ_PARAMS) {
        const between = (min: number, max: number) => min + Math.floor(rng() * (max - min + 1));
        for (const [key, value] of [
            ["nbItemsInShop", between(0, 4)], ["nbEncounters", between(1, 4)], ["deathPenaltyCoins", between(0, 3)],
            ["deathPenaltyItem", between(0, 2)], ["deathPenaltyLoot", between(0, 2)], ["treasuresOnStart", between(0, 2)],
            ["lootOnStart", between(0, 5)], ["coinsOnStart", between(0, 10)], ["shopPrice", between(1, 12)],
            ["maxHandSize", between(1, 10)], ["lootPlayPerTurn", between(1, 3)], ["nbSoulsToWin", between(1, 6)],
        ] as const)
            // FUZZ_PARAMS=key1,key2 only randomizes those parameters.
            if (process.env.FUZZ_PARAMS === "1" || process.env.FUZZ_PARAMS.split(",").includes(key))
                params.setParameterByKey(key, value);
    }
    const teams = process.env.FUZZ_TEAMS && nbPlayers >= 3 ? (nbPlayers === 4 ? [1, 2, 1, 2] : [1, 1, 2]) : undefined;
    let game = new Game("", params);
    liveGame = game;
    rngLog.length = 0;
    const players = ["A", "B", "C", "D"].slice(0, nbPlayers).map((id, index) => ({ issuer: id, character: "random", user: `user-${id}`, team: teams?.[index] ?? index + 1 }));
    game.startOfGameSetup(players);
    game.addToHistory({ type: "Start", players, params: params.toJson() });
    const ignoreRejection = (promise: Promise<unknown>) => void promise.catch(() => {});
    ignoreRejection(game.atGameStartDecisions());
    await idle();

    let lastAction = "";
    // FUZZ_ROLLBACK_RATE: the state (every player's view and the hidden deck orders) right before each request, by the
    // history cut a rollback of that request goes back to (HistoricHandler._lastSettledLength once it is recorded).
    const handler = () => (game as any)._historicHandler as { _lastSettledLength: number; rollbackLog: any[] };
    const snapshots = new Map<number, { state: unknown; action: string }>();
    const fullState = (g: Game) => ({ views: Object.fromEntries(g.players.map(p => [p.id, view(g, p)])), hidden: hiddenState(g) });
    for (let step = 0; step < STEPS && !game.reachedEnd; step++) {
        const pending = [...game.pendingMultipleSelections.values()];
        if (ROLLBACK_RATE > 0 && pending.length === 0 && step > 5 && rng() < ROLLBACK_RATE) {
            // As the rollback endpoint does (in memory: the log never leaves the server).
            const cut = handler()._lastSettledLength;
            const expected = snapshots.get(cut);
            let loaded: Game;
            try {
                loaded = await loadGameFromLogs(handler().rollbackLog);
                await idle();
            } catch (error) {
                findings.push(`${seed} step ${step}: ROLLBACK FAILED ${(error as Error).stack?.split("\n").slice(0, 5).join(" <- ")} | undoing=${expected?.action}`);
                break;
            }
            STATS.rollbacks++;
            if (expected !== undefined) {
                STATS.rollbacksCompared++;
                const differences = diff(expected.state, fullState(loaded), "", [], 8);
                if (differences.length > 0) {
                    findings.push(`${seed} step ${step}: ROLLBACK DIVERGED ${differences.join(" ; ")} | undoing=${expected.action}`);
                    break;
                }
            }
            game = loaded;
            for (const key of [...snapshots.keys()]) if (key >= cut) snapshots.delete(key);
            continue;
        }
        if (pending.length === 0 && step > 0 && step % EVERY === 0) {
            const losses = jsonLosses(game.saveLog);
            if (losses.length > 0) {
                findings.push(`${seed} step ${step}: SAVE NOT JSON-SAFE ${losses.join(" ; ")} | last=${lastAction}`);
                break;
            }
            let log;
            try {
                log = throughJson(game.saveLog);
            } catch (error) {
                findings.push(`${seed} step ${step}: SAVE FAILED ${(error as Error).message} | last=${lastAction}`);
                break;
            }
            let loaded: Game;
            try {
                for (let i = rngLog.length - 1; i >= 0; i--) if (!rngLog[i]!.live) rngLog.splice(i, 1);
                loaded = await loadGameFromLogs(log);
                await idle();
            } catch (error) {
                findings.push(`${seed} step ${step}: LOAD FAILED ${(error as Error).stack?.split("\n").slice(0, 5).join(" <- ")} | last=${lastAction}${process.env.FUZZ_RNGTRACE ? ` | RNG ${firstRngDifference()}` : ""}`);
                break;
            }
            if (loaded.reachedEnd !== game.reachedEnd) {
                findings.push(`${seed} step ${step}: reachedEnd live=${game.reachedEnd} loaded=${loaded.reachedEnd} | last=${lastAction}`);
                break;
            }
            STATS.saves++;
            if (!game.reachedEnd) {
                const differences = diff(fullState(game), fullState(loaded));
                if (differences.length > 0) {
                    findings.push(`${seed} step ${step}: DIVERGED ${differences.join(" ; ")} | last=${lastAction}`);
                    break;
                }
            }
        }
        if (pending.length > 0 && ROLLBACK_RATE > 0 && rng() < 0.1) {
            // A save during a prompt (saveGame waits until settled, then cuts before the request whose prompt is open):
            // through JSON text, it must load into the state from right before that request.
            const cut = handler()._lastSettledLength;
            const expected = snapshots.get(cut);
            try {
                const text = JSON.stringify(game.saveLog, null, 2);
                const losses = jsonLosses(game.saveLog);
                if (losses.length > 0) { findings.push(`${seed} step ${step}: PROMPT SAVE NOT JSON-SAFE ${losses.join(" ; ")}`); break; }
                const loaded = await loadGameFromLogs(JSON.parse(text));
                await idle();
                STATS.promptSaves++;
                if (expected !== undefined) {
                    STATS.promptSavesCompared++;
                    const differences = diff(expected.state, fullState(loaded), "", [], 8);
                    if (differences.length > 0) { findings.push(`${seed} step ${step}: PROMPT SAVE DIVERGED ${differences.join(" ; ")} | cut before=${expected.action}`); break; }
                }
            } catch (error) {
                findings.push(`${seed} step ${step}: PROMPT SAVE LOAD FAILED ${(error as Error).stack?.split("\n").slice(0, 5).join(" <- ")} | cut before=${expected?.action}`);
                break;
            }
        }
        if (pending.length > 0) {
            const selection = pick(pending);
            const count = selection.min + Math.floor(rng() * (Math.min(selection.max, selection.options.length) - selection.min + 1));
            const shuffledOptions = [...selection.options];
            shuffle(rng, shuffledOptions); // not a sort with a random comparator: its order is up to the JS engine (and its JIT)
            const chosen = shuffledOptions.slice(0, Math.max(0, count));
            lastAction = `select ${selection.playerId} ${chosen.length}/${selection.options.length}`;
            try {
                helper.executeSubmitSelectionRequest(game, { requestId: selection.requestId, selections: TargetBuilder.convertToSelectionItems(chosen) }, game.entityHandler.getPlayerById(selection.playerId));
            } catch { /* refused */ }
            await idle();
            continue;
        }
        const me: Player = rng() < 0.85 ? game.currentPlayer : pick(game.players);
        let actions: any[] = [];
        try { actions = new Bot(game, me).playableActions; } catch { /* none */ }
        if (actions.length === 0) { await idle(); continue; }
        const action = pick(actions);
        lastAction = `${me.id}:${action.type}:${action.item?.slug ?? (action._index !== undefined ? me.hand.cards[action._index]?.slug : "") ?? ""}`;
        const before = ROLLBACK_RATE > 0 ? { cut: handler()._lastSettledLength, state: fullState(game) } : undefined;
        try { await sendRandomRequest(game, me, action, rng, pick, false, ignoreRejection); } catch { /* refused */ }
        await idle();
        if (before !== undefined && handler()._lastSettledLength !== before.cut)
            snapshots.set(handler()._lastSettledLength, { state: before.state, action: lastAction });
    }
    return findings;
}

describe("Replay fuzz (opt-in: FUZZ_REPLAY=n)", () => {
    it("a saved game loads into the same state as the live game", async () => {
        const originalRandom = Math.random, originalUUID = crypto.randomUUID;
        const originalConsole = { log: console.log, warn: console.warn, error: console.error };
        const findings: string[] = [];
        const seeds = process.env.FUZZ_SEED ? [process.env.FUZZ_SEED] : Array.from({ length: NB_GAMES }, (_, g) => `replay-${process.env.FUZZ_OFFSET ?? 0}-${g}`);
        for (const seed of seeds) {
            console.log = () => {}; console.warn = () => {}; console.error = () => {};
            try {
                findings.push(...await play(seed, Number(process.env.FUZZ_PLAYERS ?? 2 + (seeds.indexOf(seed) % 3))));
            } catch (error) {
                findings.push(`${seed}: OUTER ${(error as Error).stack?.split("\n").slice(0, 5).join(" <- ")}`);
            } finally {
                Object.assign(console, originalConsole);
                Math.random = originalRandom; crypto.randomUUID = originalUUID;
            }
        }
        const summary = { games: seeds.length, totalSteps: 0, wins: 0, ...STATS, findings, refusals: {} };
        if (process.env.FUZZ_OUT) fs.writeFileSync(process.env.FUZZ_OUT, JSON.stringify(summary, null, 1));
        else if (findings.length > 0) console.log("REPLAY FINDINGS:\n" + findings.join("\n"));
    }, 3_600_000);
});
