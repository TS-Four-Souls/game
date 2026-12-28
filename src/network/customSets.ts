/**
 * Custom sets of a room (CUSTOM_CARDS_PLAN.md §2.2, §6, milestone M4).
 *
 * An upload is read (archive), checked (schema, engine), its images converted, then its cards are added to
 * the room's card list. Everything lives in memory for the lifetime of the room, within a memory budget.
 */
import { createHash } from "node:crypto";
import { readCustomSetArchive } from "@/models/customSetArchive";
import { convertCardImage } from "@/models/customSetImages";
import { validateCustomSet } from "@/models/customSets";
import { BASE_CARDS } from "@/models/handlers/cardHandler";
import {
  CUSTOM_CARD_LIMITS,
  customCardOrientation,
  customCardSlug,
  customDisplayLanguage,
  type CustomLanguage,
  type CustomSetCatalogue,
  type CustomSetIssue,
  type CustomSetManifest,
  type CustomSetSummary,
  type CustomSetUploadResponse,
} from "@/shared/customCards";
import type { GenericCardType } from "@/types/cardTypes";
import { RoomManager } from "./roomManager";
import type { Room } from "./types";

const L = CUSTOM_CARD_LIMITS;

export interface RoomCustomSet {
  manifest: CustomSetManifest;
  hash: string;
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
/** Runs uploads a few at a time, so that converting images never holds up running games. */
async function inQueue<T>(task: () => Promise<T>): Promise<T | "busy"> {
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

/** Puts the room's cards (official + every custom set) in its parameters and character choices. */
function applyRoomCards(room: Room): void {
  const sets = roomCustomSets(room);
  room.params.setCards(sets.length === 0 ? BASE_CARDS : [...BASE_CARDS, ...sets.flatMap((s) => s.cards)], false);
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
    })),
  };
}

type Failure = Extract<CustomSetUploadResponse, { error: string }>;
const failure = (status: Failure["status"], error: string, issues?: CustomSetIssue[]): Failure =>
  issues === undefined ? { status, error } : { status, error, issues };

/**
 * Adds a custom set to a room, from the uploaded archive. The caller has checked that the uploader is the
 * room's host, and sends the room update when it succeeds.
 */
export async function addCustomSetToRoom(room: Room, archive: Uint8Array, connectionId: string): Promise<CustomSetUploadResponse> {
  if (room.game !== undefined) return failure(409, "Custom sets can't be changed once the game has started.");
  if (uploading.has(room)) return failure(409, "Another custom set is being uploaded to this room.");
  if (!allowUpload(connectionId)) return failure(429, "Too many uploads: wait a minute and try again.");

  uploading.add(room);
  try {
    const result = await inQueue(() => prepareCustomSet(room, archive));
    if (result === "busy") return failure(503, "The server is busy: try again in a moment.");
    if ("error" in result) return result;
    // The room may have changed while waiting in the queue.
    if (room.game !== undefined) return failure(409, "Custom sets can't be changed once the game has started.");
    const conflict = checkRoomLimits(room, result.manifest);
    if (conflict) return conflict;
    if (totalImageBytes + result.bytes > L.server.imageBytesTotal) return failure(503, "The server has no room for more custom cards right now: try again later.");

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
    return failure(409, `A set with id "${manifest.id}" is already in this room: remove it first.`);
  if (sets.length >= L.setsPerRoom) return failure(409, `A room can hold at most ${L.setsPerRoom} custom sets.`);
  const cards = sets.reduce((total, s) => total + s.cards.length, 0) + manifest.cards.length;
  if (cards > L.cardsPerRoom) return failure(409, `A room can hold at most ${L.cardsPerRoom} custom cards (this set would make ${cards}).`);
  return null;
}

async function prepareCustomSet(room: Room, archive: Uint8Array): Promise<RoomCustomSet | Failure> {
  const read = readCustomSetArchive(archive);
  if (!read.success) return failure(400, "The custom set has errors.", read.issues);
  const { manifest } = read;
  const early = checkRoomLimits(room, manifest);
  if (early) return early;

  const validated = validateCustomSet(manifest);
  if (!validated.success) return failure(400, "The custom set has errors.", validated.issues);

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
      return failure(413, `The room's custom images would take more than ${L.server.imageBytesPerRoom / 1024 / 1024} MB. Use fewer cards, languages or sets.`);
  }
  if (issues.length > 0) return failure(400, "The custom set has errors.", issues);

  const hash = createHash("sha256").update(archive).digest("hex").slice(0, 16);
  return { manifest, hash, cards: validated.cards, catalogue: buildCatalogue(manifest, hash), images, bytes };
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
  }));
}

export function findCustomSet(room: Room, setId: string, hash: string): RoomCustomSet | undefined {
  return roomCustomSets(room).find((s) => s.manifest.id === setId && s.hash === hash);
}

/** Image of a card, in the wanted language or in English if the set doesn't declare it. */
export function customCardImage(set: RoomCustomSet, cardId: string, width: number, lang: string): Uint8Array | undefined {
  const shown: CustomLanguage = customDisplayLanguage(set.manifest.languages, lang);
  return set.images.get(`${cardId}_${width}_${shown}`);
}
