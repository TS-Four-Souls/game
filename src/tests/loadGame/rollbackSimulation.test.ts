import { Bot } from "@/models/bots";
import type { Player } from "@/models/entities/player";
import { Game } from "@/models/game";
import { GameParameters } from "@/models/gameParameters";
import { TargetBuilder } from "@/models/targetBuilder";
import * as helper from "@/utils/gameRequestHelpers";
import { loadGameFromLogs } from "@/utils/loadGameFromLogs";
import { afterEach, describe, expect, it } from "bun:test";
import { idle, sendRandomRequest } from "./simulationHelpers";
import { shuffle } from "@/utils/auxiliary";

/**
 * Plays random games the way the server does: every action goes through the logged request helpers,
 * selections are answered as separate requests, and the event loop goes idle between requests.
 * Rollbacks are performed along the way, saves taken while a selection is pending must load,
 * and the saved log must load at the end.
 * A replay that diverges from the live game shows up as a failed rollback or load.
 */

const seedrandom = require("seedrandom");

// FUZZ_ROLLBACK=n: n other seeds instead (FUZZ_OFFSET changes them; FUZZ_CHEATS adds cheat requests, see simulationHelpers).
const SEEDS = process.env.FUZZ_ROLLBACK
  ? Array.from({ length: Number(process.env.FUZZ_ROLLBACK) }, (_, i) => `rollback-${process.env.FUZZ_OFFSET ?? "x"}-${i}`)
  : ["rollback-0", "rollback-1", "rollback-2", "rollback-3"];
const STEPS = Number(process.env.FUZZ_STEPS ?? 300);
const ROLLBACK_PROBABILITY = 0.03;
const SAVE_DURING_PROMPT_PROBABILITY = 0.1;

const originalMathRandom = Math.random;
const originalRandomUUID = crypto.randomUUID;
const originalConsole = { log: console.log, warn: console.warn, error: console.error };


function silenceConsole(): void {
  console.log = () => {};
  console.warn = () => {};
  console.error = () => {};
}

function restoreConsole(): void {
  Object.assign(console, originalConsole);
}

async function simulate(seed: string, sharedUser: boolean): Promise<{ rollbacks: number; savesDuringPrompt: number }> {
  const rng: () => number = seedrandom(seed);
  const uuidRng: () => number = seedrandom(`${seed}-uuid`);
  // Rollbacks reseed the game with a random UUID: make it reproducible.
  crypto.randomUUID = (() => `uuid-${Math.floor(uuidRng() * 1e12).toString(36)}`) as typeof crypto.randomUUID;
  // TargetBuilder.buildRandomValidTargets draws from Math.random.
  Math.random = rng;
  const pick = <T>(array: T[]): T => array[Math.floor(rng() * array.length)]!;

  const params = new GameParameters(() => {});
  params.setParameterByKey("playWithRooms", true);
  let game = new Game("", params);
  const players = ["A", "B", "C"].map((id, index) => ({
    issuer: id,
    character: "random",
    // Two players on the same user, as with local copies of a player.
    user: sharedUser && index < 2 ? "shared-user" : `user-${id}`,
    team: index + 1,
  }));
  game.startOfGameSetup(players);
  game.addToHistory({ type: "Start", players, params: params.toJson() });
  const ignoreRejection = (promise: Promise<unknown>) => void promise.catch(() => {});
  ignoreRejection(game.atGameStartDecisions());
  await idle();

  let rollbacks = 0;
  let savesDuringPrompt = 0;
  for (let step = 0; step < STEPS && !game.reachedEnd; step++) {
    if (step > 5 && rng() < ROLLBACK_PROBABILITY) {
      const logs = game["_historicHandler"].rollbackLog;
      try {
        game = await loadGameFromLogs(logs);
      } catch (error) {
        throw new Error(`Rollback failed at step ${step} (seed ${seed}): ${(error as Error).message}`);
      }
      rollbacks++;
      await idle();
      continue;
    }

    const pending = [...game.pendingMultipleSelections.values()];
    if (pending.length > 0) {
      if (rng() < SAVE_DURING_PROMPT_PROBABILITY) {
        try {
          await loadGameFromLogs(game.saveLog);
        } catch (error) {
          throw new Error(`Game saved during a prompt failed to load at step ${step} (seed ${seed}): ${(error as Error).message}`);
        }
        savesDuringPrompt++;
      }
      const selection = pick(pending);
      const count = selection.min + Math.floor(rng() * (Math.min(selection.max, selection.options.length) - selection.min + 1));
      const shuffledOptions = [...selection.options];
      shuffle(rng, shuffledOptions); // not a sort with a random comparator: its order is up to the JS engine (and its JIT)
      const chosen = shuffledOptions.slice(0, Math.max(0, count));
      try {
        helper.executeSubmitSelectionRequest(
          game,
          { requestId: selection.requestId, selections: TargetBuilder.convertToSelectionItems(chosen) },
          game.entityHandler.getPlayerById(selection.playerId),
        );
      } catch {}
      await idle();
      continue;
    }

    const me: Player = rng() < 0.85 ? game.currentPlayer : pick(game.players);
    let actions: any[] = [];
    try {
      actions = new Bot(game, me).playableActions;
    } catch {}
    if (actions.length === 0) {
      await idle();
      continue;
    }
    try {
      await sendRandomRequest(game, me, pick(actions), rng, pick, sharedUser, ignoreRejection);
    } catch {}
    await idle();
  }

  try {
    await loadGameFromLogs(game.saveLog);
  } catch (error) {
    throw new Error(`Saved game failed to load (seed ${seed}): ${(error as Error).message}`);
  }
  return { rollbacks, savesDuringPrompt };
}

describe("Rollback and save on simulated games", () => {
  afterEach(() => {
    Math.random = originalMathRandom;
    crypto.randomUUID = originalRandomUUID;
    restoreConsole();
  });

  for (const [index, seed] of SEEDS.entries()) {
    it(`replays every rollback and the final save (${seed})`, async () => {
      silenceConsole();
      const { rollbacks, savesDuringPrompt } = await simulate(seed, index % 2 === 1);
      restoreConsole();
      // The default seeds must exercise both (other seeds may not: only their loads are checked).
      if (!process.env.FUZZ_ROLLBACK) {
        expect(rollbacks).toBeGreaterThan(0);
        expect(savesDuringPrompt).toBeGreaterThan(0);
      }
    }, 120_000);
  }
});
