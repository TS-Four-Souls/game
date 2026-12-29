import { generateHistoryId } from "@/utils/random";
import fs from "fs";
import {
  Team,
  type DetailedState,
  type GameParametersJson,
  type Issuer,
  type Requests,
  type StackElementJson,
} from "../../shared/api";
import type { CustomSetRecord } from "../../shared/customCards";
import type { Game } from "../game";

/* This class is responsible for handling historic data.
 * Historic data is divided into two categories:
 * 1. History that is available for the user to check.
 *    History contains stack information
 * 2. Log that is used for record-keeping and auditing purposes.
 *    Log solely contains user actions and random seed
 */
export type UserRequest =
  | { type: "Join"; payload: Requests.SetName }
  | { type: "Rejoin" }
  | { type: "SetGameParameter"; payload: Requests.SetGameParameter }
  | {
      type: "Start";
      players: { issuer: string; character: string; team: Team }[];
      params: GameParametersJson;
    }
  | { type: "Reset" }
  | { type: "Rollback"; issuer: Issuer }
  | { type: "DeclareAttack"; issuer: Issuer }
  | { type: "DeclarePurchase"; issuer: Issuer }
  | { type: "CancelPurchase"; issuer: Issuer }
  | { type: "Resolve"; issuer: Issuer }
  | {
      type: "SubmitSelection";
      payload: Requests.SubmitSelection;
      issuer: Issuer;
    }
  | {
      type: "InsertStackElementBefore";
      payload: Requests.InsertStackElementBefore;
      issuer: Issuer;
    }
  | { type: "EndTurn"; issuer: Issuer }
  | { type: "Activate"; payload: Requests.Activate; issuer: Issuer }
  | { type: "Purchase"; payload: Requests.Purchase; issuer: Issuer }
  | { type: "GiveCoins"; payload: Requests.GiveCoins; issuer: Issuer }
  | { type: "AttackMonster"; payload: Requests.AttackMonster; issuer: Issuer }
  | { type: "AttackRoll"; issuer: Issuer }
  | { type: "DebugLootTop"; issuer: Issuer }
  | { type: "DebugGainTreasureTop"; issuer: Issuer }
  | { type: "DebugChangeDiceResult"; payload: Requests.DebugChangeDiceResult, issuer: Issuer }
  | { type: "DebugLoot"; payload: Requests.DebugLoot; issuer: Issuer }
  | { type: "DebugListLoot"; issuer: Issuer }
  | { type: "DebugListMonsterDeck"; issuer: Issuer }
  | { type: "DebugListCardsICanRemove"; issuer: Issuer }
  | {
      type: "DebugRemoveCards";
      payload: Requests.DebugRemoveCards;
      issuer: Issuer;
    }
  | { type: "DebugListTreasure"; issuer: Issuer }
  | { type: "DebugPutRoom"; issuer: Issuer; payload: Requests.DebugPutRoom }
  | { type: "DebugListDices"; issuer: Issuer }
  | {
      type: "DebugPutMonsterCardInSlot";
      payload: Requests.DebugPutMonsterCardInSlot;
      issuer: Issuer;
    }
  | {
      type: "DebugGainTreasure";
      payload: Requests.DebugGainTreasure;
      issuer: Issuer;
    }
  | { type: "DebugGainCoins"; payload: Requests.DebugGainCoins; issuer: Issuer }
  | { type: "Contact"; payload: Requests.Contact; issuer: Issuer }
  | { type: "IsGameOngoing" }
  | { type: "CreateRoom" }
  | { type: "JoinRoom" }
  | { type: "LeaveRoom" }
  | { type: "LoadGame"; payload: Requests.LoadGame };

/**
 *
 * @param request
 * @returns True if and only if the request is a non-revertable (i.e. not a rollback or InsertStackElementBefore) user action that should be recorded in the history and log.
 */
function isGameAction(entry: HistoricEntry): boolean {
  if (isPrivateData(entry) || isStackElementJson(entry)) return false;
  return ![
    "Join",
    "Rejoin",
    "SetGameParameter",
    "Start",
    "Reset",
    "Rollback",
    "InsertStackElementBefore",
    "DebugListLoot",
    "DebugListMonsterDeck",
    "DebugListCardsICanRemove",
    "DebugListTreasure",
    "DebugListDices",
    "debugListRooms",
    "ReportBug",
    "IsGameOngoing",
    "CreateRoom",
    "JoinRoom",
    "Contact",
    "LeaveRoom",
    "LoadGame",
  ].includes(entry.type);
}
// Important historic information: purchase, DebugLoot, DebugListLoot, DebugListTreasure, DebugGainTreasure, GiveCoins, AttackMonster, EndTurn
export type PrivateData =
  | {
      private: true;
      type: "character";
      slug: string;
      playerId: string;
    }
  | {
      private: true;
      type: "randomSeed";
      seed: string;
    }
  | {
      private: true;
      type: "GameParameters";
      gameParameters: GameParametersJson;
    }
  | {
      /** The custom sets the game's cards come from (CUSTOM_CARDS_PLAN.md §2.4), before GameParameters: its counts are theirs. */
      private: true;
      type: "CustomSets";
      sets: (CustomSetRecord & { enabled: boolean })[];
    }
  | {
      private: true;
      type: "GameState";
      gameState: DetailedState;
    };

const isPrivateData = (entry: HistoricEntry): entry is PrivateData => {
  return (
    typeof entry === "object" &&
    entry !== null &&
    "private" in entry &&
    entry.private === true
  );
};

