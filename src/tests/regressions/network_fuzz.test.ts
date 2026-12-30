/**
 * Network fuzz (opt-in): random clients drive the socket endpoints (lobby, game, cheats, reconnects).
 * Fails when an endpoint logs an error that is not a GameError, when a rollback fails to replay the live game,
 * or when a promise rejection is left unhandled. A session replays from its seed (game seeds and Math.random follow it).
 *
 *   FUZZ_NET=n          number of sessions (the test is skipped when unset)
 *   FUZZ_OFFSET=k       first seed
 *   FUZZ_STEPS=s        client events per session (default 300)
 *   FUZZ_NET_BOTS=p     probability that an in-game client plays a bot-chosen action (default 0.5)
 *   FUZZ_NET_MEM=1      logs the heap every 10 sessions and the responses by event and status
 *   FUZZ_NET_DEBUG=1    logs refused resolves and selections
 *   FUZZ_NET_DUMP=dir   writes the logs of each rollback that fails to replay there
 *   FUZZ_NET_REPLAY=k   every k client events, replays the logs of the room's game (as a save) and compares the state
 */
import { describe, expect, it, mock } from "bun:test";
import { shuffle } from "@/utils/auxiliary";

mock.module("@/utils/db", () => ({
  insertReport: () => {},
  updateReportStatus: () => {},
  getAdminMessages: () => [],
  getAdminMessageById: () => null,
  updateReportReply: () => {},
  insertGameRecord: () => {},
  getOpenGameRecord: () => null,
  recordGameEndReached: () => {},
  finalizeGameRecord: () => {},
  getHourlyGameStats: () => [],
}));

const { enterIntroStep } = await import("@/network/introStep");
const { roomManager } = await import("@/network/roomManager");
const { GameError } = await import("@/models/GameError");
const { Bot, ActionType } = await import("@/models/bots");
const { TargetBuilder } = await import("@/models/targetBuilder");

// FUZZ_NET_DUMP=dir: when a rollback fails to replay, writes its logs (and the whole live log) there.
let lastRollback: unknown = null;
if (process.env.FUZZ_NET_DUMP) {
  const { Game } = await import("@/models/game");
  const getRollbackLog = Game.prototype.getRollbackLog;
  Game.prototype.getRollbackLog = function (this: InstanceType<typeof Game>, player) {
    const logs = getRollbackLog.call(this, player);
    lastRollback = { rollbackLog: structuredClone(logs), fullLog: structuredClone(this.saveLog) };
    return logs;
  };
}

const SESSIONS = Number(process.env.FUZZ_NET ?? 0);
const REPLAY_EVERY = Number(process.env.FUZZ_NET_REPLAY ?? 0);
const { loadGameFromLogs } = await import("@/utils/loadGameFromLogs");
const { jsonLosses } = await import("../loadGame/jsonLoss");

/** FUZZ_NET_REPLAY: a save of the live game, loaded again, must reach the same state (loadGameFromLogs compares it). */
async function checkReplay(game: any, problems: string[], seed: number): Promise<void> {
  try {
    await game.waitUntilSettled();
  } catch {
    return;
  }
  if (game.hasPendingSelections) return; // the save would stop before the open request: rollbacks check that cut
  // As saveGame sends it (JSON text) and loadGame reads it back.
  const losses = jsonLosses(game.saveLog);
  if (losses.length > 0) problems.push(`seed ${seed}: SAVE NOT JSON-SAFE ${losses.join(" ; ")}`);
  let logs;
  try {
    logs = JSON.parse(JSON.stringify(game.saveLog, null, 2));
  } catch (error: any) {
    problems.push(`seed ${seed}: SAVE FAILED ${String(error?.message)}`);
    return;
  }
  try {
    await loadGameFromLogs(logs);
    STATS.set("replay:ok", (STATS.get("replay:ok") ?? 0) + 1);
  } catch (error: any) {
    problems.push(`seed ${seed}: REPLAY OF A SAVE FAILED ${String(error?.message).slice(0, 1500)}`);
    if (process.env.FUZZ_NET_DUMP)
      await Bun.write(`${process.env.FUZZ_NET_DUMP}/save-${seed}-${Date.now()}.json`, JSON.stringify({ rollbackLog: logs, fullLog: logs }, null, 1));
  }
}
const OFFSET = Number(process.env.FUZZ_OFFSET ?? 0);
const STEPS = Number(process.env.FUZZ_STEPS ?? 300);

