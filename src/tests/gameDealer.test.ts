import { EffectData, type Card, type ItemCard } from "@/models/cards";
import * as active from "@/models/effects/activeEffect";
import type { Entity } from "@/models/entities/entity";
import { DamageOnStack, DeathOnStack } from "@/models/stackElement";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "../models/entities/player";
import { Game } from "../models/game";
import { setupTestGame } from "./testHelpers";

// RULES_TODO 61 (rules, Damage / Destroy and Kill): "X takes damage" is dealt by the game, and "X dies" is the game
// killing it; only "deal x damage" / "kill" are the ability's controller's.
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
});

function data(controller: Entity, card: Card = game.obtainCard("b2-xvi_the_tower")!): EffectData {
    return new EffectData(card, () => controller, [], { startIndex: 0, endIndex: 0 } as never);
}

async function drain(): Promise<void> {
    for (let i = 0; i < 40 && !game.stack.isEmpty(); i++)
        await game.actions.resolveStack();
}

describe("\"Takes damage\" is dealt by the game", () => {
    it("each player takes x damage: the game deals it; deal x damage to each player: the controller does", () => {
        active.dealDamageToEachPlayerEffect(game, 1, true, true)(data(p1));
        const damages = game.stack.elements.filter((e): e is DamageOnStack => e instanceof DamageOnStack);
        expect(damages.map(d => d.from)).toEqual(["game", "game", "game"]);
        game.resetStack();
        active.dealDamageToEachPlayerEffect(game, 1)(data(p1));
        expect(game.stack.elements.filter((e): e is DamageOnStack => e instanceof DamageOnStack).map(d => d.from)).toEqual([p1, p1, p1]);
    });

    it("a player killed by \"each player takes damage\" isn't killed by another player (The Nail), nor counted in stats", async () => {
        game.cardHandler.addInPlay(p3, game.obtainCard("box-the_nail") as ItemCard); // "Each time a player is killed by another player, loot 1."
        p2.receiveDamage(p2.currentHealthPoints - 1);
        game.entityHandler.addHealth(p1, 5);
        game.entityHandler.addHealth(p3, 5);
        const hand = p3.hand.length;
        active.dealDamageToEachPlayerEffect(game, 1, true, true)(data(p1));
        await drain();
        expect(p2.stats.nbDeaths).toBe(1);
        expect(p3.hand.length).toBe(hand);
        expect(p1.stats.nbPlayerKilled).toBe(0);
        expect(p1.stats.nbDamageDealt).toBe(0);
    });

    it("the same death by \"deal x damage to each player\" is a kill by the controller (The Nail)", async () => {
        game.cardHandler.addInPlay(p3, game.obtainCard("box-the_nail") as ItemCard);
        p2.receiveDamage(p2.currentHealthPoints - 1);
        game.entityHandler.addHealth(p1, 5);
        game.entityHandler.addHealth(p3, 5);
        const hand = p3.hand.length;
        active.dealDamageToEachPlayerEffect(game, 1)(data(p1));
        await drain();
        expect(p2.stats.nbDeaths).toBe(1);
        expect(p3.hand.length).toBe(hand + 1);
        expect(p1.stats.nbPlayerKilled).toBe(1);
    });

    it("\"take x damage and gain x¢\": the game deals it, the ¢ are still yours", async () => {
        game.entityHandler.addHealth(p1, 5);
        const coins = p1.coins;
        active.takeDamageGainCoinsEffect("", 1, 3, game)(data(p1));
        expect((game.stack.peek() as DamageOnStack).from).toBe("game");
        await drain();
        expect(p1.coins).toBe(coins + 3);
    });

    it("the game is serialized as the dealer with the card's identity", () => {
        const tower = game.obtainCard("b2-xvi_the_tower")!;
        active.dealDamageToEachPlayerEffect(game, 1, true, true)(data(p1, tower));
        const json = (game.stack.peek() as DamageOnStack).json;
        expect(json.from.type).toBe("game");
        expect(json.from.slug).toBe(tower.slug);
    });
});

describe("\"Dies\" is the game killing", () => {
    it("each player dies: the game kills them", () => {
        active.killAllXEffect(game, "player")(data(p2));
        const deaths = game.stack.elements.filter((e): e is DeathOnStack => e instanceof DeathOnStack);
        expect(deaths.map(d => d.from)).toEqual(["game", "game", "game"]);
    });

    it("you die: not a suicide", async () => {
        active.dieEffect(game)(data(p2));
        await drain();
        expect(p2.stats.nbDeaths).toBe(1);
        expect(p2.stats.nbSuicides).toBe(0);
    });
});
