import { EffectData, type Card, type LootCard, type MonsterCard } from "@/models/cards";
import * as active from "@/models/effects/activeEffect";
import type { Entity } from "@/models/entities/entity";
import { DamageOnStack, DeathOnStack } from "@/models/stackElement";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "../models/entities/player";
import { Game } from "../models/game";
import { setupTestGame } from "./testHelpers";

// RULES_TODO 64/65 (rules, Each): "each player" effects go in turn order, starting with the player who controls the
// ability (the active player if the game controls it). Deaths and damage are put on the stack in reverse, so they
// resolve in that order.
let game: Game;
let p1: Player;
let p2: Player;
let p3: Player;

beforeEach(async () => {
    const s = await setupTestGame({
        characters: ["fsp2-guppy", "b2-lilith", "b2-isaac"],
        monsters: ["b2-fly", "b2-fatty"],
        monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
        treasureDeck: ["b2-boomerang", "b2-no", "b2-blank_card"],
        playerCount: 3,
    });
    game = s.game;
    [p1, p2, p3] = [s.player1, s.player2!, game.players[2]!];
    game.resetStack();
    game.resetCallbacks();
    expect(game.currentPlayer).toBe(p1);
});

function data(controller: Entity, card: Card = game.obtainCard("b2-jawbone")!): EffectData {
    return new EffectData(card, () => controller, [], undefined as never);
}

/** Receivers of the stack's deaths/damage, in resolution order (top of the stack first). */
function resolutionOrder(): Entity[] {
    return game.stack.elements
        .filter((e): e is DamageOnStack | DeathOnStack => e instanceof DamageOnStack || e instanceof DeathOnStack)
        .map(e => e.receiver)
        .toReversed();
}

describe("Each player dies / takes damage (64)", () => {
    it("damage resolves in turn order from the controller", () => {
        active.dealDamageToEachPlayerEffect(game, 1)(data(p2));
        expect(resolutionOrder()).toEqual([p2, p3, p1]);
    });

    it("damage to each other player: from the controller, skipping them", () => {
        active.dealDamageToEachOtherPlayerEffect(game, 1)(data(p3));
        expect(resolutionOrder()).toEqual([p1, p2]);
    });

    it("deaths resolve in turn order from the controller", () => {
        active.killAllPlayer(game)(data(p3));
        expect(resolutionOrder()).toEqual([p3, p1, p2]);
    });

    it("controlled by the game (a monster): from the active player", () => {
        const monster = game.monsters[0]!;
        active.killAllXEffect(game, "player")(data(monster, monster.card as MonsterCard));
        expect(resolutionOrder()).toEqual([p1, p2, p3]);
    });

    it("each monster and each player: monsters first, then players in turn order", () => {
        active.dealDamageToEachMonsterAndPlayerEffect(game, 1)(data(p2));
        const order = resolutionOrder();
        expect(order.slice(0, game.monsters.length).every(e => game.monsters.includes(e as never))).toBe(true);
        expect(order.slice(game.monsters.length)).toEqual([p2, p3, p1]);
    });
});

describe("Other \"each player\" effects (65)", () => {
    it("each player loots in turn order from the controller", () => {
        for (const p of game.players) p.hand._hand.splice(0);
        const top = game.decks.loot.cards.slice(0, 3) as LootCard[];
        active.eachPlayerLootsEffect(game, 1)(data(p2));
        expect(p2.hand.cards).toEqual([top[0]!]);
        expect(p3.hand.cards).toEqual([top[1]!]);
        expect(p1.hand.cards).toEqual([top[2]!]);
    });
});