const mulberry = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

let socketCounter = 0;
const NO_CALLBACK = { status: "no-callback" } as const;

class FakeSocket {
  id = `fuzz-sock-${++socketCounter}`;
  listeners = new Map<string, ((...args: any[]) => any)[]>();
  emitted: { event: string; args: any[] }[] = [];
  on(event: string, fn: (...args: any[]) => any) {
    const list = this.listeners.get(event) ?? [];
    list.push(fn);
    this.listeners.set(event, list);
    return this;
  }
  emit(event: string, ...args: any[]) {
    this.emitted.push({ event, args });
    if (this.emitted.length > 200) this.emitted.splice(0, 100);
    return true;
  }
  eventNames() {
    return [...this.listeners.keys()];
  }
  removeAllListeners(event: string) {
    this.listeners.delete(event);
    return this;
  }
  call(event: string, ...args: any[]): Promise<any> {
    const list = this.listeners.get(event);
    if (!list || list.length === 0) return Promise.resolve({ status: "no-listener" });
    // No answer after a few event-loop turns (not a delay: a session must replay the same under any load): the
    // request waits (e.g. for a selection), the client goes on.
    return new Promise((resolve) => {
      let answered = false;
      let turns = 0;
      const wait = () => {
        if (answered) return;
        if (++turns > 20) return resolve(NO_CALLBACK);
        setImmediate(wait);
      };
      for (const fn of list)
        fn(...args, (response: any) => {
          answered = true;
          resolve(response);
        });
      setImmediate(wait);
    });
  }
  lastRoom(): any {
    return this.emitted.filter((e) => e.event === "on:room:changed").at(-1)?.args[0];
  }
  assignedUserId(): string | null {
    return this.emitted.filter((e) => e.event === "on:user:assigned").at(-1)?.args[0] ?? null;
  }
}

type Client = { socket: FakeSocket; name: string; userId: string | null; connected: boolean };

const NUMBER_PARAMS = [
  "nbSoulsToWin", "resolveCooldown", "nbItemsInShop", "nbEncounters", "mulliganCharacterNbOptions",
  "deathPenaltyCoins", "deathPenaltyItem", "deathPenaltyLoot", "treasuresOnStart", "lootOnStart",
  "coinsOnStart", "shopPrice", "maxHandSize", "lootPlayPerTurn",
];
const BOOLEAN_PARAMS = [
  "miniDraft", "useRCards", "useBOXCards", "useRWZCards", "mulliganCharacterReroll", "allowCoinDonation",
  "playWithBonusSouls", "playWithRooms", "nbPlayerCardRestriction", "allowCheatOptions",
];
/** Responses by event and status, printed with FUZZ_NET_MEM to check what the sessions reach. */
const STATS = new Map<string, number>();
const GAME_EVENTS = ["resolve", "endTurn", "declareAttack", "attackRoll", "attackMonster", "declarePurchase", "purchase", "cancelPurchase", "activate"];
const LEAVING = new Set(["leaveRoom", "quitGame", "kickFromRoom"]);
const NO_PAYLOAD = new Set([
  "attackRoll", "cancelPurchase", "debugGainTreasureTop", "debugListAvailableDices", "debugListCardsICanRemove",
  "debugListLoot", "debugListMonsterDeck", "debugListRooms", "debugListTreasure", "debugLootTop", "declareAttack",
  "declarePurchase", "endTurn", "leaveRoom", "quitGame", "resetGameParameters", "resolve", "rollback", "saveGame", "start",
]);
const CHARACTERS = ["b2-isaac", "b2-judas", "b2-cain", "b2-samson", "b2-maggy", "b2-eve", "random"];

