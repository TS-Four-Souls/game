import { Game } from "@/models/game";
import { GameError } from "@/models/GameError";
import type { HistoricEntry } from "@/models/handlers/historyHandler";
import { schemas, Team, type GameParametersJson } from "@/shared/api";
import { customIssue } from "@/shared/customCards";
import { englishMessage } from "@/utils/englishMessages";
import { loadGameFromLogs } from "@/utils/loadGameFromLogs";
import { generateUserId } from "@/utils/random";
import { toSerializedTranslation } from "@/utils/translation";
import { enterGameStep } from "./gameStep";
import { customSetsForSavedGame, removeCustomSetFromRoom, setRoomCustomSetEnabled } from "./customSets";
import { globalEndpoints } from "./global";
import { enterIntroStep } from "./introStep";
import { MAX_PLAYER_COUNT, roomManager } from "./roomManager";
import { type Room, type Socket, type User } from "./types";
import {
  attachGameEventListeners,
  errorGuardedEndpoint,
  getUserByName,
  isRoomWithGame,
  leaveCurrentStep,
  payloadGuardedEndpoint,
  registerRoomActivity,
  sendRoomChangedToAll,
  sendRoomChangedToSpectator,
  sendRoomChangedToUser,
  sendUserAssigned,
  updatePlayerCount,
} from "./utils";

/** Parses a saved file sent by a client: invalid JSON gives undefined (refused by the caller) rather than a SyntaxError. */
const parseSavedJson = (payload: string): unknown => {
  try {
    return JSON.parse(payload);
  } catch {
    return undefined;
  }
};

const COPY_PREFIXES = ["Tainted", "Holy", "Cursed"];
const MAX_NAME_LENGTH = 16;

/**
 * A name for a new copy of a player that no instance of the room has: "Tainted Bob", then "Holy Bob"…
 * Names are unique in a game (players are identified by name), and cutting long names to the
 * maximum length can make two of them equal, so add a number when needed.
 */
const copyName = (room: Room, originalName: string): string => {
  const taken = new Set(
    room.users.flatMap((u) => u.instances.map((instance) => instance.name)),
  );
  const fit = (name: string, suffix = ""): string =>
    name.length + suffix.length > MAX_NAME_LENGTH
      ? name.slice(0, MAX_NAME_LENGTH - suffix.length - 1) + "…" + suffix
      : name + suffix;
  for (const prefix of COPY_PREFIXES) {
    const name = fit(`${prefix} ${originalName}`);
    if (!taken.has(name)) return name;
  }
  for (let n = 2; ; n++) {
    const name = fit(`${COPY_PREFIXES[0]} ${originalName}`, ` ${n}`);
    if (!taken.has(name)) return name;
  }
};

/**
 * Which user of the room a player of its game is (Player.user: a user may resolve for any of their instances): the
 * user's index in the room. Not the socket id: the game's logs hold it, they reach the players (saveGame) and the log
 * files, and the server trusts a request by its socket id (the host's upload, an admin's download).
 */
const userKey = (index: number): string => `user-${index}`;

