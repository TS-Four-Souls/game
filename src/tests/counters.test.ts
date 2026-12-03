import type { ItemCard, MonsterCard, RoomCard } from "@/models/cards";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "../models/entities/player";
import { Game } from "../models/game";
import { setupTestGame } from "./testHelpers";

// RULES_TODO 76: counters on a monster are removed when it leaves play (killed, flushed, covered).
// RULES_TODO 77: "starts with x counters" is given again each time the item enters play, and to a copy of it.
// Counters are removed when an item leaves play, but kept when it is stolen, given or swapped.
// RULES_TODO 78: Playdough Cookie puts generic counters only, and may remove any counter.
// RULES_TODO 79: LV abilities apply as soon as the level is reached, without using the stack.
let game: Game;
let player1: Player;
let player2: Player;

function inPlay(player: Player, slug: string): ItemCard {
    const card = game.obtainCard(slug) as ItemCard;
    game.cardHandler.addInPlay(player, card);
    return card;
}

async function drain(): Promise<void> {
    for (let i = 0; i < 30 && !game.stack.isEmpty(); i++)
        await game.actions.resolveStack();
}

async function newGame(): Promise<void> {
    const s = await setupTestGame({
        characters: ["fsp2-guppy", "b2-lilith"],
        monsters: ["b2-fly", "b2-fatty"],
        monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
        treasureDeck: ["b2-boomerang", "b2-no"],
        playerCount: 2,
    });
    game = s.game;
    player1 = s.player1;
    player2 = s.player2!;
    game.resetStack();
    game.resetCallbacks();
}

describe("Monster counters", () => {
    beforeEach(newGame);

    it("are removed when the monster dies", async () => {
        const fly = game.monsters[0]!.card as MonsterCard;
        game.cardHandler.addToCounter(player1, fly, "bounty", 1);
        game.entityHandler.kill(player1, game.monsters[0]!, { card: fly, visualEffectBox: undefined });
        await drain();
        expect(game.decks.monster.discard.includes(fly)).toBe(true);
        expect(fly.counters.counterOwned).toEqual([]);
    });

    it("are removed when the monster is flushed", () => {
        const fly = game.monsters[0]!.card as MonsterCard;
        game.cardHandler.addToCounter(player1, fly, "normal", 2);
        game.encounters.flush();
        expect(game.decks.monster.discard.includes(fly)).toBe(true);
        expect(fly.counters.counterOwned).toEqual([]);
    });

    it("are removed when the monster is covered (it left play)", () => {
        const fly = game.monsters[0]!.card as MonsterCard;
        game.cardHandler.addToCounter(player1, fly, "normal", 2);
        game.encounters.draw(0);
        expect(game.encounters.visible[0]).not.toBe(fly);
        game.encounters.removeTop(0);
        expect(game.encounters.visible[0]).toBe(fly);
        expect(fly.counters.counterOwned).toEqual([]);
    });

    it("Ballos still comes back once with a counter, then is discarded without it", async () => {
        const ballos = game.obtainCard("rwz-ballos") as MonsterCard;
        game.encounters.forceSetMonsterAtSlot(0, ballos);
        game.entityHandler.kill(player1, ballos.entity!, { card: ballos, visualEffectBox: undefined });
        await drain();
        expect(game.encounters.visible.includes(ballos)).toBe(true);
        expect(ballos.counters.value("normal")).toBe(1);
        game.entityHandler.kill(player1, ballos.entity!, { card: ballos, visualEffectBox: undefined });
        await drain();
        expect(game.encounters.visible.includes(ballos)).toBe(false);
        expect(player1.souls.includes(ballos)).toBe(true); // it used to vanish ("handled" stayed set)
        expect(ballos.counters.counterOwned).toEqual([]);
    });
});

describe("Playdough Cookie", () => {
    beforeEach(newGame);

    async function cookieOptions(target: ItemCard, choose: (options: any[]) => any): Promise<any[][]> {
        const cookie = inPlay(player2, "r-playdough_cookie");
        await game.endTurn();
        await game.actions.resolveStack();
        const offered: any[][] = [];
        game.select = async (_player: Player, _min: number, _max: number, options: any[]) => {
            offered.push(options);
            const pick = options.includes(target) ? target : choose(options);
            return { selected: [pick], remaining: options.filter(o => o !== pick) };
        };
        await drain();
        expect(cookie).toBeDefined();
        return offered;
    }

    it("puts a generic counter only", async () => {
        const boomerang = inPlay(player1, "b2-boomerang");
        const offered = await cookieOptions(boomerang, (options) => options.includes(1) ? 1 : options[0]);
        expect(offered).toContainEqual(["normal"]);
        expect(boomerang.counters.value("normal")).toBe(1);
    });

    it("may remove a named counter, but not add one", async () => {
        const boomerang = inPlay(player1, "b2-boomerang");
        game.cardHandler.addToCounter(player1, boomerang, "golden", 1);
        const offered = await cookieOptions(boomerang, (options) => options.includes("golden") ? "golden" : options[0]);
        expect(offered).toContainEqual(["normal", "golden"]);
        expect(offered).toContainEqual([-1]);
        expect(boomerang.counters.value("golden")).toBe(0);
    });
});