/** Finds the pending selections offered to a client in its last room state. */
const findPendingSelections = (value: any, found: any[] = [], depth = 0): any[] => {
  if (!value || typeof value !== "object" || depth > 8) return found;
  if (typeof value.requestId === "number" && Array.isArray(value.options)) found.push(value);
  for (const key of Object.keys(value)) findPendingSelections(value[key], found, depth + 1);
  return found;
};

/** Card identifiers visible in a room state. */
const findCards = (value: any, found: any[] = [], depth = 0): any[] => {
  if (!value || typeof value !== "object" || depth > 10 || found.length > 300) return found;
  if (typeof value.globalId === "number" && typeof value.slug === "string") found.push(value);
  for (const key of Object.keys(value)) findCards(value[key], found, depth + 1);
  return found;
};

const originalLogForDebug = console.log;
const BOT_RATE = Number(process.env.FUZZ_NET_BOTS ?? 0.5);

/** Sends one of the playable actions of the client's active player (the bots' choices) as its socket event. */
async function sendBotAction(game: any, user: any, s: FakeSocket, rng: () => number, pick: <T>(a: T[]) => T): Promise<string | null> {
  const name = user?.instances?.find((i: any) => i.isActive)?.name;
  const me = name ? game.players.find((p: any) => p.id === name) : undefined;
  if (!me) return null;
  let actions: any[];
  try {
    actions = new Bot(game, me).playableActions;
  } catch {
    return null;
  }
  if (actions.length === 0) return null;
  const action = pick(actions);
  switch (action.type) {
    case ActionType.RESOLVE_STACK: { const res = await s.call("resolve"); if (process.env.FUZZ_NET_DEBUG && res?.status !== 200) originalLogForDebug("RESOLVE", JSON.stringify(res).slice(0, 200)); return "resolve"; }
    case ActionType.END_TURN: await s.call("endTurn"); return "endTurn";
    case ActionType.DECLARE_ATTACK: await s.call("declareAttack"); return "declareAttack";
    case ActionType.ROLL: await s.call("attackRoll"); return "attackRoll";
    case ActionType.DECLARE_PURCHASE: await s.call("declarePurchase"); return "declarePurchase";
    case ActionType.CANCEL_PURCHASE: await s.call("cancelPurchase"); return "cancelPurchase";
    case ActionType.PURCHASE:
      await s.call("purchase", { index: rng() < 0.2 ? "top" : Math.floor(rng() * game.shop._slots.length) });
      return "purchase";
    case ActionType.ATTACK: {
      const target = action._target;
      await s.call("attackMonster", target === "topDeck"
        ? { card: "top", toCoverIndex: Math.floor(rng() * game.encounters.slots.length) }
        : { card: target.card.jsonAPI });
      return "attackMonster";
    }
    case ActionType.PLAY_LOOT:
    case ActionType.USE_ITEM: {
      const where = action.type === ActionType.PLAY_LOOT ? "hand" : "inPlay";
      const card = where === "hand" ? me.hand.cards[action._index] : action.item;
      if (!card) return null;
      const targets = TargetBuilder.buildRandomValidTargets(game, me, card, where);
      if (typeof targets === "string") return null;
      const index = where === "hand" ? action._index : me.inPlay.indexOf(card);
      await s.call("activate", { type: where, index, effectIndex: targets.index, targetChoices: TargetBuilder.convertToSelectionItems(targets.targets) });
      return where === "hand" ? "playLoot" : "useItem";
    }
    default: return null;
  }
}

const garbage = (rng: () => number): any => {
  const options = [undefined, null, 0, -1, 1e9, NaN, "", "x".repeat(500), [], {}, { name: 1 }, [null], true];
  return options[Math.floor(rng() * options.length)];
};

