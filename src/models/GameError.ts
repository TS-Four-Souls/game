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

  /**
   * The error a check's refusal (Refusal) is thrown as, when the check is asked to throw: `throw GameError.refused(r)`.
   * Its stack starts where it is thrown, as with GameError.behavior. (Not `return capability(…)`-style helpers that throw:
   * a call in tail position drops its caller's frame, so the stack would start elsewhere.)
   */
  static refused(refused: Refusal): GameError {
    const error = new GameError(refused.message, refused.translation);
    Error.captureStackTrace?.(error, GameError.refused);
    return error;
  }

  get translation(): SerializedTranslation | undefined {
    return this._translation;
  }
}

/**
 * Why a check says no: the message of the GameError thrown for it (logs, tests) and what players read. A check answers
 * with one, or undefined for yes, rather than throwing it: an error's stack trace costs far more than the check, and the
 * state sent to each player asks dozens of them. `a() ?? b()` is the first refusal of a then b.
 */
export interface Refusal {
  readonly message: string;
  readonly translation: SerializedTranslation;
}

export const refusal = (message: string, translation: SerializedTranslation): Refusal => ({ message, translation });