describe("Starting counters", () => {
    beforeEach(async () => {
        const s = await setupTestGame({
            characters: ["fsp2-guppy", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-boomerang", "b2-no"],
            playerCount: 2,
        });
        game = s.game;
        player1 = s.player1;
        player2 = s.player2!;
        game.resetStack();
        game.resetCallbacks();
    });

    it("are given again when the item re-enters play", () => {
        const cat = inPlay(player1, "b2-the_dead_cat");
        expect(cat.counters.value("normal")).toBe(9);
        game.cardHandler.addToCounter(player1, cat, "normal", -9);
        game.cardHandler.destroyCardsOrSouls([cat]);
        expect(game.decks.treasure.discard.includes(cat)).toBe(true);
        expect(cat.counters.counterOwned).toEqual([]);

        inPlay(player2, "b2-the_dead_cat");
        expect(cat.counters.value("normal")).toBe(9);
    });

    it("are not given again when the item is stolen, given or swapped (counters kept)", () => {
        const cat = inPlay(player1, "b2-the_dead_cat");
        game.cardHandler.addToCounter(player1, cat, "normal", -4);
        game.cardHandler.give(player1, player2, cat);
        expect(player2.inPlay.includes(cat)).toBe(true);
        expect(cat.counters.value("normal")).toBe(5);

        game.cardHandler.stealItemAnywhere(player1, cat);
        expect(player1.inPlay.includes(cat)).toBe(true);
        expect(cat.counters.value("normal")).toBe(5);

        const boomerang = inPlay(player2, "b2-boomerang");
        game.cardHandler.swapItems(cat, boomerang);
        expect(player2.inPlay.includes(cat)).toBe(true);
        expect(cat.counters.value("normal")).toBe(5);

        game.cardHandler.addToCounter(player2, cat, "normal", -5);
        game.cardHandler.give(player2, player1, cat);
        expect(cat.counters.value("normal")).toBe(0);
    });

    it("are not given again when the item regains its abilities", () => {
        const cat = inPlay(player1, "b2-the_dead_cat");
        game.cardHandler.addToCounter(player1, cat, "normal", -9);
        const regain = cat.loseAllAbilities();
        regain();
        expect(cat.counters.value("normal")).toBe(0);
    });

    it("a copy starts with them, even if the original has none left (Modeling Clay)", async () => {
        const cat = inPlay(player1, "b2-the_dead_cat");
        game.cardHandler.addToCounter(player1, cat, "normal", -9);
        const clay = inPlay(player2, "b2-modeling_clay");
        // Counters already on the Clay stay on it (same object): it has those plus the starting ones.
        game.cardHandler.addToCounter(player2, clay, "normal", 1);
        game.cardHandler.recharge(clay);
        await game.activateItem(player2, clay, [cat], "tap");
        await drain();
        expect(clay.slug).toBe("b2-the_dead_cat");
        expect(clay.counters.value("normal")).toBe(10);
        expect(cat.counters.value("normal")).toBe(0);

        // The copy changes control: no new counters.
        game.cardHandler.addToCounter(player2, clay, "normal", -10);
        game.cardHandler.give(player2, player1, clay);
        expect(clay.slug).toBe("b2-the_dead_cat");
        expect(clay.counters.value("normal")).toBe(0);

        // It leaves play and comes back as Modeling Clay: no counters.
        game.cardHandler.destroyCardsOrSouls([clay]);
        inPlay(player1, "b2-modeling_clay");
        expect(clay.slug).toBe("b2-modeling_clay");
        expect(clay.counters.counterOwned).toEqual([]);
    });

    it("an item given by the death penalty room keeps its counters (Battle Royale)", async () => {
        const s = await setupTestGame({
            characters: ["fsp2-guppy", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-boomerang", "b2-no"],
            playerCount: 2,
            rooms: true,
        });
        game = s.game;
        player1 = s.player1;
        player2 = s.player2!;
        const room = game.obtainCard("r-battle_royale") as RoomCard;
        game.rooms?.forceRoomAtSlot(0, room);
        game.resetStack();
        const cat = inPlay(player2, "b2-the_dead_cat");
        game.cardHandler.addToCounter(player2, cat, "normal", -4);
        game.actions.declareAttack(player1);
        game.actions.declareAttackOnEntity(player1, player2);
        game.entityHandler.kill(player1, player2, { card: room, visualEffectBox: undefined });
        await drain();
        expect(player2.isDead).toBe(true);
        expect(player1.inPlay.includes(cat)).toBe(true);
        expect(cat.counters.value("normal")).toBe(5);
    });
});

describe("Levels", () => {
    beforeEach(newGame);

    it("LV abilities apply at once, without the stack, and end when the level drops", () => {
        const puppy = inPlay(player1, "r-blood_puppy"); // [LV4 Effect] You have +1 [ATK].
        const atk = player1.attackPoints;
        game.cardHandler.addToCounter(player1, puppy, "normal", 4);
        expect(game.stack.isEmpty()).toBe(true);
        expect(player1.attackPoints).toBe(atk + 1);
        game.cardHandler.addToCounter(player1, puppy, "normal", -1);
        expect(player1.attackPoints).toBe(atk);
    });
});
