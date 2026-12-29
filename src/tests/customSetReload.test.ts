import { describe, expect, it, mock } from "bun:test";
import sharp from "sharp";
import { archive, lootCard, manifest } from "./customSetFixtures";

// Reloading a game with custom cards (CUSTOM_CARDS_PLAN.md §2.4, M5): the log keeps the cards, a replay (load, rollback)
// rebuilds them, and a saved game finds its sets in the room, or is played with the save's cards, without images.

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
const { handleCustomSetRequest } = await import("@/network/customSetHttp");
const { roomCustomSets } = await import("@/network/customSets");
const { applyCustomSetRecords, customManifestHash } = await import("@/models/customSets");
const { Game } = await import("@/models/game");
const { GameParameters } = await import("@/models/gameParameters");
const { customSetPaths, validateCustomSetManifest } = await import("@/shared/customCards");
const helper = await import("@/utils/gameRequestHelpers");
const { loadGameFromLogs } = await import("@/utils/loadGameFromLogs");
type HistoricEntry = import("@/models/handlers/historyHandler").HistoricEntry;
type GameType = InstanceType<typeof Game>;

process.env.FRONT_API_KEY = "test-key";

const idle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); };

async function quietly<T>(run: () => Promise<T>): Promise<T> {
  const log = console.log; console.log = () => {};
  try { return await run(); } finally { console.log = log; }
}

const coinLoot = (id: string, extra: Record<string, unknown> = {}) => lootCard(id, { effectOutcome: ["Gain 3¢."], count: 6, ...extra });

/* A game with custom cards, replayed */

function records(manifests: ReturnType<typeof manifest>[], disabled: string[] = []) {
  return manifests.map((m) => {
    const read = validateCustomSetManifest(m);
    if (!read.success) throw new Error(JSON.stringify(read.issues));
    return { id: m.id, name: m.name, hash: "test", manifestHash: customManifestHash(read.manifest), manifest: read.manifest, enabled: !disabled.includes(m.id) };
  });
}

/** Starts a game as the server does, from parameters holding custom sets. */
async function startGame(manifests: ReturnType<typeof manifest>[], disabled: string[] = []): Promise<GameType> {
  const params = new GameParameters(() => {});
  applyCustomSetRecords(params, records(manifests, disabled));
  const game = new Game("custom-reload-seed", params);
  const players = ["A", "B"].map((id, i) => ({ issuer: id, character: "b2-isaac", user: `u-${id}`, team: i + 1 }));
  game.startOfGameSetup(players);
  game.addToHistory({ type: "Start", players, params: params.toJson() });
  void game.atGameStartDecisions();
  await idle();
  return game;
}

/** The current player plays a custom "Gain 3¢." loot card from their hand. */
async function playCustomLoot(game: GameType, slug: string): Promise<void> {
  const player = game.currentPlayer;
  while (!game.stack.isEmpty()) { await helper.executeResolveRequest(game, player); await idle(); }
  const card = game.decks.loot.cards.find((c) => c.slug === slug)!;
  helper.executeDebugLootRequest(game, { cards: [card.jsonAPI] }, player);
  // A loot card is played as its ↷ effect ("tap"), here with no target.
  await helper.executeActivateRequest(game, { type: "hand", index: player.hand.cards.indexOf(card), effectIndex: "tap", targetChoices: [] }, player);
  await idle();
  while (!game.stack.isEmpty()) { await helper.executeResolveRequest(game, player); await idle(); }
}

describe("A game with custom cards, replayed", () => {
  it("records its custom sets before its parameters, and only when it has some", async () => {
    const game = await startGame([manifest("reload01", [coinLoot("a")])]);
    const types = game.log.map((e) => e.type);
    expect(types.indexOf("CustomSets")).toBeGreaterThanOrEqual(0);
    expect(types.indexOf("CustomSets")).toBeLessThan(types.indexOf("GameParameters"));
    expect((await startGame([])).log.some((e) => e.type === "CustomSets")).toBe(false);
  });

  it("loads with the same cards, ids and state, after a custom card was played", async () => {
    const game = await startGame([manifest("reload02", [coinLoot("a")])]);
    const player = game.currentPlayer;
    const coins = player.coins;
    await playCustomLoot(game, "custom-reload02-a");
    expect(player.coins).toBe(coins + 3);
    // The replay checks the state it reaches against the one saved (GameState): it throws if they differ.
    const loaded = await quietly(() => loadGameFromLogs(game.saveLog));
    expect(loaded.entityHandler.getPlayerById(player.id).coins).toBe(player.coins);
    const ids = (g: GameType) => g.decks.loot.cards.filter((c) => c.slug === "custom-reload02-a").map((c) => c.globalId);
    expect(ids(loaded)).toEqual(ids(game));
    expect(loaded.gameParameters.customSets.map((s) => s.id)).toEqual(["reload02"]);
  });

  it("rolls back a game with custom cards", async () => {
    const game = await startGame([manifest("reload03", [coinLoot("a")])]);
    await playCustomLoot(game, "custom-reload03-a");
    const rolledBack = await quietly(() => loadGameFromLogs(game.getRollbackLog(game.players.find((p) => p !== game.currentPlayer)!)));
    expect(rolledBack.decks.loot.cards.some((c) => c.slug === "custom-reload03-a")).toBe(true);
    // Rolled back again, from the game that was rolled back: its log has the custom sets too.
    expect(rolledBack.log.some((e) => e.type === "CustomSets")).toBe(true);
  });

  it("keeps a set left out of the decks out of them", async () => {
    const game = await startGame([manifest("reload04", [coinLoot("a")]), manifest("reload05", [coinLoot("b")])], ["reload05"]);
    const loaded = await quietly(() => loadGameFromLogs(game.saveLog));
    const slugs = (g: GameType) => new Set([...g.decks.loot.cards, ...g.players.flatMap((p) => p.hand.cards)].map((c) => c.slug));
    expect(slugs(loaded).has("custom-reload04-a")).toBe(true);
    expect(slugs(loaded).has("custom-reload05-b")).toBe(false);
    expect(loaded.gameParameters.isCustomSetEnabled("reload05")).toBe(false);
  });
});

