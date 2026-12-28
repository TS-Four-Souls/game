import type { RoomCharacter } from "../shared/api";
import type { GameParameters } from "../models/gameParameters";
import type { Game } from "../models/game";
import type { ClientToServerEvents, ServerToClientEvents } from "@/shared/api";
import type { Socket as SocketIO, Server as ServerIO } from "socket.io";
import type { Team } from "@/shared/api";
import type { RoomCustomSet } from "./customSets";

export type Socket = SocketIO<ClientToServerEvents, ServerToClientEvents>;
export type Server = ServerIO<ClientToServerEvents, ServerToClientEvents>;

export const DEFAULT_CHARACTER: RoomCharacter = {
  character: "random",
  eternal: "random",
};

export interface Instance {
  id: string;
  name: string;
  isCopy: boolean;
  isActive: boolean;
  character: RoomCharacter;
  team: Team;
}

export interface User {
  socket: Socket;
  isHost: boolean;
  instances: Instance[];
}

/** Inside the room — read-only view as a player. */
export interface Spectator {
  socket: Socket;
  viewingName: string;
}

export interface Room {
  id: string;
  lastActionTimestamp: Date;
  users: User[];
  spectators: Spectator[];
  params: GameParameters;
  characters: RoomCharacter[];
  game?: Game;
  gameCount: number;
  createdAt: Date;
  isJoinAllowed: boolean;
  /** Custom sets uploaded by the host (see network/customSets.ts). */
  customSets?: RoomCustomSet[];
}

export interface RoomWithGame extends Room {
  game: Game;
}
