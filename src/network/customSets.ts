/**
 * Custom sets of a room (CUSTOM_CARDS_PLAN.md §2.2, §6, milestone M4).
 *
 * An upload is read (archive), checked (schema, engine), its images converted, then its cards are added to
 * the room's card list. Everything lives in memory for the lifetime of the room, within a memory budget.
 */
import { createHash } from "node:crypto";
import { readCustomSetArchive } from "@/shared/customSetArchive";
import { convertCardImage } from "@/models/customSetImages";
import { cardSearchText, customCardToEngineJson, customManifestHash, validateCustomSet } from "@/models/customSets";
import type { HistoricEntry } from "@/models/handlers/historyHandler";
import { BASE_CARDS } from "@/models/handlers/cardHandler";
import type { SerializedTranslation } from "@/shared/api";
import {
  CUSTOM_CARD_LIMITS,
  customCardOrientation,
  customCardSlug,
  customDisplayLanguage,
  customIssue,
  customMainLanguage,
  type CustomLanguage,
  type CustomSetCatalogue,
  type CustomSetIssue,
  type CustomSetManifest,
  type CustomSetRecord,
  type CustomSetSummary,
  type CustomSetUploadResponse,
  validateCustomSetManifest,
} from "@/shared/customCards";
import type { GenericCardType } from "@/types/cardTypes";
import { RoomManager } from "./roomManager";
import type { Room } from "./types";

const L = CUSTOM_CARD_LIMITS;

export interface RoomCustomSet {
  manifest: CustomSetManifest;
  hash: string;
  /** customManifestHash: a saved game finds the set by it. */
  manifestHash: string;
  /** From a saved game whose set wasn't uploaded: its cards have no images (CUSTOM_CARDS_PLAN.md §2.4). */
  withoutImages?: true;
  cards: GenericCardType[];
  catalogue: CustomSetCatalogue;
  /** Key: `${cardId}_${width}_${lang}`. */
  images: Map<string, Uint8Array>;
  bytes: number;
}

/* Memory budget, rate limits and queue */

let totalImageBytes = 0;
export const customSetMemory = {
  get total(): number {
    return totalImageBytes;
  },
};

const uploadTimes = new Map<string, number[]>();
/** Records an upload for this connection, or returns false when it went over the limit. */
function allowUpload(connectionId: string, now = Date.now()): boolean {
  const recent = (uploadTimes.get(connectionId) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= L.server.uploadsPerConnectionPerMinute) {
    uploadTimes.set(connectionId, recent);
    return false;
  }
  recent.push(now);
  uploadTimes.set(connectionId, recent);
  return true;
}

