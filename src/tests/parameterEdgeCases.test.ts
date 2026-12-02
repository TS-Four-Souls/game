import { ItemCard } from "@/models/cards";
import { setupTestGame } from "@/tests/testHelpers";
import { describe, expect, it } from "bun:test";

describe("Game parameter edge cases", () => {
    it("fewer than 3 bonus souls configured: the game uses those available instead of ending", async () => {
        const { game } = await setupTestGame({ characters: ["b2-isaac", "b2-cain"] });
        const deck = game.decks.bsoul;
        while (deck._order!.length > 2) deck.draw();

        game.cardHandler.initializeBonusSouls();

        expect(game.isGameOver).toBe(false);
        expect(game.cardHandler.bonusSouls?.length).toBe(2);
    });

    it("with coin donation disabled, a voluntary gift is refused but a card can still force a transfer", async () => {
        const { game, player1, player2 } = await setupTestGame({
            characters: ["b2-isaac", "b2-cain"],
            parameters: new Map([["allowCoinDonation", false]]),
        });
        expect(game.gameParameters.allowCoinDonation.value).toBe(false);
        player1.gainCoins(10);
        const coins1 = player1.coins;
        const coins2 = player2!.coins;

        await expect(game.giveCoins(player1, player2!, 3)).rejects.toThrow();

        const card = game.shop.cardsOnTop[0] as ItemCard; // any card standing for the effect forcing the transfer
        expect(await game.giveCoins(player1, player2!, 3, card)).toBe(true);
        expect(player1.coins).toBe(coins1 - 3);
        expect(player2!.coins).toBe(coins2 + 3);
    });
});
