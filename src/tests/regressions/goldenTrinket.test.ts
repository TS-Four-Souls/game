import { ItemCard, LootCard } from "@/models/cards";
import { dischargeEachItemsAndRemoveCoins, emptyHands, mockGameSelections, setupTestGame } from "@/tests/testHelpers";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "@/models/entities/player";
import { Game } from "@/models/game";
import { customCardToEngineJson } from "@/models/customSets";
import type { CustomCard } from "@/shared/customCards";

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

// The counters on the abilities an item has from items with gold counters (put on "this": the item) stay with it as it
// changes control, as counters stay with an object till it leaves play (rules, Counters). Under a "while …", undoing what
// the ability set up as it changed control also forgot them: the copies started again with none.
describe("the counters on the abilities of items with gold counters", () => {
    const WHILE = "While you have no loot cards in your hand, this has the abilities of other items with gold counters on them.";
    const TRINKET = "This has the abilities of other items with gold counters on them.";
    const custom = (text: string) => customCardToEngineJson("gw", { id: "g", type: "treasure", subtype: "ptreasure", effectOutcome: [text], boxes: {},
        i18n: { en: { name: "g" } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard);

    /** b2-spoon_bender with a gold counter, then the custom item, in play for player 1, 2 counters on its copy. */
    const setUp = async (text: string) => {
        const { game, player1, player2 } = await setupTestGame({ characters: ["b2-isaac", "b2-lilith"], customCards: [custom(text)] });
        await game.resolveEntireStack();
        mockGameSelections(game);
        for (const p of [player1, player2!]) for (const c of [...p.hand.cards]) game.cardHandler.takeFromZone(c);
        const gold = game.obtainCard("b2-spoon_bender") as ItemCard;
        game.cardHandler.addInPlay(player1, gold);
        game.cardHandler.addToCounter(player1, gold, "golden", 1);
        const item = game.obtainCard("custom-gw-g") as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        await game.resolveEntireStack();
        const copies = () => (item.tags.copiedCards ?? []) as ItemCard[];
        expect(copies().map(c => (c.tags.copiedFrom as ItemCard).slug)).toEqual(["b2-spoon_bender"]);
        game.cardHandler.addToCounter(player1, copies()[0]!, "normal", 2);
        /** The counters on its copy of b2-spoon_bender (none: no copy), and on the item. */
        const counters = () => [copies().map(c => c.counters.value("normal")), item.counters.value("normal")];
        expect(counters()).toEqual([[2], 2]);
        return { game, player1, player2: player2!, item, counters };
    };
    const changeControl = async (game: Game, from: Player, to: Player, card: ItemCard) => {
        game.cardHandler.removeInPlay(from, card, false, true);
        game.cardHandler.addInPlay(to, card, true);
        await game.resolveEntireStack();
    };

    for (const [label, text] of [["under a \"while …\"", WHILE], ["without one (as Golden Trinket)", TRINKET]] as const)
        it(`stay through a change of control and back, ${label}`, async () => {
            const { game, player1, player2, item, counters } = await setUp(text);
            await changeControl(game, player1, player2, item);
            expect(counters()).toEqual([[2], 2]);
            await changeControl(game, player2, player1, item);
            expect(counters()).toEqual([[2], 2]);
        });

    it("are back as the \"while …\" holds again", async () => {
        const { game, player1, counters } = await setUp(WHILE);
        const loot = game.obtainCard("b2-a_penny") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.dispatch();
        expect(counters()).toEqual([[], 0]); // it doesn't have the abilities now
        game.cardHandler.takeFromZone(loot);
        game.dispatch();
        expect(counters()).toEqual([[2], 2]);
    });

    it("are not there once the item left play and entered it again: it is a new object", async () => {
        const { game, player1, item, counters } = await setUp(WHILE);
        game.cardHandler.takeFromZone(item);
        game.cardHandler.addInPlay(player1, item);
        await game.resolveEntireStack();
        expect(counters()).toEqual([[0], 0]);
    });
});
