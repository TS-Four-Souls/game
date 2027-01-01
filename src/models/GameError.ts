import type { SerializedTranslation } from "../shared/api";
import { toSerializedTranslation } from "@/utils/translation";


export class GameError extends Error {
  private _translation?: SerializedTranslation;
  constructor(message: string, translation: SerializedTranslation) {
    super(message);
    this._translation = translation;
    this.name = "gameError";
  }

  /**
   * An error in the engine's own logic (not a request refused by the rules): players see its message as it is
   * ("error.behaviorError"). Thrown (`throw GameError.behavior(…)`), its stack starts where it was thrown, as with
   * `new GameError`: the fuzz tells problems apart by that first frame (fuzzSignature.ts).
   */
  static behavior(message: string): GameError {
    const error = new GameError(message, toSerializedTranslation("error.behaviorError", { error: message }));
    Error.captureStackTrace?.(error, GameError.behavior);
    return error;
  }

  get translation(): SerializedTranslation | undefined {
    return this._translation;
  }
}
