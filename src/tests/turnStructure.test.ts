import { EffectData, type TreasureCard } from "@/models/cards";
import * as active from "@/models/effects/activeEffect";
import * as passive from "@/models/effects/passiveEffect";
import { EndOfTurnOnStack, LootStepOnStack } from "@/models/stackElement";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "../models/entities/player";
import { Game } from "../models/game";
import { setupTestGame } from "./testHelpers";

// Rules, Turn Structure and Round.
let game: Game;
let p1: Player;
let p2: Player;

beforeEach(async () => {
    const s = await setupTestGame({
        characters: ["fsp2-guppy", "b2-lilith"],
        monsters: ["b2-fly", "b2-fatty"],
        monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
        playerCount: 2,
    });
    game = s.game;
    p1 = s.player1;
    p2 = s.player2!;
    game.resetStack();
    game.resetCallbacks();
});

async function drain(): Promise<void> {
    for (let i = 0; i < 30 && !game.stack.isEmpty(); i++)
        await game.actions.resolveStack();
}

describe("End phase (19)", () => {
    it("the hand-size discard (2) comes before the room step (3) and the end of till-end-of-turn effects (4)", async () => {
        const order: string[] = [];
        const select = game.select.bind(game);
        game.select = (async (...args: Parameters<Game["select"]>) => {
            if (args[5] === "maxHandSize") order.push("hand size");
            return select(...args);
        }) as Game["select"];
        const handleRoomChange = game.handleRoomChange.bind(game);
        game.handleRoomChange = async () => { order.push("room"); await handleRoomChange(); };
        game.emitter.on("till:turn:end", () => { order.push("till end of turn"); });

        expect(game.currentPlayer).toBe(p1);
        game.cardHandler.loot(p1, p1.maxHandSize + 2);
        await drain();
        await game.endTurn();
        await drain();
        expect(order.slice(0, 3)).toEqual(["hand size", "room", "till end of turn"]);
        expect(p1.hand.length).toBe(p1.maxHandSize);
    });
});

describe("Cancelling everything in the end phase (22)", () => {
    /** Ends p1's turn with Starter Deck's end-of-turn trigger ("loot 2") on the stack. */
    async function endTurnWithATrigger(): Promise<void> {
        game.cardHandler.addInPlay(p1, game.obtainCard("b2-starter_deck") as TreasureCard);
        game.cardHandler.loot(p1, 8);
        await drain();
        await game.endTurn();
        expect(game.isEndPhase).toBe(true);
        expect(game.stack.elements.some(el => !(el instanceof EndOfTurnOnStack))).toBe(true);
    }

    it("\"end the turn. cancel everything that hasn't resolved\" cancels the end-of-turn triggers; the end phase goes on", async () => {
        await endTurnWithATrigger();
        await active.endTurnAndResetStackEffect(game)(new EffectData(p2.character, () => p2, []));
        expect(game.stack.elements.every(el => el instanceof EndOfTurnOnStack)).toBe(true);
        await drain();
        expect(p1.hand.length).toBe(8); // Starter Deck's loot was cancelled
        expect(game.currentPlayer).toBe(p2);
        expect(game.isEndPhase).toBe(false);
    });

    it("\"cancel everything that hasn't resolved\" cancels the end-of-turn triggers; the end phase goes on", async () => {
        await endTurnWithATrigger();
        active.cancelStackEffect(game)(new EffectData(p2.character, () => p2, []));
        await drain();
        expect(p1.hand.length).toBe(8);
        expect(game.currentPlayer).toBe(p2);
    });
});

describe("Cancelling everything during the loot step (15)", () => {
    /** Ends p1's turn: p2's loot step waits on the stack. */
    async function toLootStep(): Promise<void> {
        await game.endTurn();
        for (let i = 0; i < 30 && !(game.stack.peek() instanceof LootStepOnStack); i++)
            await game.actions.resolveStack();
        expect(game.currentPlayer).toBe(p2);
        expect(game.stack.peek()).toBeInstanceOf(LootStepOnStack);
    }

    it("\"cancel everything that hasn't resolved\" keeps the loot step: the active player still loots", async () => {
        await toLootStep();
        const hand = p2.hand.length;
        active.cancelStackEffect(game)(new EffectData(p1.character, () => p1, []));
        expect(game.stack.peek()).toBeInstanceOf(LootStepOnStack);
        await drain();
        expect(p2.hand.length).toBe(hand + 1);
    });

    it("\"end the turn. cancel everything that hasn't resolved\" removes the loot step with the rest of the turn", async () => {
        await toLootStep();
        const hand = p2.hand.length;
        await active.endTurnAndResetStackEffect(game)(new EffectData(p1.character, () => p1, []));
        await drain();
        expect(p2.hand.length).toBe(hand);
        expect(game.currentPlayer).toBe(p1);
    });
});

describe("Rounds (21)", () => {
    async function activateCharacter(player: Player): Promise<void> {
        await game.activateItem(player, player.character, [], "tap");
        await drain();
    }

    async function nextTurn(): Promise<void> {
        await game.endTurn();
        await drain();
    }

    it("Focus LV2: a non-starting player's round starts with their own turn", async () => {
        // "The first time you activate your character each round, recharge it."
        passive.rechargeCharacterOnFirstActivationEachRoundEffect(game)(new EffectData(p2.character, () => p2, []));
        await nextTurn();
        expect(game.currentPlayer).toBe(p2);
        await activateCharacter(p2);
        expect(p2.character.charged).toBe(true);
        await activateCharacter(p2);
        expect(p2.character.charged).toBe(false);

        game.cardHandler.recharge(p2.character);
        await nextTurn(); // p1's turn starts the game's round 2, but p2's round goes on
        expect(game.currentPlayer).toBe(p1);
        await activateCharacter(p2);
        expect(p2.character.charged).toBe(false);

        await nextTurn(); // p2's next round
        await activateCharacter(p2);
        expect(p2.character.charged).toBe(true);
    });

    it("a player's round is relative to their own turn; skipped turns count, extra turns don't", async () => {
        const round = game.turnHandler.round;
        expect(game.turnHandler.roundOf(p1)).toBe(round);
        expect(game.turnHandler.roundOf(p2)).toBe(round - 1);
        game.addExtraTurn(p1);
        await nextTurn(); // p1's extra turn
        expect(game.currentPlayer).toBe(p1);
        expect(game.turnHandler.roundOf(p1)).toBe(round);
        expect(game.turnHandler.roundOf(p2)).toBe(round - 1);
        game.playerSkipNextTurn(p2);
        await nextTurn(); // p2's turn is skipped: their round starts, then p1's turn starts the next one
        expect(game.currentPlayer).toBe(p1);
        expect(game.turnHandler.roundOf(p2)).toBe(round);
        expect(game.turnHandler.roundOf(p1)).toBe(round + 1);
    });
});
