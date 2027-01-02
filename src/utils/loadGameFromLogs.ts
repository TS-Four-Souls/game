import { Game } from "@/models/game";
import { GameError } from "@/models/GameError";
import {
  type HistoricEntry,
  type PrivateData,
  type UserRequest,
  isStackElementJson,
} from "@/models/handlers/historyHandler";
import { applyCustomSetRecords } from "@/models/customSets";
import { TargetBuilder } from "@/models/targetBuilder";
import type { DetailedState } from "@/shared/api";
import * as helper from "@/utils/gameRequestHelpers";
import { toSerializedTranslation } from "./translation";

type SubmitSelectionEntry = Extract<UserRequest, { type: "SubmitSelection" }>;
type RandomSeedEntry = Extract<PrivateData, { type: "randomSeed" }>;

/** Recorded requests that don't change the game: the replay skips them. */
const IGNORED_REQUESTS: ReadonlySet<string> = new Set<string>([
  "CreateRoom", "JoinRoom", "LeaveRoom", "Join", "Rejoin", "IsGameOngoing", "LoadGame",
  "DebugListCardsICanRemove", "DebugListMonsterDeck", "DebugListTreasure", "DebugListLoot", "DebugListDices",
] satisfies UserRequest["type"][]);

const MAX_REPORTED_DIFFERENCES = 25;

function isObject(value: unknown): value is Record<string, any> {
  return typeof value === "object" && value !== null;
}

function isPrivateEntry(entry: unknown): entry is PrivateData {
  return isObject(entry) && entry.private === true && typeof entry.type === "string";
}

function isUserRequestEntry(entry: HistoricEntry): entry is UserRequest {
  return isObject(entry) && !isPrivateEntry(entry) && typeof entry.type === "string" && !isStackElementJson(entry);
}

function isRandomSeed(entry: HistoricEntry): entry is RandomSeedEntry {
  return isPrivateEntry(entry) && entry.type === "randomSeed" && typeof entry.seed === "string";
}

/** Whether a request (or an answer) that changes the game was recorded after the given index. */
function hasRequestAfter(logs: HistoricEntry[], index: number): boolean {
  return logs.slice(index + 1).some((entry) => isUserRequestEntry(entry) && !IGNORED_REQUESTS.has(entry.type));
}

function replayError(message: string): GameError {
  return new GameError(message, toSerializedTranslation("error.behaviorError", { error: message }));
}

function findInitialSeed(logs: HistoricEntry[]): string {
  const seed = logs.find(isRandomSeed)?.seed;
  if (!seed) throw replayError("No valid randomSeed entry found in logs for game initialization.");
  return seed;
}

/**
 * Clears the replacement groups' ids in a stack element, and in the stack elements it targets ("Cancel the effect of a
 * loot card being played"): numbered as the game goes (Stack.newGroupId).
 */
function clearGroupIds(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) clearGroupIds(item);
  } else if (isObject(value)) {
    if (isObject(value.reordering) && typeof value.reordering.groupId === "string") value.reordering.groupId = "";
    for (const item of Object.values(value)) clearGroupIds(item);
  }
}

/** Clears what legitimately differs between a game and its replay. */
export function normalizeState(state: DetailedState): DetailedState {
  const normalized = structuredClone(state);
  normalized.lastStackElementTimeStamp = 0;
  normalized.animations = [];
  clearGroupIds(normalized.history);
  clearGroupIds(normalized.stack);
  if (normalized.me.pendingSelection) normalized.me.pendingSelection.requestId = 0;
  return normalized;
}

const kindOf = (value: unknown): string => (value === null ? "null" : Array.isArray(value) ? "array" : typeof value);

/** Yields, path by path, how two JSON values differ. */
function* differences(left: unknown, right: unknown, path: string): Generator<string> {
  if (left === right || Object.is(left, right)) return;
  const [leftKind, rightKind] = [kindOf(left), kindOf(right)];
  if (leftKind !== rightKind && (isObject(left) || isObject(right))) {
    yield `${path}: type mismatch (left=${leftKind}, right=${rightKind})`;
  } else if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) yield `${path}: array length mismatch (left=${left.length}, right=${right.length})`;
    for (let i = 0; i < Math.min(left.length, right.length); i++) yield* differences(left[i], right[i], `${path}[${i}]`);
  } else if (isObject(left) && isObject(right)) {
    for (const key of [...new Set([...Object.keys(left), ...Object.keys(right)])].sort())
      yield* differences(left[key], right[key], `${path}.${key}`);
  } else {
    yield `${path}: value mismatch (left=${JSON.stringify(left)}, right=${JSON.stringify(right)})`;
  }
}

