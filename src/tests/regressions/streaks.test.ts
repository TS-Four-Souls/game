import { ItemCard } from "@/models/cards";
import { dischargeEachItemsAndRemoveCoins, emptyHands, setupTestGame } from "@/tests/testHelpers";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "@/models/entities/player";
import { Game } from "@/models/game";

// "The same result twice in a row": a streak goes on as the card's abilities are subscribed again for the same controller
// (a flip, abilities lost and regained, a number changed); a change of control starts a new one, even back to the same player.
describe("streaks of the same result twice in a row", () => {
    let game: Game;
    let player1: Player;
    let player2: Player;

    beforeEach(async () => {
        const setup = await setupTestGame({ characters: ["b2-samson", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"], treasureDeck: ["b2-blank_card"] });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        dischargeEachItemsAndRemoveCoins(game);
        emptyHands(game);
    });

    const roll = async (player: Player, card: ItemCard, value: number): Promise<void> => {
        game.random = () => value / 6 - 0.01;
        game.rollDice(player, card);
        await game.resolveEntireStack();
    };
    const resubscribe = (card: ItemCard, player: Player): void => {
        card.unsubscribeAbilities();
        card.resubscribe(() => player);
    };
    const giveTo = (card: ItemCard, from: Player, to: Player): void => {
        game.cardHandler.removeInPlay(from, card, false, true);
        game.cardHandler.addInPlay(to, card, true);
    };

    describe("g2-fruitcake (a player rolls the same result twice in a row)", () => {
        let cake: ItemCard;
        beforeEach(() => {
            cake = game.obtainCard("g2-fruitcake") as ItemCard;
            game.cardHandler.addInPlay(player1, cake);
            cake.charged = false;
        });

        it("goes on as its abilities are subscribed again for the same controller", async () => {
            await roll(player2, cake, 3);
            resubscribe(cake, player1);
            await roll(player2, cake, 3);
            expect(cake.charged).toBe(true);
        });

        it("a change of control starts a new streak", async () => {
            await roll(player2, cake, 3);
            giveTo(cake, player1, player2);
            await roll(player2, cake, 3);
            expect(cake.charged).toBe(false);
            await roll(player2, cake, 3);
            expect(cake.charged).toBe(true);
        });

        it("a change of control and back starts a new streak", async () => {
            await roll(player2, cake, 3);
            giveTo(cake, player1, player2);
            giveTo(cake, player2, player1);
            await roll(player2, cake, 3);
            expect(cake.charged).toBe(false);
        });
    });

    describe("rwz-girlfriend (you roll the same result twice in a row on your turn)", () => {
        let girlfriend: ItemCard;
        beforeEach(() => {
            girlfriend = game.obtainCard("rwz-girlfriend") as ItemCard;
            game.cardHandler.addInPlay(player1, girlfriend);
        });
        const counters = (): number => girlfriend.counters.getCounter("normal").value;

        it("goes on as its abilities are subscribed again for the same controller", async () => {
            await roll(player1, girlfriend, 3);
            resubscribe(girlfriend, player1);
            await roll(player1, girlfriend, 3);
            expect(counters()).toBe(1);
        });

        it("a change of control and back starts a new streak", async () => {
            await roll(player1, girlfriend, 3);
            giveTo(girlfriend, player1, player2);
            giveTo(girlfriend, player2, player1);
            await roll(player1, girlfriend, 3);
            expect(counters()).toBe(0);
            await roll(player1, girlfriend, 3);
            expect(counters()).toBe(1);
        });
    });
});