export const isStackElementJson = (
  entry: HistoricEntry,
): entry is StackElementJson => {
  return ["death", "damage", "effect", "LootCardEffect", "diceRoll", "lootStep", "endOfTurn", "diceWillRoll"].includes(
    entry.type,
  );
};

export type HistoricEntry = UserRequest | StackElementJson | PrivateData;
export class HistoricHandler {
  private historyId = generateHistoryId();
  private _history: HistoricEntry[] = [];
  private _game: Game;
  private _rollbackDetailedState?: DetailedState;
  private _currentDetailedState?: DetailedState;
  private _lastUserRequestIndex: number = -1;
  private _deferredEntries: HistoricEntry[] = [];
  /** History length right before the last user action recorded while no selection was pending. */
  private _lastSettledLength: number = -1;

  constructor(game: Game) {
    this._game = game;
  }

  addToHistory(entry: HistoricEntry): void {
    if (isGameAction(entry) && entry.type !== "Resolve" && entry.type !== "SubmitSelection")
      this._game.loopHandler.reset();
    if (isGameAction(entry) && entry.type !== "SubmitSelection" && !this._game.hasPendingSelections)
      this._lastSettledLength = this._history.length;
    this._history.push(entry);
  }

  /** Holds a request entry until the request either opens a selection or completes. */
  deferEntry(entry: HistoricEntry): void {
    this._deferredEntries.push(entry);
  }

  /** Records every deferred request entry, in the order the requests started. */
  commitDeferredEntries(): void {
    for (const entry of this._deferredEntries) this.addToHistory(entry);
    this._deferredEntries = [];
  }

  /** Drops a deferred entry whose request failed before changing the game. */
  discardDeferredEntry(entry: HistoricEntry): void {
    this._deferredEntries = this._deferredEntries.filter((e) => e !== entry);
  }

  recordInitialGameState(game: Game): void {
    const params = game.gameParameters;
    if (params.customSets.length > 0)
      this.addToHistory({
        private: true,
        type: "CustomSets",
        sets: params.customSets.map((set) => ({ ...set, enabled: params.isCustomSetEnabled(set.id) })),
      });
    this.addToHistory({
      private: true,
      type: "GameParameters",
      gameParameters: game.gameParameters.toJson(),
    });
    for (const player of game.players) {
      this.addToHistory({
        private: true,
        type: "character",
        slug: player.character.slug,
        playerId: player.id,
      });
    }
  }

  saveDetailedState(): void {
    this._rollbackDetailedState = this._currentDetailedState;
    this._currentDetailedState = this._game.detailedStateJSON(this._game.players[0]!);
    this._lastUserRequestIndex = this._history.length - 1;
  }

  shouldSaveDetailedState(entry: HistoricEntry): boolean {
    return isGameAction(entry) && (entry.type !== "SubmitSelection" || this._lastUserRequestIndex === -1);
  }

  get lastEntry(): HistoricEntry | null {
    if (this._history.length === 0) return null;
    return this._history[this._history.length - 1]!;
  }

  /** Drops a trailing "randomSeed" entry, e.g. one left over from a replay reseed. */
  removeTrailingRandomSeed(): void {
    if (this._history.at(-1)?.type === "randomSeed") {
      this._history.pop();
    }
  }

  get history(): StackElementJson[] {
    return this._history.filter(isStackElementJson).slice(-20);
    // return this._history.filter((e) => !isPrivateData(e));
  }

  /**
   *
   * @param game is used to obtain the current game state for comparisons when reloading a game.
   * @returns History of the game, appended with the current game state to check the loader.
   */
  log(game: Game): HistoricEntry[] {
    const state: HistoricEntry = {
      private: true,
      type: "GameState",
      gameState: game.detailedStateJSON(game.players[0]!),
    };
    return [...this._history, state];
  }

  /**
   * Log meant to be loaded again. The loader replays answers from the log and cannot wait for new ones,
   * so a save taken while a selection is pending stops at the last point where none was.
   */
  saveLog(game: Game): HistoricEntry[] {
    return game.hasPendingSelections ? this.rollbackLog : this.log(game);
  }

  /** Issuer of the request a rollback would undo. */
  get lastUserRequestIssuer(): string | null {
    const entry = this._history[this._lastSettledLength];
    if (entry !== undefined && "issuer" in entry && entry.issuer !== undefined && !isStackElementJson(entry))
      return entry.issuer;
    return null;
  }
  /**
   * History before the last request recorded while no selection was pending, i.e. the cut used by saveLog:
   * the request is dropped with every answer and request made while its selections were open.
   * If no such request exists, returns the history up to Start while a selection is pending, else the entire history.
   */
  get rollbackLog(): HistoricEntry[] {
    if (this._lastSettledLength !== -1)
      return this._history.slice(0, this._lastSettledLength);
    // Pending since the start of the game (e.g. Eden's starting item): replaying up to Start asks again.
    if (this._game.hasPendingSelections)
      return this._history.slice(0, this._history.findIndex((entry) => entry.type === "Start") + 1);
    return this._history;
  }

  loadHistory(entries: HistoricEntry[]): void {
    this._history = entries;
  }

  appendToFile(filename: string, entry: HistoricEntry): void {
    fs.appendFileSync(
      filename,
      `${new Date().toISOString()} - ${this.historyId} - ${JSON.stringify(entry)}\n`,
      "utf8",
    );
  }
}
