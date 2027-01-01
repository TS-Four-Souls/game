import { describe, expect, it } from "bun:test";
import { GameError } from "@/models/GameError";
import { problemSignature } from "./fuzzSignature";

describe("fuzz problem signatures", () => {
    it("are the same for the same bug in two games, whatever the card, player, numbers and lines", () => {
        const a = "LOGGED ERROR card effect Fuzz c12 917 ISSUER Player 4 EFFECT \"deal 4 damage to up to 3 monsters or players, then kill a player.\" : its resolution stopped: undefined is not an object (evaluating 'ent.isDead') <-     at isAlive (/mnt/c/fos/game/src/models/entities/entity.ts:120:9) <-     at kill (/mnt/c/fos/game/src/models/effects/activeEffect.ts:88:3)";
        const b = "LOGGED ERROR card effect Fuzz c3 12 ISSUER Player 2 EFFECT \"kill a player.\" : its resolution stopped: undefined is not an object (evaluating 'ent.isDead') <-     at isAlive (/mnt/c/fos/game/src/models/entities/entity.ts:131:9)";
        expect(problemSignature(a)).toBe(problemSignature(b));
        expect(problemSignature(a)).toBe("LOGGED ERROR card effect Fuzz c# # ISSUER player # EFFECT \"…\" : its resolution stopped: undefined is not an object (evaluating 'ent.isDead') @ isAlive (entity.ts)");
    });

    it("leave out the set's seed in a card's slug", () => {
        expect(problemSignature("DUPLICATE custom-fuzz231157-c12#917 in deck:monster and deck:monster | step 184 turn 4"))
            .toBe(problemSignature("DUPLICATE custom-fuzz225421-c15#920 in deck:monster and deck:monster | step 32 turn 1"));
    });

    it("differ for another message or another function", () => {
        const at = (fn: string) => `TEST THREW boom <-     at ${fn} (/x/game/src/models/game.ts:1:1)`;
        expect(problemSignature(at("startTurn"))).not.toBe(problemSignature(at("endTurn")));
        expect(problemSignature("STALL no progress")).not.toBe(problemSignature("INVARIANT card in two places"));
        expect(problemSignature("INVARIANT card in two places")).toBe("INVARIANT card in two places");
    });

    it("tell an engine error made with GameError.behavior by where it was thrown, as one made with new GameError", () => {
        // As the fuzz reports a logged error (customSetFuzz.ts isolated): the message, then the first frames.
        const problem = (f: () => never) => {
            try { f(); } catch (e) {
                const error = e as Error;
                return `LOGGED ERROR ${error.message} <- ${error.stack!.split("\n").filter(l => /^\s+at /.test(l)).slice(0, 5).join(" <- ")}`;
            }
            return "";
        };
        function throwsBehavior(): never { throw GameError.behavior("Invalid target player for swapNonEternalItemsEffect"); }
        function throwsNew(): never {
            throw new GameError("Invalid target player for swapNonEternalItemsEffect", { key: "error.behaviorError", interpolates: { error: "" } });
        }
        expect(problemSignature(problem(throwsBehavior))).toBe("LOGGED ERROR Invalid target player for swapNonEternalItemsEffect @ throwsBehavior (fuzzSignature.test.ts)");
        expect(problemSignature(problem(throwsNew))).toBe("LOGGED ERROR Invalid target player for swapNonEternalItemsEffect @ throwsNew (fuzzSignature.test.ts)");
    });
});
