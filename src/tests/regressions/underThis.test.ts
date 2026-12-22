import { ItemCard, LootCard } from "@/models/cards";
import { dischargeEachItemsAndRemoveCoins, emptyHands, setupTestGame } from "@/tests/testHelpers";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "@/models/entities/player";
import { Game } from "@/models/game";

// Cards put under a card not in a slot are outside the game (rules, Outside the Game). Friendly Ball's "put a monster from
// under this" only takes a monster; and a card that moves to another zone is a new object (rules, Game Zones): the cards
// that were under it are no longer under it.
describe("cards under a card", () => {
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
        // Friendly Ball's second mode ("put a monster from under this"), player 2 for Rusty Spoons, else the first option.
        game.select = (async (_p: Player, _min: number, max: number, options: unknown[]) => {
            // Friendly Ball's two modes (choice objects, not cards or players).
            const modes = options.length === 2 && options.every(o => typeof o === "object" && o !== null && !(o instanceof Player) && (o as { slug?: string }).slug === undefined);
            const pick = modes ? options[1] : options.find(o => o === player2) ?? options[0];
            return { selected: max === 0 || pick === undefined ? [] : [pick], remaining: [] };
        }) as never;
    });

    it("? Card copying Rusty Spoons, then played again copying Friendly Ball: the loot card under the first one stays outside the game", async () => {
        const question = game.obtainCard("fsp2-questionmark_card") as LootCard;
        const spoons = game.obtainCard("rwz-rusty_spoons") as ItemCard;
        const ball = game.obtainCard("r-friendly_ball") as ItemCard;
        const moon = game.obtainCard("b2-xviii_the_moon") as LootCard;
        game.cardHandler.addInPlay(player2, spoons);
        game.cardHandler.addInPlay(player2, ball);
        game.cardHandler.addCardToHand(player2, moon);
        game.cardHandler.addCardToHand(player1, question);
        await game.actions.playCard(player1, player1.hand.length - 1, [spoons]);
        await game.resolveEntireStack();
        expect(game.outsideGameCards).toContain(moon); // under the ? Card
        expect(game.decks.loot.discard.includes(question)).toBe(true);
        expect(question.tags.underThis ?? []).toHaveLength(0); // a new object in the discard

        game.cardHandler.addCardToHand(player1, question);
        await game.actions.playCard(player1, player1.hand.length - 1, [ball]);
        await game.resolveEntireStack();
        expect(game.outsideGameCards).toContain(moon);
        expect(game.decks.monster.cards.includes(moon as never)).toBe(false);
        expect(game.monsters.some(m => m.card === (moon as never))).toBe(false);
    });

    it("an item holding a loot card under it then copying Friendly Ball's ability: no loot card is put into a monster slot", async () => {
        const placebo = game.obtainCard("b2-placebo") as ItemCard;
        const ball = game.obtainCard("r-friendly_ball") as ItemCard;
        const moon = game.obtainCard("b2-xviii_the_moon") as LootCard;
        game.cardHandler.addInPlay(player1, placebo);
        game.cardHandler.addInPlay(player2, ball);
        // As Rusty Spoons' ability does (Placebo copying it can't: it is a starting item, eternal).
        game.cardHandler.putXUnderY(placebo, moon);
        const monstersBefore = game.monsters.map(m => m.card.slug);
        game.cardHandler.recharge(placebo);
        await game.activateItem(player1, placebo, [ball], "tap");
        await game.resolveEntireStack();
        expect(game.outsideGameCards).toContain(moon);
        expect(placebo.tags.underThis).toContain(moon);
        expect(game.monsters.map(m => m.card.slug)).toEqual(monstersBefore);
    });
});