/* Loading a saved game in a room */

class FakeSocket {
  static counter = 0;
  id = `reload-sock-${++FakeSocket.counter}`;
  listeners = new Map<string, ((...args: any[]) => any)[]>();
  emitted: { event: string; args: any[] }[] = [];
  on(event: string, fn: (...args: any[]) => any) {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), fn]);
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
  call(event: string, ...args: any[]): Promise<any> {
    const list = this.listeners.get(event) ?? [];
    return new Promise((resolve) => list.forEach((fn) => fn(...args, resolve)));
  }
  lastRoom(): any {
    return this.emitted.filter((e) => e.event === "on:room:changed").at(-1)?.args[0];
  }
}

let roomCounter = 0;
/** A room with a host and a guest, named as given: a saved game loads only in a room with its players. */
async function makeRoom(names: [string, string]) {
  const host = new FakeSocket();
  enterIntroStep(host as any);
  expect((await host.call("createRoom", { name: names[0] })).status).toBe(200);
  const room = roomManager.findRoom(host.lastRoom().id)!;
  const guest = new FakeSocket();
  enterIntroStep(guest as any);
  expect((await guest.call("enterRoom", { type: "join", roomId: room.id, name: names[1] })).status).toBe(200);
  return { host, guest, room };
}

function upload(roomId: string, body: Uint8Array, socketId: string) {
  return handleCustomSetRequest(new Request(`http://server${customSetPaths.upload(roomId)}`, {
    method: "POST", body, headers: { "x-api-key": "test-key", "x-socket-id": socketId },
  })) as Promise<Response>;
}

async function get(path: string): Promise<Response> {
  return (await handleCustomSetRequest(new Request(`http://server${path}`)))!;
}

/** A game played in a room with a custom set, saved: its logs as a file holds them. */
async function savedGame(names: [string, string], set: ReturnType<typeof manifest>): Promise<string> {
  const { host, guest, room } = await makeRoom(names);
  expect((await upload(room.id, await archive(set), host.id)).status).toBe(200);
  for (const [socket, character] of [[host, "b2-isaac"], [guest, "b2-cain"]] as const) {
    const name = room.users.find((u) => u.socket.id === socket.id)!.instances[0]!.name;
    expect((await socket.call("selectCharacter", { name, character: { character, eternal: "random" } })).status).toBe(200);
  }
  expect((await host.call("start")).status).toBe(200);
  await idle();
  return JSON.stringify(room.game!.saveLog);
}

const players = (): [string, string] => { roomCounter++; return [`Rh${roomCounter}`, `Rg${roomCounter}`]; };

