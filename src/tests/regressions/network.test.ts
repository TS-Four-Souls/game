import { describe, expect, it, mock } from "bun:test";
import fs from "fs";

// Keep the real sqlite DB untouched.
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
const { sendRoomChangedToAll, sendRoomChangedToSpectator } = await import("@/network/utils");
const { GameError } = await import("@/models/GameError");
const { toSerializedTranslation } = await import("@/utils/translation");

let socketCounter = 0;
const NO_CALLBACK = { status: "no-callback" } as const;
const NO_LISTENER = { status: "no-listener" } as const;

class FakeSocket {
  id = `sock-${++socketCounter}`;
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
    return true;
  }
  eventNames() {
    return [...this.listeners.keys()];
  }
  removeAllListeners(event: string) {
    this.listeners.delete(event);
    return this;
  }
  /** Sends a client event; resolves with the callback response (or a marker if none comes). */
  call(event: string, ...args: any[]): Promise<any> {
    const list = this.listeners.get(event);
    if (!list || list.length === 0) return Promise.resolve(NO_LISTENER);
    return new Promise((resolve) => {
      // Long enough for a loaded machine (the whole suite next to other runs): a fixed short wait made it flaky.
      const timer = setTimeout(() => resolve(NO_CALLBACK), 5000);
      for (const fn of list)
        fn(...args, (response: any) => {
          clearTimeout(timer);
          resolve(response);
        });
    });
  }
  lastRoom(): any {
    return this.emitted.filter((e) => e.event === "on:room:changed").at(-1)?.args[0];
  }
  assignedUserId(): string | null {
    return this.emitted.filter((e) => e.event === "on:user:assigned").at(-1)?.args[0] ?? null;
  }
}

const newClient = () => {
  const s = new FakeSocket();
  enterIntroStep(s as any);
  return s;
};

async function makeRoom(hostName: string, others: string[]) {
  const host = newClient();
  expect((await host.call("createRoom", { name: hostName })).status).toBe(200);
  const roomId = host.lastRoom().id as string;
  const clients = [host];
  for (const name of others) {
    const c = newClient();
    expect((await c.call("enterRoom", { type: "join", roomId, name })).status).toBe(200);
    clients.push(c);
  }
  return { roomId, room: roomManager.findRoom(roomId)!, host, clients };
}

