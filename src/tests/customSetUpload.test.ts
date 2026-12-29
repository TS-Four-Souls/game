import { describe, expect, it, mock } from "bun:test";
import { archive, cardImage, characterCards, lootCard, manifest } from "./customSetFixtures";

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
const { addCustomSetToRoom, customSetMemory, removeCustomSetFromRoom, roomCustomSets, setRoomCustomSetEnabled } = await import("@/network/customSets");
const { readCustomSetArchive } = await import("@/shared/customSetArchive");
const { convertCardImage } = await import("@/models/customSetImages");
const { Game } = await import("@/models/game");
const { customSetPaths } = await import("@/shared/customCards");
const { englishIssues, strictEnglish } = await import("@/utils/englishMessages");

process.env.FRONT_API_KEY = "test-key";

let socketCounter = 0;
class FakeSocket {
  id = `custom-sock-${++socketCounter}`;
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
async function makeRoom() {
  const host = new FakeSocket();
  enterIntroStep(host as any);
  expect((await host.call("createRoom", { name: `Host${++roomCounter}` })).status).toBe(200);
  const room = roomManager.findRoom(host.lastRoom().id)!;
  const guest = new FakeSocket();
  enterIntroStep(guest as any);
  expect((await guest.call("enterRoom", { type: "join", roomId: room.id, name: `Guest${roomCounter}` })).status).toBe(200);
  return { host, guest, room };
}

function post(roomId: string, body: Uint8Array, socketId: string, apiKey = "test-key") {
  return handleCustomSetRequest(
    new Request(`http://server${customSetPaths.upload(roomId)}`, {
      method: "POST",
      body,
      headers: { "x-api-key": apiKey, "x-socket-id": socketId },
    }),
  ) as Promise<Response>;
}

async function get(path: string): Promise<Response> {
  return (await handleCustomSetRequest(new Request(`http://server${path}`)))!;
}

describe("Custom set archive", () => {
  it("reads a manifest and its images", async () => {
    const read = readCustomSetArchive(await archive(manifest("arch01", [lootCard("a")])));
    expect(read.success).toBe(true);
    if (read.success) expect(read.images.map((i) => `${i.cardId}/${i.lang}`)).toEqual(["a/en"]);
  });

  it("refuses a file that is not a zip", () => {
    expect(readCustomSetArchive(new TextEncoder().encode("hello"))).toMatchObject({ success: false });
  });

  it("refuses a missing manifest, a missing image and unexpected files", async () => {
    const m = manifest("arch02", [lootCard("a"), lootCard("b")]);
    const missing = readCustomSetArchive(await archive(m, { "manifest.json": null }));
    expect(missing.success === false && englishIssues(missing.issues, { strict: true })).toMatchObject([{ message: "manifest.json is missing." }]);
    const read = readCustomSetArchive(await archive(m, { "images/b/en.png": null, "notes.txt": new Uint8Array([1]) }));
    expect(read.success).toBe(false);
    if (read.success) return;
    expect(read.issues.map((i) => i.path).toSorted()).toEqual(["images/b/en", "notes.txt"]);
  });

  it("refuses images of undeclared languages or unknown cards", async () => {
    const m = manifest("arch03", [lootCard("a")]);
    const image = await cardImage();
    const read = readCustomSetArchive(await archive(m, { "images/a/fr.png": image, "images/zz/en.png": image }));
    expect(read.success).toBe(false);
    if (!read.success) expect(read.issues.map((i) => i.path).toSorted()).toEqual(["images/a/fr.png", "images/zz/en.png"]);
  });

  it("reports manifest errors by card", async () => {
    const read = readCustomSetArchive(await archive(manifest("arch04", [lootCard("a", { type: "bsoul" })])));
    expect(read.success).toBe(false);
    if (!read.success) expect(read.issues[0]).toMatchObject({ cardId: "a" });
  });
});

describe("Custom card images", () => {
  it("converts a card to the client's WebP sizes", async () => {
    const converted = await convertCardImage(await cardImage("portrait"), "portrait");
    expect(converted.success).toBe(true);
    if (converted.success) expect([...converted.widths.keys()]).toEqual([128, 180, 256, 360, 512]);
    const room = await convertCardImage(await cardImage("landscape"), "landscape");
    if (room.success) expect([...room.widths.keys()]).toEqual([175, 245, 350, 490, 700]);
  });

  it("refuses the wrong shape, size or format", async () => {
    expect(await convertCardImage(await cardImage("landscape"), "portrait")).toMatchObject({ success: false });
    expect(await convertCardImage(await cardImage("portrait", 400), "portrait")).toMatchObject({ success: false });
    const gif = new Uint8Array(await (await import("sharp")).default({ create: { width: 962, height: 1312, channels: 3, background: "red" } }).gif().toBuffer());
    const refused = await convertCardImage(gif, "portrait");
    expect(refused.success === false && strictEnglish(refused.error)).toContain("PNG, JPEG and WebP");
    expect(await convertCardImage(new Uint8Array([1, 2, 3]), "portrait")).toMatchObject({ success: false });
  });
});

describe("Custom sets in a room", () => {
  it("lets the host upload a set: its cards reach the room, and everyone can fetch the catalogue and images", async () => {
    const { host, guest, room } = await makeRoom();
    const before = customSetMemory.total;
    const res = await post(room.id, await archive(manifest("room01", [lootCard("bomb", { count: 3 }), ...characterCards()])), host.id);
    expect(await res.json()).toEqual({ status: 200, setId: "room01" });
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");

    expect(room.params.loot.cardsParam.find((c) => c.card.slug === "custom-room01-bomb")?.param.value).toBe(3);
    expect(room.characters.some((c) => c.character === "custom-room01-hero" && c.eternal === "custom-room01-relic")).toBe(true);
    expect(customSetMemory.total).toBeGreaterThan(before);

    const summary = guest.lastRoom().customSets;
    expect(summary).toEqual([expect.objectContaining({ id: "room01", enabled: true, cardCount: 3, languages: ["en"] })]);
    const { hash } = summary[0];

    const catalogue = (await (await get(customSetPaths.catalogue(room.id, "room01", hash))).json()) as any;
    expect(catalogue.cards.map((c: any) => c.slug)).toEqual(["custom-room01-bomb", "custom-room01-hero", "custom-room01-relic"]);

    const image = await get(customSetPaths.image(room.id, "room01", hash, "bomb", 256, "en"));
    expect(image.status).toBe(200);
    expect(image.headers.get("Content-Type")).toBe("image/webp");
    // Undeclared language: the English image.
    expect((await get(customSetPaths.image(room.id, "room01", hash, "bomb", 256, "fr"))).status).toBe(200);
    expect((await get(customSetPaths.image(room.id, "room01", "wrong", "bomb", 256, "en"))).status).toBe(404);
  });

  it("refuses uploads from other users or without the API key", async () => {
    const { host, guest, room } = await makeRoom();
    const file = await archive(manifest("room02", [lootCard("a")]));
    expect((await post(room.id, file, guest.id)).status).toBe(403);
    expect((await post(room.id, file, host.id, "wrong-key")).status).toBe(403);
    expect((await post("no-such-room", file, host.id)).status).toBe(404);
  });

  it("returns every error of a rejected set", async () => {
    const { host, room } = await makeRoom();
    const res = await post(room.id, await archive(manifest("room03", [lootCard("a", { effectOutcome: ["Summon a dragon."] }), lootCard("b", { i18n: { en: { name: "Bomb!" } } })])), host.id);
    expect(res.status).toBe(400);
    const body = (await res.json()) as any;
    expect(body.issues.map((i: any) => `${i.cardId}:${i.path}`).toSorted()).toEqual(["a:effectOutcome.0", "b:i18n.en.name"]);
    expect(roomCustomSets(room)).toEqual([]);
  });

  it("enforces the room limits", async () => {
    const { host, room } = await makeRoom();
    expect((await post(room.id, await archive(manifest("lim001", [lootCard("a")])), host.id)).status).toBe(200);
    expect((await post(room.id, await archive(manifest("lim001", [lootCard("b")])), host.id)).status).toBe(409);
    expect((await post(room.id, await archive(manifest("lim002", [lootCard("a")])), host.id)).status).toBe(200);
    expect((await post(room.id, await archive(manifest("lim003", [lootCard("a")])), host.id)).status).toBe(200);
    const fourth = await post(room.id, await archive(manifest("lim004", [lootCard("a")])), host.id);
    expect(fourth.status).toBe(409);
  });

  it("limits uploads per connection", async () => {
    const { host, room } = await makeRoom();
    const junk = new TextEncoder().encode("not a zip");
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await addCustomSetToRoom(room, junk, host.id)).status);
    expect(statuses.slice(0, 10).every((s) => s === 400)).toBe(true);
    expect(statuses[10]).toBe(429);
  });