async function runSession(seed: number, problems: string[]) {
  const rng = mulberry(seed * 7919 + 13);
  const pick = <T>(array: T[]): T => array[Math.floor(rng() * array.length)]!;
  const clients: Client[] = [];
  let roomId: string | null = null;
  const roomsBefore = new Set(((roomManager as any).rooms as Map<string, unknown>).keys());

  const connect = (name: string): Client => {
    const socket = new FakeSocket();
    enterIntroStep(socket as any);
    const client = { socket, name, userId: null, connected: true };
    clients.push(client);
    return client;
  };
  const disconnect = (client: Client) => {
    client.connected = false;
    roomManager.removeSpectator(client.socket as any);
    client.socket.listeners.clear();
  };

  const host = connect(`Host${seed}`);
  const created = await host.socket.call("createRoom", { name: host.name });
  if (created.status !== 200) throw new Error(`createRoom failed: ${JSON.stringify(created)}`);
  roomId = host.socket.lastRoom()?.id ?? null;
  host.userId = host.socket.assignedUserId();
  const nbOthers = Math.floor(rng() * 4);
  for (let i = 0; i < nbOthers; i++) {
    const c = connect(`P${seed}x${i}`);
    await c.socket.call("enterRoom", { type: "join", roomId, name: c.name });
    c.userId = c.socket.assignedUserId();
  }
  if (rng() < 0.5) await host.socket.call("setGameParameter", { parameter: "allowCheatOptions", value: true });

  for (let step = 0; step < STEPS; step++) {
    const live = clients.filter((c) => c.connected);
    const room = roomId ? roomManager.findRoom(roomId) : undefined;
    if (REPLAY_EVERY > 0 && step % REPLAY_EVERY === REPLAY_EVERY - 1 && room?.game?.isStarted)
      await checkReplay(room.game, problems, seed);
    const roll = rng();
    // Reconnects and new clients.
    if (roll < 0.03 && live.length > 0) {
      disconnect(pick(live));
      continue;
    }
    if (roll < 0.07) {
      const old = pick(clients);
      const c = connect(old.name);
      c.userId = old.userId;
      const r = rng();
      if (r < 0.6 && old.userId) await c.socket.call("enterRoom", { type: "rejoin", roomId, userId: old.userId });
      else if (r < 0.8) await c.socket.call("enterRoom", { type: "spectate", roomId });
      else if (r < 0.9) await c.socket.call("enterRoom", { type: "join", roomId, name: `N${seed}x${step}` });
      else await c.socket.call("createRoom", { name: `R${seed}x${step}` });
      c.userId = c.socket.assignedUserId() ?? c.userId;
      continue;
    }
    if (live.length === 0) break;
    const client = pick(live);
    const s = client.socket;
    const lastRoom = s.lastRoom();
    const names: string[] = (lastRoom?.users ?? lastRoom?.players ?? [])
      .flatMap((u: any) => (u.instances ?? [u]).map((i: any) => i?.name))
      .filter((n: any) => typeof n === "string");
    const someName = () => (names.length > 0 && rng() < 0.9 ? pick(names) : client.name);

    // Answers a pending selection with a random valid-sized choice.
    const pending = findPendingSelections(lastRoom);
    if (pending.length > 0 && rng() < 0.9 && s.eventNames().includes("submitSelection")) {
      const p = pick(pending);
      const count = Math.max(0, Math.min(p.options.length, (p.min ?? 0) + Math.floor(rng() * ((p.max ?? 1) - (p.min ?? 0) + 1))));
      const shuffled = [...p.options];
      shuffle(rng, shuffled); // not a sort with a random comparator: its order is up to the JS engine (and its JIT)
      { const sel = { requestId: rng() < 0.95 ? p.requestId : p.requestId + 1, selections: shuffled.slice(0, count) }; const res = await s.call("submitSelection", sel); if (process.env.FUZZ_NET_DEBUG && res?.status !== 200) originalLogForDebug(JSON.stringify(res).slice(0, 300), JSON.stringify(sel).slice(0, 300), JSON.stringify(p).slice(0, 400)); }
      continue;
    }

    // FUZZ_NET_BOTS (probability): in a game, a playable action of the client's player, as a bot would choose it.
    if (room?.game && rng() < BOT_RATE && s.eventNames().includes("endTurn")) {
      const sent = await sendBotAction(room.game, room.users.find((u) => u.socket === (s as any)), s, rng, pick);
      if (sent) {
        STATS.set(`bot:${sent}`, (STATS.get(`bot:${sent}`) ?? 0) + 1);
        if (rng() < 0.3) await new Promise((r) => setImmediate(r));
        continue;
      }
    }

    const events = s.eventNames().filter((e) => e !== "disconnect" && !e.startsWith("admin") && e !== "contact");
    if (events.length === 0) continue;
    // Leaving ends what the session can reach: make it rarer, and favour playing once in a game.
    const playing = GAME_EVENTS.filter((e) => events.includes(e));
    let event = playing.length > 0 && rng() < 0.6 ? pick(playing) : pick(events);
    if (LEAVING.has(event) && rng() < 0.8) event = pick(events.filter((e) => !LEAVING.has(e)).concat(event));
    if (event === "createRoom" && rng() < 0.9) continue;
    const cards = () => findCards(lastRoom);
    const someCard = () => {
      const all = cards();
      return all.length > 0 ? pick(all) : { nameKey: { key: "x" }, slug: "x", globalId: Math.floor(rng() * 500), orientation: "portrait" };
    };
    let payload: any;
    switch (event) {
      case "createRoom": payload = { name: `C${seed}x${step}` }; break;
      case "enterRoom": payload = { type: "join", roomId, name: `J${seed}x${step}` }; break;
      case "setName": payload = rng() < 0.5 ? `Nm${seed}x${step}` : someName(); break;
      case "setTeam": payload = { name: someName(), team: 1 + Math.floor(rng() * 4) }; break;
      case "selectCharacter": payload = { name: someName(), character: { character: pick(CHARACTERS), eternal: "random" } }; break;
      case "kickFromRoom":
      case "makeCopyOfPlayer":
      case "switchToCopy": payload = { name: someName() }; break;
      case "setJoinPermission": payload = rng() < 0.5; break;
      case "setGameParameter":
        payload = rng() < 0.6
          ? { parameter: pick(NUMBER_PARAMS), value: Math.floor(rng() * 12) - 1 }
          : { parameter: pick(BOOLEAN_PARAMS), value: rng() < 0.5 };
        break;
      case "loadGame":
      case "loadGameParameters": payload = rng() < 0.5 ? "{}" : "not json"; break;
      case "purchase": payload = { index: rng() < 0.3 ? "top" : Math.floor(rng() * 4) - 1 }; break;
      case "attackMonster": payload = rng() < 0.3 ? { card: "top", toCoverIndex: Math.floor(rng() * 4) - 1 } : { card: someCard() }; break;
      case "activate":
      case "activateWithID":
        payload = { type: pick(["hand", "topLootCard", "inPlay", "character", "room"]), index: Math.floor(rng() * 5) - 1, effectIndex: Math.floor(rng() * 3), targetChoices: [] };
        break;
      case "giveCoins": payload = { target: someName(), coins: 1 + Math.floor(rng() * 3) }; break;
      case "emote": payload = { emote: "gamble" }; break;
      case "insertStackElementBefore": payload = { elementToMoveStackId: Math.floor(rng() * 10), targetStackId: rng() < 0.3 ? "start" : Math.floor(rng() * 10) }; break;
      case "debugGainCoins": payload = { coins: Math.floor(rng() * 20) - 5 }; break;
      case "debugLoot":
      case "debugGainTreasure":
      case "debugRemoveCards": payload = { cards: [someCard()] }; break;
      case "debugPutMonsterCardInSlot": payload = { card: someCard(), toCover: rng() < 0.3 ? "top" : someCard() }; break;
      case "debugPutRoom": payload = { card: someCard(), toCover: someCard() }; break;
      case "debugChangeDiceResult": payload = { dice: { value: 1 }, value: 1 + Math.floor(rng() * 6) }; break;
      default: payload = {};
    }
    if (rng() < 0.05) payload = garbage(rng);
    const response = NO_PAYLOAD.has(event) ? await s.call(event) : await s.call(event, payload);
    const key = `${event}:${response?.status}`;
    STATS.set(key, (STATS.get(key) ?? 0) + 1);
    if (event === "createRoom" || event === "enterRoom") client.userId = s.assignedUserId() ?? client.userId;
    // Lets game timers (resolve cooldown, loot step) progress.
    if (room?.game && rng() < 0.2) await new Promise((r) => setImmediate(r));
  }

  // Everyone leaves: rooms should not keep a running game forever.
  for (const c of clients.filter((c) => c.connected)) {
    await c.socket.call("quitGame");
    await c.socket.call("leaveRoom");
    disconnect(c);
  }
  // Rooms of disconnected users stay until the inactivity prune (hours): drop this session's rooms.
  const rooms: Map<string, unknown> = (roomManager as any).rooms;
  for (const id of [...rooms.keys()]) if (!roomsBefore.has(id)) rooms.delete(id);
  void problems;
}

