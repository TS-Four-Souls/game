/**
 * HTTP routes for custom sets (CUSTOM_CARDS_PLAN.md §2.2, §6). Uploads can be up to 60 MB: too big for a
 * socket.io message, so they come over HTTP. Paths are defined in shared/customCards.ts (customSetPaths).
 *
 *   POST /custom-sets/<roomId>                                    upload (host only), body: the .fscards archive
 *   GET  /custom-sets/<roomId>/<setId>/<hash>/catalogue.json      what clients need to show the cards
 *   GET  /custom-sets/<roomId>/<setId>/<hash>/<cardId>_<w>_<lang>.webp   card images
 *
 *   POST /custom-set-submissions                                  a set sent to be added to the game (§10), a form
 *   GET  /custom-set-submissions/<id>                             its file (admins only)
 */
import { CUSTOM_CARD_LIMITS, customIssue, type CustomSetSubmitResponse, type CustomSetUploadResponse } from "@/shared/customCards";
import { isAdminSocket, adminSockets } from "./admins";
import { submissionStore, submitCustomSet } from "./customSetSubmissions";
import { addCustomSetToRoom, customCardImage, findCustomSet } from "./customSets";
import { roomManager } from "./roomManager";
import { sendAdminChanged, sendRoomChangedToAll } from "./utils";

const PREFIX = "/custom-sets/";
const SUBMISSIONS = "/custom-set-submissions";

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

/* Errors: customIssues, rendered by the client (translateError). */
const INVALID_API_KEY = customIssue("customIssues.server.invalidApiKey");
const tooLarge = (max: number) => customIssue("customIssues.file.tooLarge", { max: max / 1024 / 1024 });

/**
 * Handles custom set requests, or returns null for any other request (socket.io). `address` gives the sender's
 * address, for the submissions' rate limit.
 */
export function handleCustomSetRequest(req: Request, address: () => string = () => "unknown"): Promise<Response> | Response | null {
  const url = new URL(req.url);
  if (url.pathname === SUBMISSIONS || url.pathname.startsWith(`${SUBMISSIONS}/`)) return handleSubmissionRequest(req, url, address);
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
  if (req.headers.get("x-api-key") !== process.env.FRONT_API_KEY) return upload({ status: 403, error: INVALID_API_KEY });
  if (room === undefined) return upload({ status: 404, error: customIssue("customIssues.upload.roomGone") });
  // The socket id identifies a user to the server only: it is never sent to other clients.
  const socketId = req.headers.get("x-socket-id");
  const user = room.users.find((u) => u.socket.id === socketId);
  if (user === undefined || !user.isHost) return upload({ status: 403, error: customIssue("customIssues.upload.hostOnly") });

  const max = CUSTOM_CARD_LIMITS.setFileMaxBytes;
  if (Number(req.headers.get("content-length") ?? 0) > max) return upload({ status: 413, error: tooLarge(max) });
  const archive = new Uint8Array(await req.arrayBuffer());
  if (archive.byteLength > max) return upload({ status: 413, error: tooLarge(max) });

  const response = await addCustomSetToRoom(room, archive, user.socket.id);
  if (response.status === 200) {
    room.lastActionTimestamp = new Date();
    sendRoomChangedToAll(room);
  }
  return upload(response);
}

/* Submissions (CUSTOM_CARDS_PLAN.md §10) */

const submitted = (response: CustomSetSubmitResponse): Response => json(response, response.status);

function handleSubmissionRequest(req: Request, url: URL, address: () => string): Promise<Response> | Response {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method === "POST" && url.pathname === SUBMISSIONS) return handleSubmit(req, address());
  const id = /^\/custom-set-submissions\/(\d{1,9})$/.exec(url.pathname);
  if (req.method !== "GET" || !id) return notFound();
  if (!isAdminSocket(req.headers.get("x-socket-id"))) return new Response("Forbidden", { status: 403, headers: CORS });
  const file = submissionStore().file(Number(id[1]));
  if (file === undefined) return notFound();
  return new Response(file.bytes, {
    headers: {
      ...CORS,
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${file.setId}-${id[1]}.fscards"`,
      "Cache-Control": "no-store",
    },
  });
}

async function handleSubmit(req: Request, address: string): Promise<Response> {
  if (req.headers.get("x-api-key") !== process.env.FRONT_API_KEY) return submitted({ status: 403, error: INVALID_API_KEY });
  const max = CUSTOM_CARD_LIMITS.setFileMaxBytes;
  // The form holds the file and a few short fields.
  if (Number(req.headers.get("content-length") ?? 0) > max + 64 * 1024) return submitted({ status: 413, error: tooLarge(max) });
  let form: Awaited<ReturnType<Request["formData"]>>;
  try {
    form = await req.formData();
  } catch {
    return submitted({ status: 400, error: customIssue("customIssues.submit.notAForm") });
  }
  const file = form.get("file");
  if (!(file instanceof Blob)) return submitted({ status: 400, error: customIssue("customIssues.submit.fileMissing") });
  if (file.size > max) return submitted({ status: 413, error: tooLarge(max) });
  const text = (name: string): string => {
    const value = form.get(name);
    return typeof value === "string" ? value : "";
  };
  const response = await submitCustomSet(
    new Uint8Array(await file.arrayBuffer()),
    { message: text("message"), email: text("email"), consent: text("consent") === "yes" },
    address,
  );
  if (response.status === 200) for (const admin of adminSockets()) sendAdminChanged(admin);
  return submitted(response);
}