  it("turns a set on and off, and removes it (host only)", async () => {
    const { host, guest, room } = await makeRoom();
    await post(room.id, await archive(manifest("tog001", [lootCard("a", { count: 2 }), ...characterCards()])), host.id);
    const count = () => room.params.loot.cardsParam.find((c) => c.card.slug === "custom-tog001-a")?.param.value;

    // Host only: guests have no such endpoint.
    expect(guest.listeners.has("setCustomSetEnabled")).toBe(false);
    expect((await host.call("setCustomSetEnabled", { setId: "tog001", enabled: false })).status).toBe(200);
    expect(count()).toBe(0);
    expect(guest.lastRoom().customSets[0].enabled).toBe(false);
    // The game is built without the disabled set.
    const game = new Game("custom-set-toggle", room.params);
    expect(game.gameParameters.loot.cardsParam.find((c) => c.card.slug === "custom-tog001-a")?.param.value).toBe(0);
    expect((await host.call("setCustomSetEnabled", { setId: "tog001", enabled: true })).status).toBe(200);
    expect(count()).toBe(2);

    const before = customSetMemory.total;
    expect((await host.call("removeCustomSet", "tog001")).status).toBe(200);
    expect(count()).toBeUndefined();
    expect(room.characters.some((c) => c.character.startsWith("custom-"))).toBe(false);
    expect(customSetMemory.total).toBeLessThan(before);
    expect(guest.lastRoom().customSets).toEqual([]);
  });