describe.skipIf(SESSIONS === 0)("network fuzz", () => {
  it(`${SESSIONS} sessions from seed ${OFFSET}`, async () => {
    const problems: string[] = [];
    const originalError = console.error;
    const originalLog = console.log;
    let currentSeed = OFFSET;
    console.error = (...args: any[]) => {
      const error = args.find((a) => a instanceof Error);
      // A rollback replays recorded requests: even a GameError there means the replay diverged from the live game.
      if (error instanceof GameError && args[0] !== "Rollback failed while loading logs:") return;
      if (args[0] === "Rollback failed while loading logs:" && process.env.FUZZ_NET_DUMP && lastRollback) {
        const file = `${process.env.FUZZ_NET_DUMP}/rollback-${currentSeed}-${Date.now()}.json`;
        void Bun.write(file, JSON.stringify(lastRollback, null, 1));
        originalLogForDebug(`rollback logs written to ${file}`);
      }
      const text = args.map((a) => (a instanceof Error ? `${a.message}\n${a.stack}` : typeof a === "string" ? a : JSON.stringify(a)?.slice(0, 300))).join(" ");
      problems.push(`seed ${currentSeed}: ${text}`);
    };
    const onRejection = (reason: any) => problems.push(`seed ${currentSeed}: UNHANDLED ${reason?.stack ?? reason}`);
    process.on("unhandledRejection", onRejection);
    try {
      for (let i = 0; i < SESSIONS; i++) {
        currentSeed = OFFSET + i;
        // Game seeds (crypto.randomUUID) and Math.random follow the session seed, so a failing seed replays
        // (up to the client-side timeouts). The counter keeps ids unique across sessions.
        const sessionRandom = mulberry(currentSeed * 104729 + 7);
        const originalRandom = Math.random;
        const originalUuid = crypto.randomUUID;
        let uuidCount = 0;
        Math.random = sessionRandom;
        crypto.randomUUID = () => {
          const hex = (n: number) => Math.floor(sessionRandom() * 16 ** n).toString(16).padStart(n, "0");
          return `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${(currentSeed * 65536 + uuidCount++).toString(16).padStart(12, "0").slice(-12)}` as `${string}-${string}-${string}-${string}-${string}`;
        };
        try {
          await runSession(currentSeed, problems);
          if (process.env.FUZZ_NET_MEM && i % 10 === 9) {
            Bun.gc(true);
            originalLog(`after ${i + 1} sessions: heap ${Math.round(process.memoryUsage().heapUsed / 1e6)} MB, rss ${Math.round(process.memoryUsage().rss / 1e6)} MB`);
          }
        } catch (error: any) {
          problems.push(`seed ${currentSeed}: THROWN ${error?.stack ?? error}`);
        } finally {
          Math.random = originalRandom;
          crypto.randomUUID = originalUuid;
        }
      }
      await new Promise((r) => setTimeout(r, 50));
    } finally {
      console.error = originalError;
      process.off("unhandledRejection", onRejection);
    }
    if (process.env.FUZZ_NET_MEM) originalLog([...STATS].sort().map(([k, v]) => `${k}=${v}`).join(" "));
    const unique = [...new Map(problems.map((p) => [p.replace(/^seed \d+: /, "").split("\n").slice(0, 3).join("\n"), p])).values()];
    for (const p of unique.slice(0, 20)) originalError(p.slice(0, 3000));
    expect(unique.length).toBe(0);
  }, 3_600_000);
});