function assertStateMatches(game: Game, recorded: DetailedState | undefined): void {
  if (!recorded) throw replayError("GameState entry is missing gameState payload");
  const viewer = game.players[0];
  if (viewer === undefined) throw replayError("GameState entry is missing player data");
  const found = differences(normalizeState(game.detailedStateJSON(viewer)), normalizeState(recorded), "gameState")
    .take(MAX_REPORTED_DIFFERENCES)
    .toArray();
  if (found.length > 0)
    throw replayError(`Current game state does not match GameState entry from logs. Differences:\n${found.map((difference, i) => `${i + 1}. ${difference}`).join("\n")}`);
}

/**
 * Answers the game's prompts with the SubmitSelection entries of the logs instead of waiting for the players. The hook's
 * `beforePrompt` runs as a prompt opens, before it is answered.
 */
function answerPromptsFromLogs(game: Game, logs: HistoricEntry[]): { beforePrompt?: () => void } {
  const hook: { beforePrompt?: () => void } = {};
  // Prompts open in requestId order: each one takes the first remaining answer of its player.
  const answers = logs
    .filter((entry): entry is SubmitSelectionEntry => isUserRequestEntry(entry) && entry.type === "SubmitSelection")
    .sort((a, b) => a.payload.requestId - b.payload.requestId);
  game.setSelectionHandlerNextId(answers.length);
  // Prompts open at the same time (e.g. each player chooses) resolve in the order they were answered (log order),
  // not in the order they were opened: the order can matter (cards put on the bottom of a deck, history).
  const logPosition = new Map(logs.map((entry, index) => [entry, index]));
  const waiting: { position: number; release: () => void }[] = [];
  const releaseNext = (): void => {
    waiting.sort((a, b) => a.position - b.position);
    waiting.shift()?.release();
  };

  game.selectMultiple = async (selections) => {
    hook.beforePrompt?.();
    // The state is dispatched as the prompts open and after each answer, as live (SelectionHandler.selectMultiple and
    // submitSelection): dispatch() changes the game (it ends a combat left without a monster), at the same moments.
    game.dispatch();
    const results = [];
    for (const selection of selections) {
      const index = answers.findIndex((answer) => answer.issuer === selection.player.id);
      if (index === -1)
        throw replayError(`No SubmitSelection entry left in logs to answer a selection of player ${selection.player.id}.`);
      const answer = answers.splice(index, 1)[0]!;
      // Let the prompts opened at the same time claim their answer, then resolve them in log order.
      const turn = new Promise<void>((release) => waiting.push({ position: logPosition.get(answer)!, release }));
      if (waiting.length === 1)
        queueMicrotask(releaseNext);
      await turn;

      const selected = answer.payload.selections.map((id) => {
        const option = TargetBuilder.resolveIdentifier(id, selection.options);
        if (option === undefined)
          throw new GameError(`Invalid selection identifier: ${JSON.stringify(id)}`, toSerializedTranslation("error.invalidSelectionIdentifier"));
        return option;
      });
      results.push({ playerId: answer.issuer, selected, remaining: selection.options.filter((option) => !selected.includes(option)) });
      game.dispatch();
      if (waiting.length > 0)
        queueMicrotask(releaseNext);
    }
    return results;
  };
  return hook;
}

