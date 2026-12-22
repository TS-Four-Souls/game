import type { ItemCard, LootCard } from "@/models/cards";
import { beforeEach, describe, expect, it } from "bun:test";
import type { Player } from "../../models/entities/player";
import type { Game } from "../../models/game";
import { setupTestGame } from "../testHelpers";

// "The first time ... each turn" abilities kept their memory in the listener's closure: subscribing the abilities again
// (a change of control and back, within the same turn) made a new listener, unused, and gave a second use.
describe("first time each turn abilities, after a change of control and back", () => {
    let game: Game;
    let player1: Player;
    let player2: Player;

    beforeEach(async () => {
        const setup = await setupTestGame({
            characters: ["fsp2-guppy", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-cod_worm", "b2-spider", "b2-conjoined_fatty", "b2-dip", "b2-leech", "b2-gurdy"],
            treasureDeck: ["b2-boomerang", "b2-guppys_head", "b2-blank_card", "b2-tech_x", "b2-the_battery", "b2-lucky_foot", "b2-mini_mush", "b2-spoon_bender"],
            bonusSouls: [],
            playerCount: 2,
            rooms: true,
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        game.resetStack();
        game.resetCallbacks();
    });

    async function drain(): Promise<void> {
        for (let i = 0; i < 30 && !game.stack.isEmpty(); i++)
            await game.actions.resolveStack();
    }

    function roundTrip(from: Player, to: Player, card: ItemCard | LootCard): void {
        game.cardHandler.removeInPlay(from, card as ItemCard, false, true);
        game.cardHandler.addInPlay(to, card as ItemCard, true);
        game.cardHandler.removeInPlay(to, card as ItemCard, false, true);
        game.cardHandler.addInPlay(from, card as ItemCard, true);
    }

    it("fsp2-poker_chip: the first ¢ gain of your turn only", async () => {
        const chip = game.obtainCard("fsp2-poker_chip") as LootCard;
        game.cardHandler.addCardToHand(player1, chip);
        const coins = player1.coins;
        game.random = () => 3 / 6 - 0.001; // roll 3: "gain 1¢ instead"
        await game.actions.playCard(player1, player1.hand.length - 1, []);
        await drain();
        expect(player1.inPlay.includes(chip as never)).toBe(true);
        game.gainCoins(player1, 1000, "debug");
        await drain();
        expect(player1.coins).toBe(coins + 1);
        roundTrip(player1, player2, chip);
        game.gainCoins(player1, 10, "debug");
        await drain();
        expect(player1.coins).toBe(coins + 11);
    });

    it("r-tick: the first kill of your turn only", async () => {
        const tick = game.obtainCard("r-tick") as LootCard;
        game.cardHandler.addCardToHand(player1, tick);
        game.actions.playCard(player1, 0, []);
        await drain();
        game.entityHandler.kill(player1, game.monsters[0]!, { card: tick, visualEffectBox: undefined });
        await drain();
        expect(player1.attackThisTurn).toBe(2); // "you may attack an additional time this turn"
        roundTrip(player1, player2, tick);
        game.entityHandler.kill(player1, game.monsters[1]!, { card: tick, visualEffectBox: undefined });
        await drain();
        expect(player1.attackThisTurn).toBe(2);
    });

    it("r-gnawed_leaf: cancels the first loot card that targets you each turn only", async () => {
        const leaf = game.obtainCard("r-gnawed_leaf") as ItemCard;
        game.cardHandler.addInPlay(player2, leaf);
        let prompts = 0;
        const select = game.select.bind(game);
        game.select = (async (player: Player, min: number, max: number, options: unknown[], ...rest: unknown[]) => {
            if ((rest[0] as { key?: string } | undefined)?.key === "pending.useItemEffect" && options.includes(leaf))
                prompts++;
            return (select as (...a: unknown[]) => unknown)(player, min, max, options, ...rest);
        }) as typeof game.select;
        const first = game.obtainCard("b2-xiii_death") as LootCard;
        game.cardHandler.addCardToHand(player1, first);
        game.actions.playCard(player1, 0, [player2]);
        await drain();
        expect(prompts).toBe(1);
        expect(player2.isDead).toBe(false); // cancelled
        roundTrip(player2, player1, leaf);
        const second = game.obtainCard("b2-bomb") as LootCard; // "Deal 1 damage to a monster or player."
        game.cardHandler.addCardToHand(player1, second);
        game.actions.playCard(player1, player1.hand.cards.indexOf(second), [player2]);
        await drain();
        expect(prompts).toBe(1); // not asked again: used this turn
    });
});