export const enterStartStep = (
  socket: Socket,
  room: Room,
  user: User,
): void => {
  for (const instance of user.instances) {
    instance.isActive = !instance.isCopy;
  }

  sendRoomChangedToUser(room, user);

  globalEndpoints(socket, room);

  socket.on("leaveRoom", async (callback) =>
    errorGuardedEndpoint(callback, () => {
      if (user.isHost) {
        const spectators = [...room.spectators];
        room.users.forEach((user) => {
          leaveCurrentStep(user.socket);
          enterIntroStep(user.socket);
          sendUserAssigned(user.socket, null);
          sendRoomChangedToUser(null, user);
        });
        for (const spectator of spectators) {
          leaveCurrentStep(spectator.socket);
          enterIntroStep(spectator.socket);
          sendRoomChangedToSpectator(null, spectator);
        }
        room.spectators = [];
        roomManager.deleteRoom(room.id);
      } else {
        room.users = room.users.filter((u) => u.socket.id !== user.socket.id);
        updatePlayerCount(room);

        sendRoomChangedToAll(room);

        sendUserAssigned(socket, null);
        sendRoomChangedToUser(null, user);

        leaveCurrentStep(socket);
        enterIntroStep(socket);
      }

      return callback({ status: 200 });
    }),
  );

  socket.on("setName", async (request, callback) =>
    errorGuardedEndpoint(callback, async () =>
      payloadGuardedEndpoint(
        request,
        schemas.setNameRequest,
        callback,
        (payload) => {
          if (payload.length === 0) {
            return callback({ status: 400, error: "A name is required" });
          }

          if (payload.length > 16) {
            return callback({
              status: 400,
              error: "Your name needs to be less than 16 characters",
            });
          }

          // Same rule as when joining (introStep/joinRoom): a name like "Tainted Bob" would
          // collide with the names given to copies.
          if (!/^[a-zA-Z0-9_]+$/.test(payload)) {
            return callback({
              status: 400,
              error:
                "Your name can only contain letters, numbers and underscores",
            });
          }

          if (
            room.users.some((user) =>
              user.instances.some((instance) => instance.name === payload),
            )
          ) {
            return callback({
              status: 400,
              error: "That name is already taken",
            });
          }

          const activeInstance = user.instances.find(
            (instance) => instance.isActive,
          );
          if (!activeInstance) {
            return callback({ status: 400, error: "No active instance found" });
          }

          activeInstance.name = payload;
          sendRoomChangedToAll(room);
          return callback({ status: 200 });
        },
      ),
    ),
  );

  socket.on("setTeam", async (request, callback) =>
    errorGuardedEndpoint(callback, async () =>
      payloadGuardedEndpoint(
        request,
        schemas.setTeamRequest,
        callback,
        (payload) => {
          const targetUser = getUserByName(room, payload.name);
          if (!targetUser) {
            return callback({ status: 400, error: "User not found" });
          }
          if (targetUser.user.socket.id !== user.socket.id) {
            return callback({
              status: 400,
              error: "You cannot set the team of another player",
            });
          }
          targetUser.instance.team = payload.team;
          sendRoomChangedToAll(room);
          return callback({ status: 200 });
        },
      ),
    ),
  );

  socket.on("selectCharacter", async (payload, callback) =>
    errorGuardedEndpoint(callback, async () =>
      payloadGuardedEndpoint(
        payload,
        schemas.selectCharacterRequest,
        callback,
        (payload) => {
          const targetUser = user.instances.find(
            (user) => user.name === payload.name,
          );
          if (!targetUser) {
            return callback({ status: 400, error: "User not found" });
          }
          targetUser.character = payload.character;
          sendRoomChangedToAll(room);
          return callback({ status: 200 });
        },
      ),
    ),
  );

  if (user.isHost) {
    socket.on("kickFromRoom", async (request, callback) =>
      errorGuardedEndpoint(callback, async () =>
        payloadGuardedEndpoint(
          request,
          schemas.kickFromRoomRequest,
          callback,
          (payload) => {
            const target = getUserByName(room, payload.name);
            if (!target) {
              return callback({ status: 400, error: "User not found" });
            }
            // Removing the host's own user would leave the room without a host (nobody could start,
            // kick or change the parameters). Their copies can still be removed.
            if (
              target.user.socket.id === user.socket.id &&
              !target.instance.isCopy
            ) {
              return callback({
                status: 400,
                error: toSerializedTranslation("error.cannotKickYourself"),
              });
            }
            if (target.instance.isCopy) {
              target.user.instances = target.user.instances.filter(
                (instance) => instance.id !== target.instance.id,
              );
            } else {
              room.users = room.users.filter(
                (user) => user.socket.id !== target.user.socket.id,
              );
            }

            updatePlayerCount(room);
            sendRoomChangedToAll(room);

            if (target.instance.isActive) {
              const socket = target.user.socket;
              sendUserAssigned(socket, null);
              sendRoomChangedToUser(null, target.user);

              leaveCurrentStep(socket);
              enterIntroStep(socket);
            }

            return callback({ status: 200 });
          },
        ),
      ),
    );

    socket.on("makeCopyOfPlayer", async (request, callback) =>
      errorGuardedEndpoint(callback, async () =>
        payloadGuardedEndpoint(
          request,
          schemas.makeCopyOfPlayerRequest,
          callback,
          (payload) => {
            const original = getUserByName(room, payload.name);
            if (!original) {
              return callback({ status: 400, error: "User not found" });
            }
            if (
              room.users.flatMap((u) => u.instances).length >= MAX_PLAYER_COUNT
            ) {
              return callback({ status: 400, error: "Room is full" });
            }
            if (original.instance.isCopy) {
              return callback({ status: 400, error: "User is already a copy" });
            }
            const newName = copyName(room, original.instance.name);

            original.user.instances.push({
              id: generateUserId(),
              name: newName,
              isCopy: true,
              isActive: false,
              character: original.instance.character,
              team: original.instance.team,
            });
            updatePlayerCount(room);
            sendRoomChangedToAll(room);
            return callback({ status: 200 });
          },
        ),
      ),
    );

    socket.on("removeCustomSet", async (payload, callback) =>
      errorGuardedEndpoint(callback, async () =>
        payloadGuardedEndpoint(payload, schemas.removeCustomSetRequest, callback, (setId) => {
          if (!removeCustomSetFromRoom(room, setId))
            return callback({ status: 400, error: customIssue("customIssues.room.cantRemove") });
          registerRoomActivity(room);
          sendRoomChangedToAll(room);
          return callback({ status: 200 });
        }),
      ),
    );

    socket.on("setCustomSetEnabled", async (payload, callback) =>
      errorGuardedEndpoint(callback, async () =>
        payloadGuardedEndpoint(payload, schemas.setCustomSetEnabledRequest, callback, ({ setId, enabled }) => {
          if (!setRoomCustomSetEnabled(room, setId, enabled))
            return callback({ status: 400, error: customIssue("customIssues.room.cantChange") });
          registerRoomActivity(room);
          sendRoomChangedToAll(room);
          return callback({ status: 200 });
        }),
      ),
    );

    socket.on("setJoinPermission", async (payload, callback) =>
      errorGuardedEndpoint(callback, async () =>
        payloadGuardedEndpoint(
          payload,
          schemas.setJoinPermission,
          callback,
          (payload) => {
            room.isJoinAllowed = payload;
            sendRoomChangedToAll(room);
            return callback({ status: 200 });
          },
        ),
      ),
    );

    socket.on("setGameParameter", async (payload, callback) =>
      errorGuardedEndpoint(callback, async () =>
        payloadGuardedEndpoint(
          payload,
          schemas.setGameParameterRequest,
          callback,
          (payload) => {
            registerRoomActivity(room);
            room.params.setParameterByKey(payload.parameter, payload.value);
            return callback({ status: 200 });
          },
        ),
      ),
    );

    socket.on("resetGameParameters", async (callback) =>
      errorGuardedEndpoint(callback, () => {
        room.params.reset();
        updatePlayerCount(room);
        sendRoomChangedToAll(room);
        return callback({ status: 200 });
      }),
    );

    socket.on("loadGameParameters", async (payload, callback) =>
      errorGuardedEndpoint(callback, async () =>
        payloadGuardedEndpoint(
          payload,
          schemas.loadGameParametersRequest,
          callback,
          (payload) => {
            const settings = parseSavedJson(payload);
            if (!settings || typeof settings !== "object" || Array.isArray(settings))
              throw new GameError(
                "Settings are not valid JSON or not in the expected format.",
                toSerializedTranslation("error.parsingError", {
                  error: "Settings are not valid JSON or not in the expected format.",
                }),
              );
            room.params.loadSavedSettings(settings as GameParametersJson);
            return callback({ status: 200 });
          },
        ),
      ),
    );

    socket.on("loadGame", async (payload, callback) =>
      errorGuardedEndpoint(callback, async () =>
        payloadGuardedEndpoint(
          payload,
          schemas.loadGameRequest,
          callback,
          async (payload) => {
            // Ensure requester is an authorized player in the current room game.
            const request = typeof payload === "string" ? { logs: payload, withoutImages: false } : payload;
            const logs = parseSavedJson(request.logs) as HistoricEntry[];
            if (!Array.isArray(logs))
              throw new GameError(
                "Logs are not valid JSON or not in the expected format.",
                toSerializedTranslation("error.parsingError", {
                  error:
                    "Logs are not valid JSON or not in the expected format.",
                }),
              );
            // Its custom sets (CUSTOM_CARDS_PLAN.md §2.4): those the room doesn't have are played without images, once
            // the host agrees (the request sent again with withoutImages).
            const customSets = customSetsForSavedGame(room, logs, request.withoutImages);
            if (customSets.status === "missing")
              return callback({
                status: 409,
                error: customIssue("customIssues.savedGame.missing", { names: customSets.missing.map((s) => s.name).join(", ") }),
                missingCustomSets: customSets.missing,
              });
            if (customSets.status === "error")
              throw new GameError(englishMessage(customSets.error), {
                key: "error.parsingError",
                interpolates: { error: customSets.error },
              });
            // The players are the room's users', whatever the save says (anyone can edit one): two users' players
            // saved as one user's could resolve for each other.
            const userOf = new Map(
              room.users.flatMap((user, u) => user.instances.map((instance) => [instance.name, userKey(u)] as const)),
            );
            const game = await loadGameFromLogs(
              logs.map((entry) => {
                if (entry.type === "CustomSets") return { ...entry, sets: customSets.sets };
                if (entry.type === "Start" && Array.isArray(entry.players))
                  return { ...entry, players: entry.players.map((player) => ({ ...player, user: userOf.get(player.issuer) })) };
                return entry;
              }),
            );
            // Every player of the room must be in the saved game (and only them): otherwise the room
            // would hold a game it cannot show to its users, and every later broadcast would fail.
            const roomNames = room.users.flatMap((user) =>
              user.instances.map((instance) => instance.name),
            );
            const savedNames = game.players.map((player) => player.id);
            if (
              roomNames.length !== savedNames.length ||
              roomNames.some((name) => !savedNames.includes(name))
            )
              throw new GameError(
                `The saved game's players (${savedNames.join(", ")}) don't match the room's players (${roomNames.join(", ")}).`,
                toSerializedTranslation("error.savedPlayersMismatch", {
                  players: savedNames.join(", "),
                }),
              );
            customSets.apply();
            room.game = game;
            room.gameCount++;

            attachGameEventListeners(room);

            if (!isRoomWithGame(room)) {
              return callback({ status: 400, error: "Game not found" });
            }

            roomManager.attachGameRecordListeners(room);
            roomManager.recordGameStart(room);

            sendRoomChangedToAll(room);

            for (const user of room.users) {
              const activeInstance = user.instances.find(
                (instance) => instance.isActive,
              );
              if (!activeInstance) continue;
              leaveCurrentStep(user.socket);
              enterGameStep(user.socket, room, user);
              user.socket.emit("on:room:broadcast", {
                type: "info",
                title: toSerializedTranslation("toast.gameLoaded.title", {
                  player: activeInstance.name,
                }),
                message: toSerializedTranslation("toast.gameLoaded.message"),
              });
            }

            for (const spectator of room.spectators) {
              spectator.socket.emit("on:room:broadcast", {
                type: "info",
                title: toSerializedTranslation("toast.gameLoaded.title", {
                  player: spectator.viewingName,
                }),
                message: toSerializedTranslation("toast.gameLoaded.message"),
              });
            }

            return callback({ status: 200 });
          },
        ),
      ),
    );

    socket.on("start", async (callback) =>
      errorGuardedEndpoint(callback, async () => {
        const params = room.params;

        const game = new Game("", params);

        const playersWithCharacters: {
          issuer: string;
          character: string;
          user: string;
          team: Team;
        }[] = [];
        for (const [u, user] of room.users.entries()) {
          for (const instance of user.instances) {
            playersWithCharacters.push({
              issuer: instance.name,
              character: instance.character.character,
              user: userKey(u),
              team: instance.team,
            });
          }
        }

        game.startOfGameSetup(playersWithCharacters);
        game.addToHistory({
          type: "Start",
          players: playersWithCharacters,
          params: room.params.toJson(),
        });

        // Assign after setup so mid-setup state changes don't serialize an uninitialized game.
        room.game = game;
        room.gameCount++;
        attachGameEventListeners(room);

        if (!isRoomWithGame(room)) {
          return callback({ status: 400, error: "Game not found" });
        }

        roomManager.attachGameRecordListeners(room);
        roomManager.recordGameStart(room);

        for (const user of room.users) {
          const socket = user.socket;
          leaveCurrentStep(socket);
          enterGameStep(socket, room, user);
        }
        sendRoomChangedToAll(room);
        await game.atGameStartDecisions();

        return callback({ status: 200 });
      }),
    );
  }
};