/** Rebuilds a game by replaying the requests of its logs; the prompts they open get the recorded answers. */
export async function loadGameFromLogs(
  logs: HistoricEntry[],
  verbose: number = 0,
): Promise<Game> {
  if (verbose >= 1)
    console.log(`Loading game from logs with ${logs.length} entries...`);

  const game = new Game(findInitialSeed(logs));
  const liveSelectMultiple = game.selectMultiple;
  const prompts = answerPromptsFromLogs(game, logs);
  const playerOf = (request: { issuer: string }) => game.entityHandler.getPlayerById(request.issuer);
  const seedsAppliedDuringStart = new Set<HistoricEntry>();
  let startNotAwaited = false;

  try {
    for (const [index, entry] of logs.entries()) {
      if ((!isUserRequestEntry(entry) && !isPrivateEntry(entry)) || IGNORED_REQUESTS.has(entry.type))
        continue;
      if (verbose >= 1)
        console.log(`Replaying log entry ${index}\n`);

      switch (entry.type) {
        case "character": // Recorded again by start().
          break;
        case "SubmitSelection": // Given to its prompt by answerPromptsFromLogs.
          game.addToHistory(entry);
          break;
        case "randomSeed":
          if (!seedsAppliedDuringStart.has(entry))
            game.seed = entry.seed;
          break;
        case "CustomSets": // Before GameParameters: the deck counts include their cards.
          applyCustomSetRecords(game.gameParameters, entry.sets);
          break;
        case "GameParameters":
          game.gameParameters.loadFromJson(entry.gameParameters);
          break;
        case "SetGameParameter":
          game.gameParameters.setParameterByKey(entry.payload.parameter, entry.payload.value);
          game.addToHistory(entry);
          break;
        case "Start": {
          if (!hasRequestAfter(logs, index)) {
            // Saved during a start-of-game prompt: start() waits for the players' live answers.
            game.selectMultiple = liveSelectMultiple;
            void game.start(entry.players);
            game.addToHistory(entry);
            startNotAwaited = true;
            // What start() draws up to where it waits for the players (a prompt) or ends, it drew live with the game's seed:
            // the reseed at the end of this function comes after (a rollback of the first request would otherwise change
            // the rolls of a "when this enters play" seen before it).
            await game.waitUntilSettled();
            break;
          }
          // Seeds before the first request come from loads during the start, which reseeded (see the end of this function)
          // where it settled (branch above): at its first prompt, or once it ended. Applied at the same point, the rest of
          // start() consumes the same random values.
          const seeds: RandomSeedEntry[] = [];
          for (const next of logs.slice(index + 1)) {
            if (isRandomSeed(next)) {
              seeds.push(next);
              seedsAppliedDuringStart.add(next);
            } else if (isUserRequestEntry(next) && !IGNORED_REQUESTS.has(next.type)) break;
          }
          let reseeded = false;
          const reseed = (): void => {
            if (reseeded) return;
            reseeded = true;
            for (const next of seeds)
              game.seed = next.seed;
          };
          prompts.beforePrompt = reseed;
          const started = game.start(entry.players);
          game.addToHistory(entry);
          try {
            await started;
          } finally {
            prompts.beforePrompt = undefined;
          }
          reseed();
          await game.awaitPromises();
          break;
        }
        case "Reset":
          throw replayError("Reset are supposed to be handled by creating a new game instance, but a Reset entry was found in logs.");
        case "GameState":
          // The state was recorded after start() completed: not reached yet if start() was not awaited.
          if (!startNotAwaited)
            assertStateMatches(game, entry.gameState);
          break;
        case "DeclareAttack":
          helper.executeDeclareAttackRequest(game, playerOf(entry));
          break;
        case "AttackMonster":
          await helper.executeAttackMonsterRequest(game, entry.payload, playerOf(entry));
          break;
        case "AttackRoll":
          helper.executeAttackRollRequest(game, playerOf(entry));
          break;
        case "Resolve":
          // Let the effects of the previous requests settle before Resolve checks that it is allowed.
          for (let tick = 0; tick < 5; tick++)
            await Promise.resolve();
          await helper.executeResolveRequest(game, playerOf(entry));
          break;
        case "InsertStackElementBefore":
          helper.executeInsertStackElementBeforeRequest(game, entry.payload, playerOf(entry));
          break;
        case "Activate":
          try {
            await helper.executeActivateRequest(game, entry.payload, playerOf(entry));
          } catch (error) {
            throw replayError(`Failed to replay Activate request from logs: ${error instanceof Error ? error.message : error}`);
          }
          break;
        case "DeclarePurchase":
          helper.executeDeclarePurchaseRequest(game, playerOf(entry));
          break;
        case "CancelPurchase":
          helper.executeCancelPurchaseRequest(game, playerOf(entry));
          break;
        case "Purchase":
          helper.executePurchaseRequest(game, entry.payload, playerOf(entry));
          break;
        case "EndTurn":
          await helper.executeEndTurnRequest(game, playerOf(entry));
          break;
        case "GiveCoins":
          await helper.executeGiveCoinsRequest(game, entry.payload, playerOf(entry));
          break;
        case "DebugLootTop":
          helper.executeDebugLootTopRequest(game, playerOf(entry));
          break;
        case "DebugGainTreasureTop":
          helper.executeDebugGainTreasureTopRequest(game, playerOf(entry));
          break;
        case "DebugLoot":
          helper.executeDebugLootRequest(game, entry.payload, playerOf(entry));
          break;
        case "DebugGainCoins":
          helper.executeDebugGainCoinsRequest(game, entry.payload, playerOf(entry));
          break;
        case "DebugPutMonsterCardInSlot":
          await helper.executeDebugPutMonsterCardInSlotRequest(game, entry.payload, playerOf(entry));
          break;
        case "DebugGainTreasure":
          helper.executeDebugGainTreasureRequest(game, entry.payload, playerOf(entry));
          break;
        case "DebugChangeDiceResult":
          helper.executeDebugChangeDiceResultRequest(game, entry.payload, playerOf(entry));
          break;
        case "DebugPutRoom":
          await helper.executeDebugPutRoomRequest(game, entry.payload, playerOf(entry));
          break;
        case "DebugRemoveCards":
          await helper.executeDebugRemoveCardsRequest(game, entry.payload, playerOf(entry));
          break;
        default:
          throw replayError(`Unsupported log entry type for replay: ${(entry as HistoricEntry).type}`);
      }
    }
    for (const player of game.players)
      player.animations(true);
    game.seed = "";
    if (game.stack.isEmpty())
      game.assert.lastTimedAction = 0;
    return game;
  } finally {
    game.selectMultiple = liveSelectMultiple;
  }
}
