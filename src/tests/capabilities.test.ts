import { describe, expect, it } from "bun:test";
import type { SerializedTranslation } from "@/shared/api";
import { GameError } from "@/models/GameError";
import { Monster } from "@/models/entities/monster";
import { toSerializedTranslation } from "@/utils/translation";
import { problemSignature } from "./fuzzSignature";
import { setupStandardTestGame } from "./testHelpers";

/** What a check throws when asked to: the error's class, message and translation. */
const thrown = (check: () => unknown): { error: unknown; message?: string; translation?: SerializedTranslation } => {
    try {
        check();
    } catch (error) {
        return { error, message: (error as Error).message, translation: (error as GameError).translation };
    }
    throw new Error("the check did not throw");
};

/** A refusal: answered with what players read, thrown as a GameError with its message. */
const expectRefusal = (check: (shouldThrow: boolean) => unknown, message: string, translation: SerializedTranslation) => {
    expect(check(false)).toEqual(translation);
    const { error, ...said } = thrown(() => check(true));
    expect(error).toBeInstanceOf(GameError);
    expect(said).toEqual({ message, translation });
};

describe("\"can I?\" checks", () => {
    it("answer each refusal with what players read, and throw it as a GameError with its message when asked", async () => {
        const { game, player1, player2: second } = await setupStandardTestGame();
        const player2 = second!;
        const [current, other] = game.currentPlayer === player1 ? [player1, player2] : [player2, player1];
        const a = game.actions;

        expectRefusal(t => a.canEndTurn(other, t), "Not your turn", toSerializedTranslation("error.notYourTurn"));
        expectRefusal(t => a.canRollDice(current, t), "You are not currently engaged in combat", toSerializedTranslation("error.notEngagedInCombat"));
        expectRefusal(t => a.canPurchase(current, 0, t), "You are not currently engaged in purchase", toSerializedTranslation("error.notEngagedInPurchase"));
        expectRefusal(t => a.canDeclareAttackOnEntity(current, "topDeck", t), "You have not declared an attack.", toSerializedTranslation("capability.attackNotDeclared"));
        expectRefusal(t => a.canResolve(current, t), "The stack is empty", toSerializedTranslation("error.stackIsEmpty"));

        current.remainingLootPlay = 0;
        expectRefusal(t => a.canPlayCard(current, t), "You have no remaining loot play this turn.", toSerializedTranslation("error.noRemainingLootPlayThisTurn"));

        const attacks = current.attackThisTurn;
        current.attackThisTurn = 0;
        expectRefusal(t => a.canDeclareAttack(current, t), "You have no remaining attacks this turn.", toSerializedTranslation("capability.noAttacksRemainingForPlayer"));
        current.attackThisTurn = attacks;

        // A card's ability that forbids attacking: its reason, no message of its own.
        const forbid = (data: { canDeclare: boolean[]; reason: SerializedTranslation[] }) => {
            data.canDeclare[0] = false;
            data.reason.push(toSerializedTranslation("capability.cannotActivateThisTurn"));
        };
        const off = game.emitter.on("on:can:declare:attack", forbid as never);
        expectRefusal(t => a.canDeclareAttack(current, t), "", toSerializedTranslation("capability.cannotActivateThisTurn"));
        off();

        current.remainingPurchaseThisTurn = 0;
        expectRefusal(t => a.canDeclarePurchase(current, t), "You have no remaining purchase this turn.", toSerializedTranslation("capability.noRemainingPurchase"));
        current.remainingPurchaseThisTurn = 1;
        a.declarePurchase(current);
        expectRefusal(t => a.canPurchase(current, 99, t), "Invalid shop index.", toSerializedTranslation("error.invalidShopIndex"));
        game.loseCoins(current, current.coins, true);
        const price = game.shop.priceAt(0, current)!;
        expectRefusal(t => a.canPurchase(current, 0, t), `Purchase failed. You need ${price} more coins.\n`, toSerializedTranslation("error.purchaseFailedNeedMoreCoins", { value: price }));
        expectRefusal(t => a.canDeclareAttack(current, t), "You are currently engaged in purchase", toSerializedTranslation("error.alreadyEngagedInPurchase"));
        expectRefusal(t => a.canEndTurn(current, t), "You are currently engaged in purchase", toSerializedTranslation("error.alreadyEngagedInPurchase"));
    });

    it("answer with the assertions' refusals as the assertions throw them", async () => {
        const { game, player1 } = await setupStandardTestGame();
        const s = game.assert;
        expectRefusal(t => s.positiveNumber(-1, t), "Number is negative.", toSerializedTranslation("error.numberIsNegative"));
        expectRefusal(t => s.stackNotEmpty(t), "The stack is empty", toSerializedTranslation("error.stackIsEmpty"));
        expectRefusal(t => s.gameNotStarted(t), "Game already started", toSerializedTranslation("error.gameAlreadyStarted"));
        expectRefusal(t => s.playerIdAvailable(player1.id, t), `Player ${player1.id} already exists`, toSerializedTranslation("error.playerAlreadyExists", { player: player1.id }));
        expectRefusal(t => s.currentPlayerIsEngagedInCombat(t), "You are not currently engaged in combat", toSerializedTranslation("error.notEngagedInCombat"));
        expect(s.gameOngoing(false)).toBe(game.turnHandler.round);
        game.isGameOver = true;
        // The fuzz tells a finished game by this message (customSetFuzz.ts).
        expectRefusal(t => s.gameOngoing(t), "Game is over. You must leave.", toSerializedTranslation("error.gameOver"));
        expect(thrown(() => game.detailedStateJSON(player1)).message).toBe("Game is over. You must leave.");
        expectRefusal(t => game.actions.canEndTurn(player1, t), "Game is over. You must leave.", toSerializedTranslation("error.gameOver"));
    });

    it("answer \"unknown reason\" for what a check throws itself, and let it through when asked to throw", async () => {
        const { game, player1, player2: second } = await setupStandardTestGame();
        const player2 = second!;
        const current = game.currentPlayer === player1 ? player1 : player2;
        const bug = new TypeError("a listener's bug");
        const off = game.emitter.on("on:can:declare:attack", (() => { throw bug; }) as never);
        expect(game.actions.canDeclareAttack(current)).toEqual(toSerializedTranslation("capability.unknownReason"));
        expect(thrown(() => game.actions.canDeclareAttack(current, true)).error).toBe(bug);
        off();
        // A GameError without a translation: unknown reason too. Whether one can attack an entity logs it.
        const noTranslation = new GameError("no translation", undefined as never);
        current.canAttackThisEntity = () => { throw noTranslation; };
        game.actions.declareAttack(current);
        const monster = game.attackableEntities.find(e => e instanceof Monster)!;
        const logged: unknown[][] = [];
        const consoleError = console.error;
        console.error = (...args: unknown[]) => void logged.push(args);
        try {
            expect(game.actions.canDeclareAttackOnEntity(current, monster)).toEqual(toSerializedTranslation("capability.unknownReason"));
        } finally {
            console.error = consoleError;
        }
        expect(logged).toEqual([["Error in canDeclareAttackOnEntity:", noTranslation]]);
    });

    it("throw a refusal from where it was asked: the fuzz tells problems apart by that first frame", async () => {
        const { game } = await setupStandardTestGame();
        const signature = (check: () => unknown) => {
            const error = thrown(check).error as Error;
            return problemSignature(`LOGGED ERROR ${error.message} <- ${error.stack!.split("\n").filter(l => /^\s+at /.test(l)).slice(0, 5).join(" <- ")}`);
        };
        expect(signature(() => game.assert.positiveNumber(-1))).toBe("LOGGED ERROR Number is negative. @ positiveNumber (assertHandler.ts)");
        expect(signature(() => game.assert.stackNotEmpty())).toBe("LOGGED ERROR The stack is empty @ stackNotEmpty (assertHandler.ts)");
        const current = game.currentPlayer;
        current.remainingLootPlay = 0;
        expect(signature(() => game.actions.canPlayCard(current, true))).toBe("LOGGED ERROR You have no remaining loot play this turn. @ canPlayCard (actionHandler.ts)");
    });
});
