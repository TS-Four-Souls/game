import { ItemCard, MonsterCard } from "@/models/cards";
import { EffectOnStack } from "@/models/stackElement";
import { setupTestGame } from "@/tests/testHelpers";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "../models/entities/player";
import { Game } from "../models/game";

// Rulebook (Triggered Abilities): abilities triggered at the same time controlled by the game are put on the stack first,
// in an order chosen by the active player, then those controlled by players in turn order starting from the active player.
// The stack resolves last in first out: the other players' abilities resolve first and the game's last.
describe("Simultaneous triggered abilities are put on the stack game first, then players in turn order", () => {
    let game: Game;
    let player1: Player;
    let player2: Player;

    beforeEach(async () => {
        const setup = await setupTestGame({
            characters: ["b2-samson", "b2-isaac"],
            monsters: ["b2-holy_squirt", "b2-fatty"], // Holy Squirt: "Each time a player rolls a ❺, they loot 1."
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        // Eye of Greed: "Each time a player rolls a ❺, gain 3¢."
        const eye1 = game.shop.obtainCard("b2-eye_of_greed") as ItemCard;
        const eye2 = game.cardHandler.copyCard(eye1, player2) as ItemCard;
        game.cardHandler.addInPlay(player1, eye1);
        game.cardHandler.addInPlay(player2, eye2);
    });

    const triggersFromBottom = (): (Player | "game")[] =>
        game.stack.elements
            .filter((el): el is EffectOnStack => el instanceof EffectOnStack)
            .map((el) => game.stack.controllerOf(el));

    async function rollAFive(roller: Player): Promise<void> {
        const roll = game.rollDice(roller, game.monsters[1]!.card);
        roll.value = 5;
        await game.actions.resolveStack();
    }

    it("on player 1's turn: game, then player 1, then player 2 (player 2's resolves first)", async () => {
        expect(game.currentPlayer).toBe(player1);
        await rollAFive(player2);
        expect(triggersFromBottom()).toEqual(["game", player1, player2]);
    });

    it("on player 2's turn: game, then player 2, then player 1", async () => {
        await game.endTurn();
        await game.resolveEntireStack();
        expect(game.currentPlayer).toBe(player2);
        await rollAFive(player1);
        expect(triggersFromBottom()).toEqual(["game", player2, player1]);
    });

    it("the active player orders the game's abilities", async () => {
        // A second ❺ monster: the two game abilities form a group the active player can reorder.
        const squirt2 = game.cardHandler.copyCard(game.monsters[0]!.card) as MonsterCard;
        game.decks.monster.addTopPosition(squirt2);
        game.encounters.draw(1);
        await rollAFive(player2);
        const gameAbilities = game.stack.elements.filter((el): el is EffectOnStack => el instanceof EffectOnStack && game.stack.controllerOf(el) === "game");
        expect(gameAbilities.length).toBe(2);
        expect(gameAbilities.every((el) => el.reordering?.ownerId === player1.id)).toBe(true);
        expect(game.stack.elements.indexOf(gameAbilities[1]!)).toBeLessThan(game.stack.elements.findIndex((el) => el instanceof EffectOnStack && game.stack.controllerOf(el) === player1));
    });
});