const MAX_WAITING = 20;
let running = 0;
const waiting: (() => void)[] = [];
/** Runs uploads (and submissions) a few at a time, so that reading images never holds up running games. */
export async function inQueue<T>(task: () => Promise<T>): Promise<T | "busy"> {
  if (running >= L.server.parallelUploads) {
    if (waiting.length >= MAX_WAITING) return "busy";
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  running++;
  try {
    return await task();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

const uploading = new WeakSet<Room>();

/* Room cards */

export function roomCustomSets(room: Room): RoomCustomSet[] {
  return (room.customSets ??= []);
}

const record = (s: RoomCustomSet): CustomSetRecord =>
  ({ id: s.manifest.id, name: s.manifest.name, hash: s.hash, manifestHash: s.manifestHash, manifest: s.manifest });

/** Puts the room's cards (official + every custom set) in its parameters and character choices. */
function applyRoomCards(room: Room): void {
  const sets = roomCustomSets(room);
  room.params.setCards(sets.length === 0 ? BASE_CARDS : [...BASE_CARDS, ...sets.flatMap((s) => s.cards)], false);
  // What a game started from these parameters records in its log, to be replayed (load, rollback).
  room.params.setCustomSets(sets.map(record));
  room.characters = RoomManager.generateCharacterAndEternalPairs(room.params.cardSets);
}

function buildCatalogue(manifest: CustomSetManifest, hash: string): CustomSetCatalogue {
  return {
    id: manifest.id,
    hash,
    name: manifest.name,
    ...(manifest.author !== undefined ? { author: manifest.author } : {}),
    languages: manifest.languages,
    cards: manifest.cards.map((card) => ({
      slug: customCardSlug(manifest.id, card.id),
      type: card.type,
      orientation: customCardOrientation(card),
      effectOutcome: card.effectOutcome,
      i18n: card.i18n,
      boxes: card.boxes,
      ...(card.numberBoxes !== undefined ? { numberBoxes: card.numberBoxes } : {}),
      ...("stats" in card && card.stats !== undefined ? { stats: { ...card.stats } } : {}),
      search: cardSearchText(customCardToEngineJson(manifest.id, card, customMainLanguage(manifest.languages))),
    })),
  };
}

type Failure = Extract<CustomSetUploadResponse, { error: unknown }>;
const failure = (status: Failure["status"], error: SerializedTranslation, issues?: CustomSetIssue[]): Failure =>
  issues === undefined ? { status, error } : { status, error, issues };
const GAME_STARTED = customIssue("customIssues.upload.gameStarted");
const HAS_ERRORS = customIssue("customIssues.set.hasErrors");
const MB = 1024 * 1024;

/**
 * Adds a custom set to a room, from the uploaded archive. The caller has checked that the uploader is the
 * room's host, and sends the room update when it succeeds.
 */
export async function addCustomSetToRoom(room: Room, archive: Uint8Array, connectionId: string): Promise<CustomSetUploadResponse> {
  if (room.game !== undefined) return failure(409, GAME_STARTED);
  if (uploading.has(room)) return failure(409, customIssue("customIssues.upload.uploading"));
  if (!allowUpload(connectionId)) return failure(429, customIssue("customIssues.upload.tooMany"));

  uploading.add(room);
  try {
    const result = await inQueue(() => prepareCustomSet(room, archive));
    if (result === "busy") return failure(503, customIssue("customIssues.server.busy"));
    if ("error" in result) return result;
    // The room may have changed while waiting in the queue.
    if (room.game !== undefined) return failure(409, GAME_STARTED);
    const conflict = checkRoomLimits(room, result.manifest);
    if (conflict) return conflict;
    if (totalImageBytes + result.bytes > L.server.imageBytesTotal) return failure(503, customIssue("customIssues.upload.serverFull"));

    roomCustomSets(room).push(result);
    totalImageBytes += result.bytes;
    applyRoomCards(room);
    return { status: 200, setId: result.manifest.id };
  } finally {
    uploading.delete(room);
  }
}

function checkRoomLimits(room: Room, manifest: CustomSetManifest): Failure | null {
  const sets = roomCustomSets(room);
  if (sets.some((s) => s.manifest.id === manifest.id))
    return failure(409, customIssue("customIssues.upload.alreadyInRoom", { id: manifest.id }));
  if (sets.length >= L.setsPerRoom) return failure(409, customIssue("customIssues.upload.tooManySets", { max: L.setsPerRoom }));
  const cards = sets.reduce((total, s) => total + s.cards.length, 0) + manifest.cards.length;
  if (cards > L.cardsPerRoom) return failure(409, customIssue("customIssues.upload.tooManyCards", { max: L.cardsPerRoom, count: cards }));
  return null;
}

async function prepareCustomSet(room: Room, archive: Uint8Array): Promise<RoomCustomSet | Failure> {
  const read = readCustomSetArchive(archive);
  if (!read.success) return failure(400, HAS_ERRORS, read.issues);
  const { manifest } = read;
  const early = checkRoomLimits(room, manifest);
  if (early) return early;

  const validated = validateCustomSet(manifest);
  if (!validated.success) return failure(400, HAS_ERRORS, validated.issues);

  const used = roomCustomSets(room).reduce((total, s) => total + s.bytes, 0);
  const images = new Map<string, Uint8Array>();
  const issues: CustomSetIssue[] = [];
  let bytes = 0;
  for (const image of read.images) {
    const card = manifest.cards.find((c) => c.id === image.cardId)!;
    const converted = await convertCardImage(image.bytes, customCardOrientation(card));
    if (!converted.success) {
      issues.push({ cardId: card.id, path: `images/${card.id}/${image.lang}`, message: converted.error });
      continue;
    }
    for (const [width, data] of converted.widths) images.set(`${card.id}_${width}_${image.lang}`, data);
    bytes += converted.bytes;
    if (used + bytes > L.server.imageBytesPerRoom)
      return failure(413, customIssue("customIssues.upload.imagesTooLarge", { max: L.server.imageBytesPerRoom / MB }));
  }
  if (issues.length > 0) return failure(400, HAS_ERRORS, issues);

  const hash = createHash("sha256").update(archive).digest("hex").slice(0, 16);
  return { manifest, hash, manifestHash: customManifestHash(manifest), cards: validated.cards, catalogue: buildCatalogue(manifest, hash), images, bytes };
}

export function removeCustomSetFromRoom(room: Room, setId: string): boolean {
  if (room.game !== undefined) return false;
  const sets = roomCustomSets(room);
  const index = sets.findIndex((s) => s.manifest.id === setId);
  if (index < 0) return false;
  const [removed] = sets.splice(index, 1);
  totalImageBytes -= removed!.bytes;
  room.params.setCustomSetEnabled(setId, true, false);
  applyRoomCards(room);
  return true;
}

export function setRoomCustomSetEnabled(room: Room, setId: string, enabled: boolean): boolean {
  if (room.game !== undefined) return false;
  if (!roomCustomSets(room).some((s) => s.manifest.id === setId)) return false;
  room.params.setCustomSetEnabled(setId, enabled, false);
  return true;
}

/** Frees the room's images. Called when the room is deleted. */
export function releaseRoomCustomSets(room: Room): void {
  for (const set of roomCustomSets(room)) totalImageBytes -= set.bytes;
  room.customSets = [];
}

export function customSetSummaries(room: Room): CustomSetSummary[] {
  return roomCustomSets(room).map((s) => ({
    id: s.manifest.id,
    name: s.manifest.name,
    ...(s.manifest.author !== undefined ? { author: s.manifest.author } : {}),
    languages: s.manifest.languages,
    hash: s.hash,
    enabled: room.params.isCustomSetEnabled(s.manifest.id),
    cardCount: s.cards.length,
    ...(s.withoutImages ? { withoutImages: true as const } : {}),
  }));
}

/* Saved games (CUSTOM_CARDS_PLAN.md §2.4) */

/** The custom sets a game's log records (its first "CustomSets" entry): none for a game without custom cards. */
function recordedCustomSets(logs: readonly HistoricEntry[]): CustomSetRecord[] {
  const entry = logs.find((e) => e.type === "CustomSets" && "private" in e);
  return entry && "sets" in entry && Array.isArray(entry.sets) ? entry.sets : [];
}

/** A custom set as the saved game's log records it. */
export type SavedCustomSet = CustomSetRecord & { enabled: boolean };

export type SavedGameCustomSets =
  /** `sets` is what the replay plays: the log's sets as they were checked, in place of what the file says. */
  | { status: "ready"; sets: SavedCustomSet[]; apply: () => void }
  | { status: "missing"; missing: { id: string; name: string }[] }
  /** `error`: a customIssue. */
  | { status: "error"; error: SerializedTranslation };

/**
 * What loading a saved game needs of the room's custom sets. The game is replayed with the cards of its log; a set the room
 * has with the same manifest brings its images. One it doesn't have (or has in another version) is missing: the host is
 * asked first, then (`withoutImages`) it is added to the room from the log, without images, in place of the other version.
 * Nothing changes until `apply()`, called once the game is loaded.
 */
export function customSetsForSavedGame(room: Room, logs: readonly HistoricEntry[], withoutImages: boolean): SavedGameCustomSets {
  const sets = roomCustomSets(room);
  const missing: { manifest: CustomSetManifest; manifestHash: string }[] = [];
  const saved: SavedCustomSet[] = [];
  for (const record of recordedCustomSets(logs) as unknown[]) {
    // The log is the player's file: its sets are checked as an upload is, and found by the hash of what they say.
    const fields = typeof record === "object" && record !== null ? (record as Partial<Record<keyof SavedCustomSet, unknown>>) : {};
    const read = validateCustomSetManifest(fields.manifest);
    if (!read.success) return { status: "error", error: customIssue("customIssues.savedGame.hasErrors", { name: String(fields.name ?? "?") }) };
    const { manifest } = read;
    const manifestHash = customManifestHash(manifest);
    if (saved.some((s) => s.id === manifest.id)) return { status: "error", error: customIssue("customIssues.savedGame.twice", { name: manifest.name }) };
    saved.push({ id: manifest.id, name: manifest.name, hash: typeof fields.hash === "string" ? fields.hash : manifestHash, manifestHash, manifest, enabled: fields.enabled !== false });
    if (!sets.some((s) => s.manifest.id === manifest.id && s.manifestHash === manifestHash)) missing.push({ manifest, manifestHash });
  }
  if (missing.length === 0) return { status: "ready", sets: saved, apply: () => {} };
  if (!withoutImages) return { status: "missing", missing: missing.map((m) => ({ id: m.manifest.id, name: m.manifest.name })) };

  const added: RoomCustomSet[] = [];
  for (const { manifest, manifestHash } of missing) {
    const checked = validateCustomSet(manifest);
    if (!checked.success) return { status: "error", error: customIssue("customIssues.savedGame.hasErrors", { name: manifest.name }) };
    // Its catalogue's URL is the manifest's hash: the server made it, and it changes with what the set says.
    added.push({ manifest, hash: manifestHash, manifestHash, withoutImages: true, cards: checked.cards, catalogue: buildCatalogue(manifest, manifestHash), images: new Map(), bytes: 0 });
  }
  const kept = sets.filter((s) => !added.some((a) => a.manifest.id === s.manifest.id));
  if (kept.length + added.length > L.setsPerRoom)
    return {
      status: "error",
      error: customIssue(added.length === 1 ? "customIssues.savedGame.tooManySetsOne" : "customIssues.savedGame.tooManySetsOther", { count: added.length, max: L.setsPerRoom }),
    };
  const cards = [...kept, ...added].reduce((total, s) => total + s.cards.length, 0);
  if (cards > L.cardsPerRoom) return { status: "error", error: customIssue("customIssues.savedGame.tooManyCards", { count: cards, max: L.cardsPerRoom }) };
  return {
    status: "ready",
    sets: saved,
    apply: () => {
      for (const replaced of sets.filter((s) => !kept.includes(s))) totalImageBytes -= replaced.bytes;
      room.customSets = [...kept, ...added];
      applyRoomCards(room);
    },
  };
}

export function findCustomSet(room: Room, setId: string, hash: string): RoomCustomSet | undefined {
  return roomCustomSets(room).find((s) => s.manifest.id === setId && s.hash === hash);
}

/** Image of a card, in the wanted language or in English if the set doesn't declare it. */
export function customCardImage(set: RoomCustomSet, cardId: string, width: number, lang: string): Uint8Array | undefined {
  const shown: CustomLanguage = customDisplayLanguage(set.manifest.languages, lang);
  return set.images.get(`${cardId}_${width}_${shown}`);
}
