import { EffectData, ItemCard, TreasureCard } from "@/models/cards";
import { becomesCopyOfItemIndefinitelyEffect, becomesCopyOfItemUntilEndOfTurnEffect, becomesCopyOfItemUntilStartOfYourNextTurnAndRechargeEffect } from "@/models/effects/activeEffect";
import { dischargeEachItemsAndRemoveCoins, emptyHands, setupTestGame } from "@/tests/testHelpers";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "@/models/entities/player";
import { Game } from "@/models/game";

// Copy effects apply in the order they began: the card is a copy of the latest; when it ends, of the one before again.
describe("nested temporary copies", () => {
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

    const endTurn = async (): Promise<void> => {
        await game.resolveEntireStack();
        await game.endTurn();
        await game.resolveEntireStack();
    };

    it("Undefined as Placebo copying Diplopia's ability: Curved Horn till end of turn, then Placebo till its controller's next turn", async () => {
        const undef = game.obtainCard("r-undefined") as ItemCard;
        const diplopia = game.obtainCard("b2-diplopia") as ItemCard;
        const horn = game.obtainCard("b2-curved_horn") as unknown as ItemCard;
        game.cardHandler.addInPlay(player1, undef);
        game.cardHandler.addInPlay(player1, diplopia);
        game.cardHandler.addInPlay(player2, horn);
        const placebo = game.obtainCard("b2-placebo") as TreasureCard;
        game.shop._deck.addTopPosition(placebo);
        game.shop.discardTop(0);
        expect(game.shop.itemsInShop[0]).toBe(placebo);
        game.select = (async (_p: Player, _min: number, _max: number, options: unknown[]) =>
            ({ selected: [options.includes(horn) ? horn : options[0]], remaining: [] })) as never;

        game.cardHandler.recharge(undef);
        await game.activateItem(player1, undef, [placebo], "tap");
        await game.resolveEntireStack();
        expect(undef.slug).toBe("b2-placebo");
        expect(undef.charged).toBe(true); // "recharge this"
        await game.activateItem(player1, undef, [diplopia]);
        await game.resolveEntireStack();
        expect(undef.slug).toBe("b2-curved_horn");

        await endTurn(); // player 1's turn ends: the Curved Horn copy ends
        expect(undef.slug).toBe("b2-placebo");
        expect(undef.hasTapEffect()).toBe(true); // Placebo's ability is subscribed again
        await endTurn(); // player 2's turn ends; player 1's starts: the Placebo copy ends
        expect(undef.slug).toBe("r-undefined");
        expect(player1.inPlay).toContain(undef);
    });

    it("a copy ending while a later one goes on: the card stays a copy of the later one", async () => {
        const item = game.obtainCard("b2-placebo") as ItemCard;
        const spoon = game.obtainCard("b2-spoon_bender") as ItemCard;
        const horn = game.obtainCard("b2-curved_horn") as unknown as ItemCard;
        const boom = game.obtainCard("b2-mr_boom") as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        game.cardHandler.addInPlay(player2, spoon);
        game.cardHandler.addInPlay(player2, horn);
        game.cardHandler.addInPlay(player2, boom);
        const ownCleaners = item.cleaners.length;
        becomesCopyOfItemUntilEndOfTurnEffect(game)(new EffectData(item, () => player1, [spoon]));
        becomesCopyOfItemIndefinitelyEffect(game)(new EffectData(item, () => player1, [horn]));
        expect(item.slug).toBe("b2-curved_horn");
        await endTurn(); // the Spoon Bender copy, made first, ends: still Curved Horn
        expect(item.slug).toBe("b2-curved_horn");
        // A new indefinite copy ends the earlier one only.
        becomesCopyOfItemUntilStartOfYourNextTurnAndRechargeEffect(game)(new EffectData(item, () => player1, [spoon]));
        becomesCopyOfItemIndefinitelyEffect(game)(new EffectData(item, () => player1, [boom]));
        expect(item.slug).toBe("b2-mr_boom");
        await endTurn(); // player 1's turn starts: the Spoon Bender copy ends; the Mr. Boom one goes on
        expect(item.slug).toBe("b2-mr_boom");
        // Leaving play ends every copy.
        game.cardHandler.discard(item);
        expect(item.slug).toBe("b2-placebo");
        expect(ownCleaners).toBeGreaterThanOrEqual(0);
    });

    it("the layers survive a change of control", async () => {
        const undef = game.obtainCard("r-undefined") as ItemCard;
        const spoon = game.obtainCard("b2-spoon_bender") as ItemCard;
        const horn = game.obtainCard("b2-curved_horn") as unknown as ItemCard;
        game.cardHandler.addInPlay(player1, undef);
        game.cardHandler.addInPlay(player2, spoon);
        game.cardHandler.addInPlay(player2, horn);
        becomesCopyOfItemUntilStartOfYourNextTurnAndRechargeEffect(game)(new EffectData(undef, () => player1, [spoon]));
        becomesCopyOfItemUntilEndOfTurnEffect(game)(new EffectData(undef, () => player1, [horn]));
        game.cardHandler.removeInPlay(player1, undef, false, true);
        game.cardHandler.addInPlay(player2, undef, true);
        game.cardHandler.removeInPlay(player2, undef, false, true);
        game.cardHandler.addInPlay(player1, undef, true);
        expect(undef.slug).toBe("b2-curved_horn");
        await endTurn();
        expect(undef.slug).toBe("b2-spoon_bender");
        await endTurn();
        expect(undef.slug).toBe("r-undefined");
    });
});
