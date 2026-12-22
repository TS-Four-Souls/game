const ROOM_ID_CHARACTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

/**
 * Generate a random ID with 6 alphanumeric characters, only uppercase letters and numbers.
 * isTaken: an ID it returns true for is drawn again (an ID in use would replace that room).
 */
export function generateRoomId(isTaken: (id: string) => boolean = () => false): string {
  let id: string;
  do {
    id = Array.from({ length: 6 }, () => ROOM_ID_CHARACTERS[Math.floor(Math.random() * ROOM_ID_CHARACTERS.length)]).join("");
  } while (isTaken(id));
  return id;
}

export function generateUserId(): string {
  return crypto.randomUUID();
}

export function generateHistoryId(): string {
  return crypto.randomUUID();
}

export function generateAnimationId(): string {
  return crypto.randomUUID();
}