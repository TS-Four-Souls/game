import { EffectData, type ItemCard, type LootCard, type MonsterCard } from "@/models/cards";
import * as active from "@/models/effects/activeEffect";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "../models/entities/player";
import { Game } from "../models/game";
import { setupTestGame } from "./testHelpers";

// RULES_TODO 71: rerolling an item gives a treasure only if it was destroyed.
// RULES_TODO 73: "each non-active / other player discards a loot card" respects "can't make you discard" (Rib of Greed).
// RULES_TODO 75: Eternal objects in play can't be put into discard; becoming a soul doesn't remove Eternal for good.
let game: Game;
let player1: Player;
let player2: Player;
let player3: Player;

function inPlay(player: Player, slug: string): ItemCard {
    const card = game.obtainCard(slug) as ItemCard;
    game.cardHandler.addInPlay(player, card);
    return card;
}

beforeEach(async () => {
    const s = await setupTestGame({
        characters: ["fsp2-guppy", "b2-lilith", "b2-isaac"],
        monsters: ["b2-fly", "b2-fatty"],
        monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
        treasureDeck: ["b2-boomerang", "b2-no", "b2-blank_card"],
        playerCount: 3,
    });
    game = s.game;
    player1 = s.player1;
    player2 = s.player2!;
    player3 = game.players[2]!;
    game.resetStack();
    game.resetCallbacks();
});

describe("Reroll", () => {
    it("gives a treasure when the item is destroyed", () => {
        const boomerang = inPlay(player1, "b2-boomerang");
        const nbItems = player1.inPlay.length;
        game.cardHandler.reroll(boomerang);
        expect(player1.inPlay).not.toContain(boomerang);
        expect(player1.inPlay.length).toBe(nbItems);
    });

    it("gives no treasure when the destruction is replaced (The Chest becomes a soul instead)", () => {
        const chest = inPlay(player1, "b2-the_chest"); // "If this would be destroyed, it becomes a soul instead."
        const nbItems = player1.inPlay.length;
        game.cardHandler.reroll(chest);
        expect(player1.souls).toContain(chest);
        expect(player1.inPlay.length).toBe(nbItems - 1);
    });

    it("gives no treasure when the destruction is replaced (Bag Lunch gets a counter instead)", () => {
        const bagLunch = inPlay(player1, "r-bag_lunch"); // "If this would be destroyed, if it has no counters on it, put a counter on it instead."
        const nbItems = player1.inPlay.length;
        game.cardHandler.reroll(bagLunch);
        expect(player1.inPlay).toContain(bagLunch);
        expect(bagLunch.counters.value("normal")).toBe(1);
        expect(player1.inPlay.length).toBe(nbItems);
    });
});

describe("Can't make you discard loot cards (Rib of Greed)", () => {
    function giveRib(player: Player): void {
        inPlay(player, "r-rib_of_greed"); // trinket: "Abilities and the death penalty can't make you discard loot cards or lose ¢."
    }

    it("protects from \"each non-active player discards a loot card\" (Rag Mega)", async () => {
        giveRib(player2);
        await game.resolveEntireStack();
        game.loot(player2, 2);
        game.loot(player3, 2);
        const mob = game.obtainCard("r-rag_mega") as MonsterCard;
        game.encounters.forceSetMonsterAtSlot(0, mob);
        game.actions.declareAttack(player1);
        await game.actions.declareAttackOnEntity(player1, game.monsters[0]!);
        await game.resolveEntireStack();
        expect(player2.hand.length).toBe(2);
        expect(player3.hand.length).toBe(1);
    });

    it("\"each other player discards a loot card\": a protected player doesn't stop the next ones", async () => {
        giveRib(player2);
        await game.resolveEntireStack();
        game.loot(player2, 2);
        game.loot(player3, 2);
        const source = game.obtainCard("fsp2-pills") as LootCard;
        await active.eachOtherPlayerDiscardsLootEffect(game)(new EffectData(source, () => player1, [], undefined as never));
        expect(player2.hand.length).toBe(2);
        expect(player3.hand.length).toBe(1);
    });
});

describe("Eternal", () => {
    it("an eternal item in play can't be put into discard", () => {
        const startingItem = player1.inPlay.find(c => c.eternal)!;
        expect(startingItem).toBeDefined();
        game.cardHandler.discard(startingItem);
        expect(player1.inPlay).toContain(startingItem);
    });

    it("an item that becomes a soul isn't eternal as a soul, and gets its Eternal back afterwards", () => {
        const boomerang = inPlay(player1, "b2-boomerang");
        boomerang.setEternal(true);
        boomerang.soul = 1;
        game.cardHandler.removeInPlay(player1, boomerang);
        game.cardHandler.addSoul(player1, boomerang);
        expect(boomerang.eternal).toBe(false);
        game.cardHandler.stealSoul(player2, player1, boomerang); // still a soul
        expect(boomerang.eternal).toBe(false);
        game.cardHandler.removeSoul(player2, boomerang);
        expect(boomerang.eternal).toBe(true);
    });
});
