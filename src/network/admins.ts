/**
 * Sockets logged in as admin (adminStep). HTTP routes that only admins may use (a submitted custom set's file)
 * check the socket id the request sends against it.
 */
import type { Socket } from "./types";

const admins = new Map<string, Socket>();

export function registerAdminSocket(socket: Socket): void {
  admins.set(socket.id, socket);
  socket.once("disconnect", () => admins.delete(socket.id));
}

export function isAdminSocket(socketId: string | null): boolean {
  return socketId !== null && admins.has(socketId);
}

export function adminSockets(): Socket[] {
  return [...admins.values()];
}
