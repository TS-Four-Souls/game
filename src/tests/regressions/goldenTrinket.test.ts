import { ItemCard, LootCard } from "@/models/cards";
import { dischargeEachItemsAndRemoveCoins, emptyHands, setupTestGame } from "@/tests/testHelpers";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "@/models/entities/player";
import { Game } from "@/models/game";

// Found with the round-trip fuzz (inv-i229-1-289, inv-i287-8-1176): Golden Trinket kept the abilities an item with a gold
// counter had when they were copied, not those it had after Magic Marker changed one of its numbers (or after that
// change ended). A change of control and back copied them again, with the current number: the HP or roll bonus changed.
describe("r-golden_trinket having the abilities of an item whose number Magic Marker changes", () => {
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
        await game.resolveEntireStack();
    });

    const giveAndBack = (card: ItemCard): void => {
        game.cardHandler.removeInPlay(player1, card, false, true);
        game.cardHandler.addInPlay(player2, card, true);
        game.cardHandler.removeInPlay(player2, card, false, true);
        game.cardHandler.addInPlay(player1, card, true);
    };
    /** The item enters play, then Golden Trinket, which puts its gold counter on it. */
    const withGoldCounterOn = async (slug: string): Promise<{ trinket: ItemCard, item: ItemCard }> => {
        const item = game.obtainCard(slug) as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        await game.resolveEntireStack();
        const trinket = game.obtainCard("r-golden_trinket") as ItemCard;
        game.select = (async (_p: Player, _min: number, _max: number, options: unknown[]) =>
            ({ selected: [options.includes(item) ? item : options[0]], remaining: [] })) as never;
        game.cardHandler.addInPlay(player1, trinket);
        await game.resolveEntireStack();
        expect(item.counters.value("golden")).toBe(1);
        return { trinket, item };
    };
    /** Magic Marker changes the first number of the item to `to`. */
    const magicMarker = async (item: ItemCard, to: number): Promise<void> => {
        const mm = game.obtainCard("r-magic_marker") as LootCard;
        game.cardHandler.addCardToHand(player1, mm);
        game.select = (async (_p: Player, _min: number, _max: number, options: unknown[]) => {
            const choice = typeof options[0] === "number" ? to : options[0];
            return { selected: [choice], remaining: options.filter(o => o !== choice) };
        }) as never;
        (player1 as unknown as { _remainingLootPlay: number })._remainingLootPlay = 1;
        game.actions.playCard(player1, player1.hand.cards.indexOf(mm), [item]);
        await game.resolveEntireStack();
    };

    it("fsp2-lard (+2 [HP]) changed to +1 till end of turn: Golden Trinket gives +1 too, then +2 again", async () => {
        const base = player1.healthPoints;
        const { trinket, item } = await withGoldCounterOn("fsp2-lard");
        expect(player1.healthPoints).toBe(base + 4);
        await magicMarker(item, 1);
        expect(item.effectOutcomes[0]).toContain("+1 [HP]");
        expect(player1.healthPoints).toBe(base + 2);
        giveAndBack(trinket);
        expect(player1.healthPoints).toBe(base + 2);
        await game.endTurn();
        await game.resolveEntireStack();
        expect(item.effectOutcomes[0]).toContain("+2 [HP]");
        expect(player1.healthPoints).toBe(base + 4);
        giveAndBack(trinket);
        expect(player1.healthPoints).toBe(base + 4);
    });

    it("g2-cancer (+1 to your first dice roll each turn) changed to +2: Golden Trinket gives +2 too", async () => {
        const { trinket, item } = await withGoldCounterOn("g2-cancer");
        expect(player1.rollThisTurn).toBe(0);
        const before = player1.diceModifier;
        await magicMarker(item, 2);
        expect(item.effectOutcomes[0]).toContain("+2");
        expect(player1.diceModifier).toBe(before + 2);
        giveAndBack(trinket);
        expect(player1.diceModifier).toBe(before + 2);
    });
});

// Found with the invariant fuzz (inv-i314-10-567): Golden Trinket left play in response to its "Choose a card to use its
// effect." ability; on resolution, it still offered Pageant Boy's "Destroy this: ..." (the check looked at Pageant Boy's
// copy, not at Golden Trinket, the card destroyed): the payment was denied after choices were made, and the game refused
// the resolution with its state changed.
describe("r-golden_trinket using an ability whose cost is to destroy it", () => {
    it("r-pageant_boy's 'Destroy this' can't be used once Golden Trinket left play", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-samson", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"], treasureDeck: ["b2-blank_card"] });
        dischargeEachItemsAndRemoveCoins(game);
        emptyHands(game);
        await game.resolveEntireStack();
        const boy = game.obtainCard("r-pageant_boy") as ItemCard;
        game.cardHandler.addInPlay(player1, boy);
        const trinket = game.obtainCard("r-golden_trinket") as ItemCard;
        game.select = (async (_p: Player, _min: number, _max: number, options: unknown[]) =>
            ({ selected: [options.includes(boy) ? boy : options[0]], remaining: [] })) as never;
        game.cardHandler.addInPlay(player1, trinket);
        await game.resolveEntireStack();
        const copy = (trinket.tags.copiedCards as ItemCard[])[0]!;
        expect(copy.slug).toBe("r-pageant_boy");
        game.cardHandler.recharge(trinket);
        await game.activateItem(player1, trinket, [copy], "tap");
        // In response, Golden Trinket is destroyed.
        game.cardHandler.destroyCardsOrSouls([trinket]);
        expect(game.cardHandler.isInPlay(trinket)).toBe(false);
        const coins = player1.coins;
        await game.resolveEntireStack(); // threw "Payment denied for r-pageant_boy"
        expect(player1.coins).toBe(coins);
        expect(player1.inPlay).toContain(boy);
    });

    it("r-pageant_boy's 'Destroy this' through Golden Trinket destroys Golden Trinket", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-samson", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"], treasureDeck: ["b2-blank_card"] });
        dischargeEachItemsAndRemoveCoins(game);
        emptyHands(game);
        await game.resolveEntireStack();
        const boy = game.obtainCard("r-pageant_boy") as ItemCard;
        game.cardHandler.addInPlay(player1, boy);
        const trinket = game.obtainCard("r-golden_trinket") as ItemCard;
        game.select = (async (_p: Player, _min: number, _max: number, options: unknown[]) =>
            ({ selected: [options.includes(boy) ? boy : options[0]], remaining: [] })) as never;
        game.cardHandler.addInPlay(player1, trinket);
        await game.resolveEntireStack();
        const copy = (trinket.tags.copiedCards as ItemCard[])[0]!;
        game.cardHandler.recharge(trinket);
        await game.activateItem(player1, trinket, [copy], "tap");
        await game.resolveEntireStack();
        expect(game.cardHandler.isInPlay(trinket)).toBe(false);
        expect(player1.inPlay).toContain(boy);
        expect(player1.coins).toBeGreaterThan(0);
    });
});