/** Waits till cond() holds (polling), rather than a fixed time that a loaded machine may exceed. */
async function until(cond: () => boolean, ms = 10000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("until: timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

async function startGame(names: string[]) {
  const { roomId, room, host, clients } = await makeRoom(names[0]!, names.slice(1));
  const chars = ["b2-isaac", "b2-judas", "b2-cain", "b2-samson"];
  for (const [i, c] of clients.entries()) {
    const r = await c.call("selectCharacter", {
      name: names[i],
      character: { character: chars[i], eternal: "random" },
    });
    expect(r.status).toBe(200);
  }
  void host.call("start");
  await until(() => room.game !== undefined && !room.game.isResolvingStartOfGame);
  return { roomId, room, host, clients };
}

describe("lobby", () => {
  it("copies of two players with a common prefix get distinct names", async () => {
    const { room, host } = await makeRoom("Abcdefgh1", ["Abcdefgh2"]);
    expect((await host.call("makeCopyOfPlayer", { name: "Abcdefgh1" })).status).toBe(200);
    expect((await host.call("makeCopyOfPlayer", { name: "Abcdefgh2" })).status).toBe(200);
    const names = room.users.flatMap((u) => u.instances.map((i) => i.name));
    expect(new Set(names).size).toBe(names.length);
  });

  it("removing a copy then adding one does not produce duplicate names", async () => {
    const { room, host } = await makeRoom("Quinn", []);
    for (let i = 0; i < 2; i++) expect((await host.call("makeCopyOfPlayer", { name: "Quinn" })).status).toBe(200);
    expect((await host.call("kickFromRoom", { name: "Tainted Quinn" })).status).toBe(200);
    expect((await host.call("makeCopyOfPlayer", { name: "Quinn" })).status).toBe(200);
    const names = room.users.flatMap((u) => u.instances.map((i) => i.name));
    expect(new Set(names).size).toBe(names.length);
  });

  it("a copy never takes a name another user already chose", async () => {
    const { room, host, clients } = await makeRoom("Bob", ["Alice"]);
    await clients[1]!.call("setName", "Tainted_Bob");
    expect((await host.call("makeCopyOfPlayer", { name: "Bob" })).status).toBe(200);
    const names = room.users.flatMap((u) => u.instances.map((i) => i.name));
    expect(new Set(names).size).toBe(names.length);
  });

  it("setName answers its callback on success", async () => {
    const { clients } = await makeRoom("Carl", ["Dave"]);
    const r = await clients[1]!.call("setName", "Dave2");
    expect(r).not.toEqual(NO_CALLBACK);
    expect(r.status).toBe(200);
  });

  it("setName rejects names that createRoom/join would reject", async () => {
    const { clients } = await makeRoom("Erin", ["Fred"]);
    const r = await clients[1]!.call("setName", "<b>x</b> !!");
    expect(r.status).toBe(400);
  });

  it("the host cannot kick themselves", async () => {
    const { room, host } = await makeRoom("Gina", ["Hank"]);
    expect((await host.call("kickFromRoom", { name: "Gina" })).status).toBe(400);
    expect(room.users.length).toBe(2);
    expect(room.users.some((u) => u.isHost)).toBe(true);
  });
});

describe("in game", () => {
  it("loadGame with logs whose players differ from the room is refused and leaves the room usable", async () => {
    const g = await startGame(["Ivan", "Jill"]);
    g.room.params.setParameterByKey("allowCheatOptions", true);
    g.room.game!.gameParameters.setParameterByKey("allowCheatOptions", true);
    const saved = await g.host.call("saveGame");
    expect(saved.status).toBe(200);

    const { room, host } = await makeRoom("Kate", ["Liam"]);
    const r = await host.call("loadGame", saved.logs);
    expect(r.status).not.toBe(200);
    expect(room.game).toBeUndefined();
    const h2 = newClient();
    const rejoin = await h2.call("enterRoom", { type: "rejoin", roomId: room.id, userId: host.assignedUserId() });
    expect(rejoin.status).toBe(200);
  });

  for (const requests of [0, 3])
    it(`a saved game (saveGame's JSON text, ${requests} requests after the start) loads in a room with the same players into the same state`, async () => {
      const g = await startGame(["Olga", "Pete"]);
      g.room.game!.gameParameters.setParameterByKey("allowCheatOptions", true);
      // A few requests by the player whose turn it is (resolve their loot step, then end the turn), recorded in the logs.
      for (let i = 0; i < requests; i++) {
        const current = g.room.game!.currentPlayer.id === "Olga" ? g.clients[0]! : g.clients[1]!;
        await current.call(i < requests - 1 ? "resolve" : "endTurn");
        await g.room.game!.waitUntilSettled();
      }
      const saved = await g.host.call("saveGame");
      expect(saved.status).toBe(200);
      expect(typeof saved.logs).toBe("string");
      const recorded = (JSON.parse(saved.logs) as { type: string }[]).filter((e) => e.type === "Resolve" || e.type === "EndTurn");
      expect(recorded.length > 0).toBe(requests > 0);

      const { room, host } = await makeRoom("Olga", ["Pete"]);
      const r = await host.call("loadGame", saved.logs);
      expect(r.status).toBe(200);
      // Saved with nothing after the start, the load restarts the game without waiting for its start-of-game prompts.
      await until(() => room.game !== undefined && !room.game.isResolvingStartOfGame);
      await room.game!.waitUntilSettled();
      const view = (game: any, id: string) => {
        const state = JSON.parse(JSON.stringify(game.detailedStateJSON(game.entityHandler.getPlayerById(id))));
        delete state.animations;
        delete state.lastStackElementTimeStamp; // wall clock
        return state;
      };
      for (const id of ["Olga", "Pete"]) expect(view(room.game, id)).toEqual(view(g.room.game, id));
    });

  it("a saved game's logs hold no socket id: the server trusts a request by it (the host's upload, an admin's download)", async () => {
    const g = await startGame(["Uma", "Vic"]);
    g.room.game!.gameParameters.setParameterByKey("allowCheatOptions", true);
    const saved = await g.clients[1]!.call("saveGame");
    expect(saved.status).toBe(200);
    // Quoted: "sock-1" is also the start of "sock-12".
    for (const c of g.clients) {
      expect(saved.logs).not.toContain(`"${c.id}"`);
      expect(JSON.stringify(g.room.game!.log)).not.toContain(`"${c.id}"`); // what the room's log files hold (saveGameLogs)
    }
  });

  it("a loaded game groups its players by the room's users whatever the save says: an edited save can't let a player resolve for another user's", async () => {
    const g = await startGame(["Wes", "Xena"]);
    g.room.game!.gameParameters.setParameterByKey("allowCheatOptions", true);
    const saved = await g.host.call("saveGame");
    expect(saved.status).toBe(200);
    // Edited: both players of one user.
    const logs = (JSON.parse(saved.logs) as any[]).map((e) =>
      e.type === "Start" ? { ...e, players: e.players.map((p: any) => ({ ...p, user: "same" })) } : e,
    );

    const { room, clients } = await makeRoom("Wes", ["Xena"]);
    expect((await clients[0]!.call("loadGame", JSON.stringify(logs))).status).toBe(200);
    await until(() => room.game !== undefined && !room.game.isResolvingStartOfGame);
    await room.game!.waitUntilSettled();
    const game = room.game!;
    const size = game.stack.elements.length;
    expect(size > 0).toBe(true); // the loot step of the player whose turn it is
    const other = game.currentPlayer.id === "Wes" ? clients[1]! : clients[0]!;
    expect((await other.call("resolve")).status).not.toBe(200);
    expect(game.stack.elements.length).toBe(size);
  });

  it("a user's instances are one user's players in the game (they may resolve for each other), and still are once it is saved and loaded", async () => {
    const setUp = async () => {
      const { room, host, clients } = await makeRoom("Yves", ["Zoe"]);
      expect((await host.call("makeCopyOfPlayer", { name: "Yves" })).status).toBe(200);
      const copy = room.users[0]!.instances[1]!.name;
      const picks: [FakeSocket, string, string][] = [[host, "Yves", "b2-isaac"], [host, copy, "b2-judas"], [clients[1]!, "Zoe", "b2-cain"]];
      for (const [c, name, character] of picks)
        expect((await c.call("selectCharacter", { name, character: { character, eternal: "random" } })).status).toBe(200);
      return { room, host, copy };
    };
    const grouping = (game: any, copy: string) => {
      const user = (id: string) => game.entityHandler.getPlayerById(id).user;
      return { copy: user("Yves") === user(copy), other: user("Yves") === user("Zoe") };
    };

    const g = await setUp();
    void g.host.call("start");
    await until(() => g.room.game !== undefined && !g.room.game.isResolvingStartOfGame);
    expect(grouping(g.room.game, g.copy)).toEqual({ copy: true, other: false });
    g.room.game!.gameParameters.setParameterByKey("allowCheatOptions", true);
    const saved = await g.host.call("saveGame");
    expect(saved.status).toBe(200);

    const l = await setUp();
    expect(l.copy).toBe(g.copy);
    expect((await l.host.call("loadGame", saved.logs)).status).toBe(200);
    await until(() => l.room.game !== undefined && !l.room.game.isResolvingStartOfGame);
    expect(grouping(l.room.game, l.copy)).toEqual({ copy: true, other: false });
  });

  it("spectator view does not leak the viewed player's private top-of-treasure-deck peek", async () => {
    const { room } = await startGame(["Mia", "Nick"]);
    const nick = room.game!.entityHandler.getPlayerById("Nick");
    room.game!.entityHandler.addCanSeeTopOfTreasureDeck(nick, 1);
    const spec = new FakeSocket();
    sendRoomChangedToSpectator(room, { socket: spec as any, viewingName: "Nick" });
    const state = spec.lastRoom().game;
    expect(state.me.hand).toEqual([]);
    expect(state.treasure.firstCardTreasureDeck).toBeUndefined();
  });

  it("a spectator's view, built with the players' states (what they show alike built once), leaves the viewed player's state whole", async () => {
    const names = ["Cleo", "Dino"];
    const { room, clients } = await startGame(names);
    const dino = room.game!.entityHandler.getPlayerById("Dino");
    room.game!.entityHandler.addCanSeeTopOfTreasureDeck(dino, 1);
    const spec = new FakeSocket();
    room.spectators.push({ socket: spec as any, viewingName: "Dino" });
    try {
      sendRoomChangedToAll(room);
    } finally {
      room.spectators.pop();
    }
    const own = clients[names.indexOf("Dino")]!.lastRoom().game;
    const seen = spec.lastRoom().game;
    expect(own.me.hand.length).toBeGreaterThan(0);
    expect(own.treasure.firstCardTreasureDeck).toBeDefined();
    expect(seen.me.hand).toEqual([]);
    expect(seen.treasure.firstCardTreasureDeck).toBeUndefined();
    expect(seen.treasure.discard).toEqual(own.treasure.discard);
  });

  it("a request's changes reach each client as one state, sent once the request is done", async () => {
    const names = ["Enzo", "Faye"];
    const { room, clients } = await startGame(names);
    const game = room.game!;
    const current = clients[names.indexOf(game.currentPlayer.id)]!;
    for (let i = 0; i < 20 && !game.stack.isEmpty(); i++) expect((await current.call("resolve")).status).toBe(200);
    await new Promise((r) => setImmediate(r)); // the start's
    let dispatches = 0;
    const dispatch = game.dispatch.bind(game);
    game.dispatch = () => {
      dispatches++;
      dispatch();
    };
    const states = (c: FakeSocket) => c.emitted.filter((e) => e.event === "on:room:changed").length;
    const before = clients.map(states);
    expect((await current.call("endTurn")).status).toBe(200);
    await new Promise((r) => setImmediate(r));
    expect(dispatches).toBeGreaterThan(1);
    expect(clients.map((c, i) => states(c) - before[i]!)).toEqual([1, 1]);
    // The state sent is the game's once the request is done (the end of the turn to resolve).
    expect(game.stack.elements.length).toBeGreaterThan(0);
    for (const c of clients) expect(c.lastRoom().game.stack.length).toBe(game.stack.elements.length);
  });

  it("bug-report log anonymisation keeps JSON keys intact when a name prefixes them", async () => {
    // "t" is a legal name; `"t` also prefixes the JSON keys "type", "team", "targets"...
    const { roomId } = await startGame(["t", "Zed"]);
    const file = roomManager.saveGameLogs(roomId, true)!;
    const path = `db/bug-logs/${file}`;
    await until(() => {
      try {
        JSON.parse(fs.readFileSync(path, "utf8"));
        return true;
      } catch {
        return false;
      }
    });
    const text = fs.readFileSync(path, "utf8");
    fs.unlinkSync(path);
    const entries = JSON.parse(text) as any[];
    expect(entries.filter((e) => typeof e.type !== "string").length).toBe(0);
    expect(text).not.toContain('"Zed"');
  });

  it("a user's previous connection stops acting for them once they rejoin from a new one", async () => {
    const { room, roomId, host, clients } = await startGame(["Olga", "Pete"]);
    const oldPete = clients[1]!;
    const newPete = newClient();
    expect((await newPete.call("enterRoom", { type: "rejoin", roomId, userId: oldPete.assignedUserId() })).status).toBe(200);
    expect(oldPete.eventNames()).not.toContain("endTurn");
    expect(oldPete.eventNames()).not.toContain("leaveRoom");
    expect((await host.call("quitGame")).status).toBe(200);
    expect(room.game).toBeUndefined();
    // Before, the old connection kept the game handlers: every request threw a TypeError on the missing game.
    expect(await oldPete.call("endTurn")).toEqual(NO_LISTENER);
    expect(newPete.eventNames()).toContain("leaveRoom");
    expect(room.users.map((u) => u.socket)).toContain(newPete as any);
  });

  it("a resolve still waiting when the game is quit answers without a server error", async () => {
    const names = ["Rosa", "Saul"];
    const { room, clients } = await startGame(names);
    const game = room.game!;
    const current = clients[names.indexOf(game.currentPlayer.id)]!;
    // A resolution waiting for a selection (e.g. a target to choose).
    let release!: () => void;
    game.stack.isEmpty = () => false;
    game.actions.canResolve = () => true as any;
    game.assert.canResolveNow = () => true;
    game.actions.resolveStack = () => new Promise<void>((resolve) => (release = resolve)) as any;
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void errors.push(args);
    try {
      const pending = current.call("resolve");
      await until(() => release !== undefined);
      expect((await clients[1 - names.indexOf(game.currentPlayer.id)]!.call("quitGame")).status).toBe(200);
      release();
      expect((await pending).status).toBe(200);
    } finally {
      console.error = original;
    }
    expect(errors).toEqual([]);
  });

  it("a request sent while another one is still resolving runs after it, as the rollback replay runs them", async () => {
    // Found by the network fuzz: a declareAttack sent right after the answer that let a Resolve go on was applied
    // before the effect finished (its loot step pushed after the attack); the replay resolved first, then failed.
    const names = ["Tess", "Ugo"];
    const { room, clients } = await startGame(names);
    const game = room.game!;
    const current = clients[names.indexOf(game.currentPlayer.id)]!;
    const order: string[] = [];
    game.stack.isEmpty = () => false;
    game.actions.canResolve = () => true as any;
    game.assert.canResolveNow = () => true;
    game.actions.resolveStack = (async () => {
      for (let tick = 0; tick < 50; tick++) await Promise.resolve();
      order.push("resolved");
    }) as any;
    game.actions.declareAttack = (() => void order.push("declareAttack")) as any;
    const resolving = current.call("resolve");
    const attack = current.call("declareAttack");
    expect((await resolving).status).toBe(200);
    expect((await attack).status).toBe(200);
    expect(order).toEqual(["resolved", "declareAttack"]);
  });

  it("a request sent while another one waits for an answer is refused, the answer is still accepted", async () => {
    const names = ["Vera", "Wim"];
    const { room, clients } = await startGame(names);
    const game = room.game!;
    const current = clients[names.indexOf(game.currentPlayer.id)]!;
    const other = clients[1 - names.indexOf(game.currentPlayer.id)]!;
    const answered: unknown[] = [];
    game.stack.isEmpty = () => false;
    game.actions.canResolve = () => true as any;
    game.assert.canResolveNow = () => true;
    game.actions.resolveStack = (async () => {
      answered.push(...(await game.select(game.currentPlayer, 1, 1, [1, 2], { key: "pending.coinGift" } as any, "coinGift")).selected);
    }) as any;
    const resolving = current.call("resolve");
    await until(() => game.pendingMultipleSelections.size > 0);
    const refused = await other.call("declarePurchase");
    expect(refused.status).toBe(400);
    expect(refused.error).toEqual(toSerializedTranslation("error.pendingSelectionNeedsResolution"));
    const [requestId] = [...game.pendingMultipleSelections.keys()];
    expect((await current.call("submitSelection", { requestId, selections: [{ type: "number", payload: 2 }] })).status).toBe(200);
    expect((await resolving).status).toBe(200);
    expect(answered).toEqual([2]);
  });

  it("a rollback sent right after an answer cuts the logs once the next prompt is open", async () => {
    // Found by the network fuzz (mini-draft): the rollback came between an answer and the prompt it let open next;
    // the logs had the answer but nothing was pending, so the replay waited for an answer the logs did not have.
    const names = ["Xan", "Yves"];
    const { room, clients } = await startGame(names);
    const game = room.game!;
    const current = clients[names.indexOf(game.currentPlayer.id)]!;
    game.stack.isEmpty = () => false;
    game.actions.canResolve = () => true as any;
    game.assert.canResolveNow = () => true;
    game.actions.resolveStack = (async () => {
      for (let pick = 0; pick < 2; pick++) {
        await game.select(game.currentPlayer, 1, 1, [1, 2], { key: "pending.coinGift" } as any, "coinGift");
        for (let tick = 0; tick < 10; tick++) await Promise.resolve();
      }
    }) as any;
    const pendingWhenCut: boolean[] = [];
    game.getRollbackLog = () => {
      pendingWhenCut.push(game.hasPendingSelections);
      throw new GameError("stop here", toSerializedTranslation("error.cheatOptionsNotAllowed"));
    };
    const resolving = current.call("resolve");
    await until(() => game.pendingMultipleSelections.size > 0);
    const [requestId] = [...game.pendingMultipleSelections.keys()];
    const answer = current.call("submitSelection", { requestId, selections: [{ type: "number", payload: 1 }] });
    const rollback = current.call("rollback");
    expect((await answer).status).toBe(200);
    expect((await rollback).status).toBe(400);
    expect(pendingWhenCut).toEqual([true]);
    const [second] = [...game.pendingMultipleSelections.keys()];
    await current.call("submitSelection", { requestId: second, selections: [{ type: "number", payload: 2 }] });
    expect((await resolving).status).toBe(200);
  });

  it("loadGame and loadGameParameters refuse malformed files without a server error", async () => {
    const { room, host } = await makeRoom("Quin", []);
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      if (!args.some((a) => a instanceof GameError)) errors.push(args);
    };
    try {
      for (const payload of ["not json", "{}", "null", "3"]) expect((await host.call("loadGame", payload)).status).toBe(400);
      expect((await host.call("loadGameParameters", "not json")).status).toBe(400);
      expect((await host.call("loadGameParameters", "[1]")).status).toBe(400);
      const soulsToWin = room.params.nbSoulsToWin.value;
      const r = await host.call(
        "loadGameParameters",
        JSON.stringify({ _deckMode: { value: 1 }, nbSoulsToWin: null, maxHandSize: 3, decksConfig: { loot: { cards: 5 } } }),
      );
      expect(r.status).toBe(200);
      expect(room.params.nbSoulsToWin.value).toBe(soulsToWin);
    } finally {
      console.error = original;
    }
    expect(errors).toEqual([]);
  });

  it("saveGame is refused when cheat options are off", async () => {
    const { room, clients } = await makeRoom("Rita", ["Sam"]);
    room.params.setParameterByKey("allowCheatOptions", false);
    const chars = ["b2-isaac", "b2-judas"];
    for (const [i, c] of clients.entries())
      await c.call("selectCharacter", { name: ["Rita", "Sam"][i], character: { character: chars[i], eternal: "random" } });
    void clients[0]!.call("start");
    await until(() => room.game !== undefined && !room.game.isResolvingStartOfGame);
    expect(room.game!.gameParameters.allowCheatOptions.value).toBe(false);
    const res = await clients[1]!.call("saveGame");
    expect(res.status).not.toBe(200);
    expect(res.logs).toBeUndefined();
  });
});

describe("Room IDs", () => {
  it("are 6 uppercase letters or digits, and an ID in use is never given again", async () => {
    const { generateRoomId } = await import("@/utils/random");
    for (let i = 0; i < 200; i++) expect(generateRoomId()).toMatch(/^[A-Z0-9]{6}$/);
    const taken = new Set<string>();
    const first = generateRoomId();
    taken.add(first);
    const originalRandom = Math.random;
    let calls = 0;
    // The first draw repeats the ID in use, the next one differs.
    const sequence = [...first].map(c => ("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".indexOf(c) + 0.5) / 36);
    Math.random = () => (calls < 6 ? sequence[calls++]! : (calls++, 0));
    try {
      const id = generateRoomId(x => taken.has(x));
      expect(id).not.toBe(first);
      expect(calls).toBe(12);
    } finally {
      Math.random = originalRandom;
    }
  });
});
