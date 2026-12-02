import { ItemCard } from "@/models/cards";
import { setupTestGame } from "@/tests/testHelpers";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "../models/entities/player";
import { Game } from "../models/game";

// Rulebook (Purchasing): if the player can't pay for the target they choose, the purchase ends and they fail to purchase.
// So after declaring a purchase, a player may back out when at least one target is unaffordable.
describe("Backing out of a declared purchase", () => {
    let game: Game;
    let player: Player;

    beforeEach(async () => {
        const setup = await setupTestGame({
            characters: ["b2-samson", "b2-isaac"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
        });
        game = setup.game;
        await game.resolveEntireStack();
        player = game.currentPlayer;
    });

    it("is refused when every target is affordable", () => {
        player.gainCoins(20 - player.coins);
        game.actions.declarePurchase(player);
        expect(() => game.actions.cancelPurchase(player)).toThrow();
        expect(player.isEngagedInPurchase).toBe(true);
    });

    it("is allowed when nothing is affordable", () => {
        player.gainCoins(3 - player.coins);
        game.actions.declarePurchase(player);
        game.actions.cancelPurchase(player);
        expect(player.isEngagedInPurchase).toBe(false);
    });

    it("is allowed when shop items are affordable thanks to a discount but the top of the treasure deck isn't", () => {
        const steamySale = game.obtainCard("b2-steamy_sale") as ItemCard; // "Shop items you purchase cost 5¢ less."
        game.cardHandler.addInPlay(player, steamySale);
        player.gainCoins(6 - player.coins);
        game.actions.declarePurchase(player);
        expect(game.actions.canPurchase(player, 0)).toBe(true);
        expect(game.actions.canPurchase(player, "top")).not.toBe(true);

        game.actions.cancelPurchase(player);
        expect(player.isEngagedInPurchase).toBe(false);
    });
});
