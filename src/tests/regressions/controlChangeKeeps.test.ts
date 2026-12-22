import type { ItemCard } from "@/models/cards";
import { Animated } from "@/models/entities/animated";
import { Player } from "@/models/entities/player";
import { Game } from "@/models/game";
import { dischargeEachItemsAndRemoveCoins, emptyHands, setupTestGame } from "@/tests/testHelpers";
import { describe, expect, it } from "bun:test";

// A change of control isn't leaving play (rules): what an item has keeps going, and isn't applied a second time.
describe("a change of control and back keeps what the item has", () => {
    const roundTrip = (game: Game, item: ItemCard, from: Player, to: Player): void => {
        game.cardHandler.removeInPlay(from, item, false, true);
        game.cardHandler.addInPlay(to, item, true);
        game.cardHandler.removeInPlay(to, item, false, true);
        game.cardHandler.addInPlay(from, item, true);
    };

    it("r-glitch with the gained abilities of an item that can be attacked (Punching Bag): the combat it is in goes on", async () => {
        const { game, player1, player2 } = await setupTestGame({ characters: ["b2-samson", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"] });
        const p2 = player2!;
        dischargeEachItemsAndRemoveCoins(game);
        emptyHands(game);
        await game.resolveEntireStack();
        const glitch = game.obtainCard("r-glitch") as ItemCard;
        game.cardHandler.addInPlay(p2, glitch);
        game.cardHandler.gainAbilities(p2, glitch, game.obtainCard("r-punching_bag") as ItemCard, true); // lasting, as Glitch's ability makes it
        const entity = glitch.entity;
        expect(entity).toBeInstanceOf(Animated);
        game.actions.declareAttack(player1);
        await game.actions.declareAttackOnEntity(player1, entity!);
        expect(entity!.isEngagedInCombat).toBe(true);
        roundTrip(game, glitch, p2, player1);
        expect(glitch.entity).toBe(entity);
        expect(entity!.attackable).toBe(true);
        expect(entity!.isEngagedInCombat).toBe(true);
        expect(player1.isEngagedInCombat).toBe(true);
    });

    it("rwz-ball_of_tumors' LV2 '+1 loot play on your turn' while the game is set up: not given by a change of control, given as the first turn starts", async () => {
        const { game, player1, player2 } = await setupTestGame({ characters: ["rwz-ash", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"] });
        await game.resolveEntireStack();
        const ball = player1.inPlay.find(c => c.slug === "rwz-ball_of_tumors") as ItemCard;
        expect(game.currentPlayer).toBe(player1);
        // As before the first turn starts (starting items enter play then).
        (game as unknown as { _turnStep: string })._turnStep = "settingUp";
        roundTrip(game, ball, player1, player2!); // its abilities subscribed as while the game is set up
        player1.remainingLootPlay = 0;
        roundTrip(game, ball, player1, player2!);
        expect(player1.remainingLootPlay).toBe(0);
        await game.startTurn();
        await game.resolveEntireStack();
        expect(player1.remainingLootPlay).toBe(game.gameParameters.lootPlayPerTurn.value + 1);
    });
});
