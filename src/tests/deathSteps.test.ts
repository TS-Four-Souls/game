import { EffectData, type ItemCard, type MonsterCard } from "@/models/cards";
import * as active from "@/models/effects/activeEffect";
import { DeathOnStack } from "@/models/stackElement";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "../models/entities/player";
import { Game } from "../models/game";
import { setupTestGame } from "./testHelpers";

// RULES_TODO 56-59 (rules, Player Death).
let game: Game;
let p1: Player;
let p2: Player;
let p3: Player;

beforeEach(async () => {
    const s = await setupTestGame({
        characters: ["fsp2-guppy", "b2-lilith", "b2-isaac"],
        monsters: ["b2-fly", "b2-fatty"],
        monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
        treasureDeck: ["b2-boomerang", "b2-no", "b2-blank_card", "b2-sack_of_pennies"],
        playerCount: 3,
    });
    game = s.game;
    [p1, p2, p3] = [s.player1, s.player2!, game.players[2]!];
    game.resetStack();
    game.resetCallbacks();
});

function inPlay(player: Player, slug: string): ItemCard {
    const card = game.obtainCard(slug) as ItemCard;
    game.cardHandler.addInPlay(player, card);
    return card;
}

/** Resolves the death on top of the stack: its death triggers are then on the stack, before the penalty. */
async function resolveDeath(): Promise<void> {
    expect(game.stack.peek()).toBeInstanceOf(DeathOnStack);
    await game.actions.resolveStack();
}

async function drain(): Promise<void> {
    for (let i = 0; i < 40 && !game.stack.isEmpty(); i++)
        await game.actions.resolveStack();
}

describe("Death triggers without a timing resolve before the death penalty (56)", () => {
    it("\"each time you die\" (Girlfriend)", async () => {
        const girlfriend = inPlay(p2, "rwz-girlfriend"); // "Each time you die, remove half the counters from this rounded down."
        game.cardHandler.addToCounter(p2, girlfriend, "normal", 4);
        game.gainCoins(p2, 3, "debug");
        const coins = p2.coins;
        game.entityHandler.kill(p1, p2, { card: girlfriend, visualEffectBox: undefined });
        await resolveDeath();
        expect(game.stack.isEmpty()).toBe(false);
        expect(p2.coins).toBe(coins); // penalty not paid yet
        await drain();
        expect(girlfriend.counters.value("normal")).toBe(2);
        expect(p2.coins).toBe(coins - 1);
    });

    it("\"each time a player is killed by another player\" (The Nail)", async () => {
        inPlay(p3, "box-the_nail");
        game.gainCoins(p2, 3, "debug");
        const coins = p2.coins;
        const hand = p3.hand.length;
        game.entityHandler.kill(p1, p2, { card: p1.character, visualEffectBox: undefined });
        await resolveDeath();
        expect(game.stack.isEmpty()).toBe(false);
        expect(p2.coins).toBe(coins);
        await drain();
        expect(p3.hand.length).toBe(hand + 1);
    });

    it("Golden Idol is given to the killer before the victim chooses its penalty item", async () => {
        const idol = game.obtainCard("rwz-golden_idol") as MonsterCard; // becomes an item the active player gains
        game.encounters.forceSetMonsterAtSlot(0, idol);
        await drain();
        const idolItem = p1.inPlay.find(c => c.slug === "rwz-golden_idol")!;
        expect(idolItem).toBeDefined();
        let victimHadItAtPenalty = null as boolean | null;
        game.emitter.on("on:death:penalty", (e) => { if (e.eventIssuer === p1) victimHadItAtPenalty = p1.inPlay.includes(idolItem); });
        game.entityHandler.kill(p2, p1, { card: idolItem, visualEffectBox: undefined });
        await drain();
        expect(victimHadItAtPenalty).toBe(false);
        expect(p2.inPlay).toContain(idolItem);
    });
});

describe("Death penalty (57)", () => {
    it("item, loot, ¢, then deactivation", async () => {
        const sack = inPlay(p2, "b2-sack_of_pennies"); // a tap item, the only non-eternal one: the penalty item
        const boomerang = inPlay(p2, "b2-boomerang");
        game.cardHandler.recharge(boomerang);
        game.loot(p2, 1);
        game.gainCoins(p2, 3, "debug");
        const order: string[] = [];
        let chargedAtCoinLoss = null as boolean | null;
        game.emitter.on("on:item:destroyed", () => { order.push("item"); });
        game.emitter.on("on:loot:discard:before", () => { order.push("loot"); });
        game.emitter.on("on:coin:lost:after", () => { order.push("coin"); chargedAtCoinLoss = boomerang.charged; });
        game.entityHandler.kill(p1, p2, { card: p1.character, visualEffectBox: undefined });
        await drain();
        expect(order).toEqual(["item", "loot", "coin"]);
        expect(chargedAtCoinLoss).toBe(true);
        expect(boomerang.charged).toBe(false);
        expect(p2.inPlay).not.toContain(sack);
    });
});

describe("The dying active player (58, 59)", () => {
    it("their attack is cancelled at once, before the death triggers resolve", async () => {
        inPlay(p1, "b2-suicide_king"); // "Each time you die, before paying penalties, loot 3.": keeps the death resolving
        const monster = game.monsters[0]!;
        game.actions.declareAttack(p1);
        await game.actions.declareAttackOnEntity(p1, monster);
        expect(p1.isEngagedInCombat).toBe(true);
        game.entityHandler.kill(monster, p1, { card: monster.card, visualEffectBox: undefined });
        await resolveDeath();
        expect(game.stack.isEmpty()).toBe(false); // Girlfriend's trigger
        expect(p1.isEngagedInCombat).toBe(false);
    });

    it("\"cancel everything\" during the death: the death is cancelled, but the turn still ends", async () => {
        inPlay(p1, "rwz-girlfriend");
        game.gainCoins(p1, 3, "debug");
        const coins = p1.coins;
        game.entityHandler.kill(p2, p1, { card: p2.character, visualEffectBox: undefined });
        await resolveDeath();
        expect(game.stack.isEmpty()).toBe(false);
        active.cancelStackEffect(game)(new EffectData(p2.character, () => p2, [], undefined as never));
        await game.resolveCallbacks();
        await drain();
        expect(p1.isDead).toBe(false);
        expect(p1.coins).toBe(coins); // no penalty
        expect(game.currentPlayer).toBe(p2);
    });
});