  it("frees the images when the room is deleted", async () => {
    const { host, room } = await makeRoom();
    const before = customSetMemory.total;
    await post(room.id, await archive(manifest("del001", [lootCard("a")])), host.id);
    expect(customSetMemory.total).toBeGreaterThan(before);
    roomManager.deleteRoom(room.id);
    expect(customSetMemory.total).toBe(before);
  });

  it("starts a game whose decks hold the custom cards", async () => {
    const { host, guest, room } = await makeRoom();
    await post(room.id, await archive(manifest("play01", [lootCard("a", { count: 4 })])), host.id);
    for (const [socket, character] of [[host, "b2-isaac"], [guest, "b2-cain"]] as const) {
      const name = room.users.find((u) => u.socket.id === socket.id)!.instances[0]!.name;
      expect((await socket.call("selectCharacter", { name, character: { character, eternal: "random" } })).status).toBe(200);
    }
    expect((await host.call("start")).status).toBe(200);
    const game = room.game!;
    const isCustom = (c: { slug: string }) => c.slug === "custom-play01-a";
    const copies = [...game.decks.loot.cards, ...game.players.flatMap((p) => p.hand.cards)].filter(isCustom).length;
    expect(copies).toBe(4);
    // Locked once the game has started.
    expect((await post(room.id, await archive(manifest("play02", [lootCard("b")])), host.id)).status).toBe(409);
    // The lobby's endpoints are gone once the game has started; the room refuses changes anyway.
    expect(host.listeners.has("removeCustomSet")).toBe(false);
    expect(removeCustomSetFromRoom(room, "play01")).toBe(false);
    expect(setRoomCustomSetEnabled(room, "play01", false)).toBe(false);
  });

  it("ignores other paths and answers CORS preflights", async () => {
    expect(handleCustomSetRequest(new Request("http://server/socket.io/?EIO=4"))).toBeNull();
    const preflight = await handleCustomSetRequest(new Request("http://server/custom-sets/x", { method: "OPTIONS" }));
    expect(preflight!.status).toBe(204);
  });
});