describe("Loading a saved game with custom cards", () => {
  it("asks first when the room doesn't have a set, then plays with the save's cards, without images", async () => {
    const names = players();
    const set = manifest("saved01", [coinLoot("a")]);
    const logs = await savedGame(names, set);
    const { host, room } = await makeRoom(names);

    const asked = await host.call("loadGame", logs);
    expect(asked).toMatchObject({ status: 409, missingCustomSets: [{ id: "saved01", name: "Set saved01" }] });
    expect(room.game).toBeUndefined();
    expect(roomCustomSets(room)).toEqual([]);

    expect((await quietly(() => host.call("loadGame", { logs, withoutImages: true }))).status).toBe(200);
    expect(room.game).toBeDefined();
    const [added] = roomCustomSets(room);
    expect(added).toMatchObject({ withoutImages: true, bytes: 0 });
    const summary = host.lastRoom().customSets[0];
    expect(summary).toMatchObject({ id: "saved01", withoutImages: true });
    // Its catalogue is served (names, texts, stats); no image is.
    const catalogue = await get(customSetPaths.catalogue(room.id, "saved01", summary.hash));
    expect(catalogue.status).toBe(200);
    expect(((await catalogue.json()) as { cards: { effectOutcome: string[] }[] }).cards[0]!.effectOutcome).toEqual(["Gain 3¢."]);
    expect((await get(customSetPaths.image(room.id, "saved01", summary.hash, "a", 256, "en"))).status).toBe(404);
    expect(room.game!.decks.loot.cards.some((c) => c.slug === "custom-saved01-a")).toBe(true);
  });

  it("uses the room's set, with its images, when it is the same: even exported again with other images", async () => {
    const names = players();
    const set = manifest("saved02", [coinLoot("a")]);
    const logs = await savedGame(names, set);
    const { host, room } = await makeRoom(names);
    const blue = new Uint8Array(await sharp({ create: { width: 962, height: 1312, channels: 3, background: { r: 20, g: 40, b: 200 } } }).png().toBuffer());
    expect((await upload(room.id, await archive(set, { "images/a/en.png": blue }), host.id)).status).toBe(200);
    expect((await quietly(() => host.call("loadGame", logs))).status).toBe(200);
    expect(roomCustomSets(room)[0]!.withoutImages).toBeUndefined();
    expect(roomCustomSets(room)[0]!.images.size).toBeGreaterThan(0);
  });

  it("counts another version of the set as missing, and plays the save's version in its place", async () => {
    const names = players();
    const logs = await savedGame(names, manifest("saved03", [coinLoot("a")]));
    const { host, room } = await makeRoom(names);
    expect((await upload(room.id, await archive(manifest("saved03", [coinLoot("a", { effectOutcome: ["Loot 1."] })])), host.id)).status).toBe(200);
    expect((await host.call("loadGame", logs)).status).toBe(409);
    expect((await quietly(() => host.call("loadGame", { logs, withoutImages: true }))).status).toBe(200);
    expect(roomCustomSets(room).map((s) => [s.manifest.id, s.withoutImages, s.manifest.cards[0]!.effectOutcome[0]])).toEqual([["saved03", true, "Gain 3¢."]]);
  });

  it("refuses a save whose custom set was edited into one that isn't valid", async () => {
    const names = players();
    const logs = JSON.parse(await savedGame(names, manifest("saved04", [coinLoot("a")]))) as HistoricEntry[];
    const entry = logs.find((e) => e.type === "CustomSets") as Extract<HistoricEntry, { type: "CustomSets" }>;
    (entry.sets[0]!.manifest.cards[0] as { type: string }).type = "bsoul";
    const { host, room } = await makeRoom(names);
    const response = await host.call("loadGame", { logs: JSON.stringify(logs), withoutImages: true });
    expect(response.status).toBe(400);
    expect(room.game).toBeUndefined();
    expect(roomCustomSets(room)).toEqual([]);
  });

  it("replays the checked copy of a hand-edited save, and refuses a set twice or a record that isn't one", async () => {
    const names = players();
    const saved = await savedGame(names, manifest("saved05", [coinLoot("a")]));
    const edited = (edit: (sets: unknown[]) => void): string => {
      const logs = JSON.parse(saved) as HistoricEntry[];
      edit((logs.find((e) => e.type === "CustomSets") as Extract<HistoricEntry, { type: "CustomSets" }>).sets as unknown[]);
      return JSON.stringify(logs);
    };
    for (const edit of [(sets: unknown[]) => sets.push(null), (sets: unknown[]) => sets.push(sets[0])]) {
      const { host, room } = await makeRoom(names);
      expect((await host.call("loadGame", { logs: edited(edit), withoutImages: true })).status).toBe(400);
      expect(room.game).toBeUndefined();
    }
    const { host, room } = await makeRoom(names);
    const logs = edited((sets) => Object.assign(sets[0] as object, { id: "another1", enabled: "no" }));
    expect((await quietly(() => host.call("loadGame", { logs, withoutImages: true }))).status).toBe(200);
    expect(room.game!.gameParameters.customSets.map((s) => s.id)).toEqual(["saved05"]);
    expect(room.game!.gameParameters.isCustomSetEnabled("saved05")).toBe(true);
  });

  it("loads a game without custom cards as before", async () => {
    const names = players();
    const { host, guest, room } = await makeRoom(names);
    for (const [socket, character] of [[host, "b2-isaac"], [guest, "b2-cain"]] as const) {
      const name = room.users.find((u) => u.socket.id === socket.id)!.instances[0]!.name;
      expect((await socket.call("selectCharacter", { name, character: { character, eternal: "random" } })).status).toBe(200);
    }
    expect((await host.call("start")).status).toBe(200);
    await idle();
    const logs = JSON.stringify(room.game!.saveLog);
    const other = await makeRoom(names);
    expect((await quietly(() => other.host.call("loadGame", logs))).status).toBe(200);
  });
});
