import type { ItemCard, LootCard } from "@/models/cards";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "../models/entities/player";
import { Game } from "../models/game";
import { setupTestGame } from "./testHelpers";

// Shop items are in play (rules, Game Zones): an item revealed in a shop slot enters play then; buying it isn't
// entering play again. Stealing, giving or swapping isn't entering play either.
let game: Game;
let p1: Player;
let p2: Player;

beforeEach(async () => {
    const s = await setupTestGame({
        characters: ["fsp2-guppy", "b2-lilith"],
        monsters: ["b2-fly", "b2-fatty"],
        monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
        treasureDeck: ["b2-boomerang", "b2-no", "b2-blank_card"],
        playerCount: 2,
        // A fixed seed: with some seeds the first shop already holds Keeper's Box (the shop then starts expanded,
        // and obtainCard returns that card), which makes the Keeper's Box tests fail.
        randomSeed: "enter-play",
    });
    game = s.game;
    if (game.shop.itemsInShop.some(c => c?.slug === "r-keepers_box"))
        throw new Error("The seed of enterPlay.test.ts puts Keeper's Box in the first shop: choose another seed.");
    p1 = s.player1;
    p2 = s.player2!;
    game.resetStack();
    game.resetCallbacks();
});

async function drain(): Promise<void> {
    for (let i = 0; i < 30 && !game.stack.isEmpty(); i++)
        await game.actions.resolveStack();
}

/** Reveals a treasure in shop slot 0 (the previous one is put into discard). */
async function revealInShop(slug: string): Promise<ItemCard> {
    const card = game.obtainCard(slug) as ItemCard;
    game.decks.treasure.addTopPosition(card as never);
    game.shop.discardTop(0);
    await drain();
    expect(game.shop.itemsInShop).toContain(card as never);
    return card;
}

async function buy(player: Player, card: ItemCard): Promise<void> {
    game.gainCoins(player, 20, "debug");
    game.actions.declarePurchase(player);
    game.actions.purchase(player, game.shop.itemsInShop.indexOf(card as never));
    await drain();
    expect(player.inPlay).toContain(card);
}

function inPlay(player: Player, slug: string): ItemCard {
    const card = game.obtainCard(slug) as ItemCard;
    game.cardHandler.addInPlay(player, card);
    return card;
}

describe("Shop items are in play (42)", () => {
    it("Keeper's Box expands the shop when revealed in it, not again when bought", async () => {
        const slots = game.shop.itemsInShop.length;
        const box = await revealInShop("r-keepers_box"); // "When this enters play, expand shop slots by 2."
        expect(game.shop.itemsInShop.length).toBe(slots + 2);
        await buy(p1, box);
        expect(game.shop.itemsInShop.length).toBe(slots + 2);
    });

    it("\"this enters play deactivated\": deactivated in the shop, bought deactivated", async () => {
        const shovel = await revealInShop("b2-moms_shovel");
        expect(shovel.charged).toBe(false);
        await buy(p1, shovel);
        expect(shovel.charged).toBe(false);
    });
});

describe("Changing control isn't entering play (43)", () => {
    it("Keeper's Box doesn't expand the shop again when stolen, given or swapped", async () => {
        const slots = game.shop.itemsInShop.length;
        const box = inPlay(p1, "r-keepers_box");
        await drain();
        expect(game.shop.itemsInShop.length).toBe(slots + 2);
        game.cardHandler.stealItemAnywhere(p2, box);
        game.cardHandler.give(p2, p1, box);
        game.cardHandler.swapItems(box, inPlay(p2, "b2-boomerang"));
        await drain();
        expect(p2.inPlay).toContain(box);
        expect(game.shop.itemsInShop.length).toBe(slots + 2);
    });

    it("a stolen charged Mom's Shovel stays charged", () => {
        const shovel = inPlay(p1, "b2-moms_shovel"); // "This enters play deactivated."
        expect(shovel.charged).toBe(false);
        game.cardHandler.recharge(shovel);
        game.cardHandler.stealItemAnywhere(p2, shovel);
        expect(shovel.charged).toBe(true);
    });

    it("Loot Card doesn't loot again when stolen", async () => {
        const lootCard = game.obtainCard("rwz-loot_card") as LootCard; // trinket: "When this enters play, loot 1."
        game.cardHandler.addInPlay(p1, lootCard);
        await drain();
        const hand = p2.hand.length;
        game.cardHandler.stealItemAnywhere(p2, lootCard);
        await drain();
        expect(p2.inPlay).toContain(lootCard);
        expect(p2.hand.length).toBe(hand);
    });

    it("regaining its abilities isn't entering play (Keeper's Box)", async () => {
        const slots = game.shop.itemsInShop.length;
        const box = inPlay(p1, "r-keepers_box");
        await drain();
        const regain = box.loseAllAbilities();
        regain();
        await drain();
        expect(game.shop.itemsInShop.length).toBe(slots + 2);
    });
});
