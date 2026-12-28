/**
 * HTTP routes for custom sets (CUSTOM_CARDS_PLAN.md §2.2, §6). Uploads can be up to 60 MB: too big for a
 * socket.io message, so they come over HTTP. Paths are defined in shared/customCards.ts (customSetPaths).
 *
 *   POST /custom-sets/<roomId>                                    upload (host only), body: the .fscards archive
 *   GET  /custom-sets/<roomId>/<setId>/<hash>/catalogue.json      what clients need to show the cards
 *   GET  /custom-sets/<roomId>/<setId>/<hash>/<cardId>_<w>_<lang>.webp   card images
 */
import { CUSTOM_CARD_LIMITS, type CustomSetUploadResponse } from "@/shared/customCards";
import { addCustomSetToRoom, customCardImage, findCustomSet } from "./customSets";
import { roomManager } from "./roomManager";
import { sendRoomChangedToAll } from "./utils";

const PREFIX = "/custom-sets/";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, x-api-key, x-socket-id",
  "Access-Control-Max-Age": "86400",
};

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json", ...headers } });

const notFound = (): Response => new Response("Not found", { status: 404, headers: CORS });

const upload = (response: CustomSetUploadResponse): Response => json(response, response.status);

/** Handles custom set requests, or returns null for any other request (socket.io). */
export function handleCustomSetRequest(req: Request): Promise<Response> | Response | null {
  const url = new URL(req.url);
  if (!url.pathname.startsWith(PREFIX)) return null;
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

  const parts = url.pathname.slice(PREFIX.length).split("/").map((p) => {
    try {
      return decodeURIComponent(p);
    } catch {
      return "";
    }
  });
  const room = roomManager.findRoom(parts[0] ?? "");

  if (req.method === "POST" && parts.length === 1) return handleUpload(req, room);
  if (req.method !== "GET" || parts.length !== 4 || room === undefined) return notFound();

  const [, setId, hash, file] = parts as [string, string, string, string];
  const set = findCustomSet(room, setId, hash);
  if (set === undefined) return notFound();
  // URLs include the set's hash: their content never changes.
  const immutable = { "Cache-Control": "public, max-age=86400, immutable" };
  if (file === "catalogue.json") return json(set.catalogue, 200, immutable);
  const image = /^([a-z0-9_]{1,40})_(\d{3})_([a-z]{2})\.webp$/.exec(file);
  if (!image) return notFound();
  const bytes = customCardImage(set, image[1]!, Number(image[2]), image[3]!);
  if (bytes === undefined) return notFound();
  return new Response(bytes, { headers: { ...CORS, ...immutable, "Content-Type": "image/webp" } });
}

async function handleUpload(req: Request, room: ReturnType<typeof roomManager.findRoom>): Promise<Response> {
  if (req.headers.get("x-api-key") !== process.env.FRONT_API_KEY) return upload({ status: 403, error: "Invalid API key." });
  if (room === undefined) return upload({ status: 404, error: "This room doesn't exist anymore." });
  // The socket id identifies a user to the server only: it is never sent to other clients.
  const socketId = req.headers.get("x-socket-id");
  const user = room.users.find((u) => u.socket.id === socketId);
  if (user === undefined || !user.isHost) return upload({ status: 403, error: "Only the host can add custom sets." });

  const max = CUSTOM_CARD_LIMITS.setFileMaxBytes;
  if (Number(req.headers.get("content-length") ?? 0) > max) return upload({ status: 413, error: `The file is larger than ${max / 1024 / 1024} MB.` });
  const archive = new Uint8Array(await req.arrayBuffer());
  if (archive.byteLength > max) return upload({ status: 413, error: `The file is larger than ${max / 1024 / 1024} MB.` });

  const response = await addCustomSetToRoom(room, archive, user.socket.id);
  if (response.status === 200) {
    room.lastActionTimestamp = new Date();
    sendRoomChangedToAll(room);
  }
  return upload(response);
}
