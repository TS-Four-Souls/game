import { EffectData, type ItemCard, type LootCard, type MonsterCard } from "@/models/cards";
import * as active from "@/models/effects/activeEffect";
import * as passive from "@/models/effects/passiveEffect";
import { AttackRollData, DiceWillRoll } from "@/models/stackElement";
import { beforeEach, describe, expect, it } from "bun:test";
import { Monster } from "../models/entities/monster";
import { Player } from "../models/entities/player";
import { Game } from "../models/game";
import { setupTestGame } from "./testHelpers";

// Rules, Attacking.
let game: Game;
let p1: Player;
let p2: Player;

beforeEach(async () => {
    const s = await setupTestGame({
        characters: ["fsp2-guppy", "b2-lilith"],
        monsters: ["b2-fly", "b2-fatty"],
        monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
        playerCount: 2,
    });
    game = s.game;
    p1 = s.player1;
    p2 = s.player2!;
    game.resetStack();
    game.resetCallbacks();
});

async function drain(): Promise<void> {
    for (let i = 0; i < 30 && !game.stack.isEmpty(); i++)
        await game.actions.resolveStack();
}

function monsterInSlot(slug: string, slot: number = 0): Monster {
    game.encounters.forceSetMonsterAtSlot(slot, game.obtainCard(slug) as MonsterCard);
    return game.encounters.monsterIn(slot)!;
}

describe("Declaring an attack", () => {
    it("an invalid slot for the top of the monster deck is rejected before the attack is used up (26)", async () => {
        game.actions.declareAttack(p1);
        const attacks = p1.attackThisTurn;
        await expect(game.actions.declareAttackOnEntity(p1, "topDeck", game.encounters._slots.length)).rejects.toThrow();
        expect(p1.attackThisTurn).toBe(attacks);
    });

    it("an attack cancelled before its target is chosen is used up (27)", () => {
        const attacks = p1.attackThisTurn;
        game.actions.declareAttack(p1);
        game.entityHandler.endCombat();
        expect(p1.attackThisTurn).toBe(attacks - 1);
    });

    it("\"cancel an attack. that player may attack an additional time\" before the target: one attack left (27)", () => {
        const attacks = p1.attackThisTurn;
        game.actions.declareAttack(p1);
        active.cancelAttackAndAttackAgain(game)(new EffectData(p2.character, () => p2, [p1]));
        expect(p1.attackThisTurn).toBe(attacks);
    });
});

describe("Attacking the top of the monster deck (23, 24)", () => {
    function revealOnTop(slug: string): void {
        game.decks.monster.addTopPosition(game.obtainCard(slug) as MonsterCard);
    }

    it("\"when an attack is declared on this\" triggers for a monster revealed from the deck (23)", async () => {
        revealOnTop("b2-pride"); // "When an attack is declared on this, the active player chooses a player. That player discards 2 loot cards."
        game.actions.declareAttack(p1);
        await game.actions.declareAttackOnEntity(p1, "topDeck", 0);
        const pride = game.encounters.monsterIn(0)!;
        expect(pride.card.slug).toBe("b2-pride");
        expect(pride.isEngagedInCombat).toBe(true);
        expect(game.stack.elements.some(e => (e as { data?: { it?: unknown } }).data?.it === pride.card)).toBe(true);
    });

    it("\"monsters you attack have +x [dc]\" applies to a monster revealed from the deck (24)", async () => {
        revealOnTop("b2-pooter");
        passive.monstersYouAttackModifiers(game, 2)(new EffectData(p1.character, () => p1, []));
        game.actions.declareAttack(p1);
        await game.actions.declareAttackOnEntity(p1, "topDeck", 0);
        const pooter = game.encounters.monsterIn(0)!;
        expect(pooter.card.slug).toBe("b2-pooter");
        expect(pooter.evasion).toBe(Math.min(6, pooter.card.evasion + 2));
    });
});

describe("During an attack", () => {
    it("ending the attack removes an attack roll waiting behind a DiceWillRoll (30)", async () => {
        game.cardHandler.addInPlay(p2, game.obtainCard("b2-crystal_ball") as ItemCard);
        expect(game.cardHandler.shouldUseDiceWillRoll()).toBe(true);
        game.actions.declareAttack(p1);
        await game.actions.declareAttackOnEntity(p1, game.encounters.monsterIn(0)!);
        await drain();
        game.actions.attackRoll(p1);
        expect(game.stack.elements.some(e => e instanceof DiceWillRoll && e.attackRoll)).toBe(true);
        game.entityHandler.endCombat();
        expect(game.stack.elements.some(e => e instanceof DiceWillRoll)).toBe(false);
    });

    it("\"when the attacking player misses\" ignores another player's missed attack roll (31)", async () => {
        const peeper = monsterInSlot("rwz-peeper"); // "When the attacking player misses an attack roll, cancel the attack."
        await drain();
        game.actions.declareAttack(p1);
        await game.actions.declareAttackOnEntity(p1, peeper);
        await drain();
        game.random = () => 0; // rolls a 1: a miss
        game.actions.attackRoll(p2, peeper);
        await game.actions.resolveStack(); // p2's attack roll
        expect(game.stack.elements.some(e => e.json.type === "effect")).toBe(false);
        await drain();
        expect(p1.isEngagedInCombat).toBe(true);

        game.actions.attackRoll(p1);
        await drain();
        expect(p1.isEngagedInCombat).toBe(false); // the attacking player's miss cancels it
    });

    it("an attack roll's evasion stays between 1 and 6 (33)", () => {
        const roll = new AttackRollData(0, 1, 0, 1, 5, game.encounters.monsterIn(0)!);
        roll.evasionModifier = 3;
        expect(roll.evasion).toBe(6);
        roll.evasionModifier = -7;
        expect(roll.evasion).toBe(1);
    });
});

describe("Simultaneous lethal damage (32)", () => {
    it("Mama Mega: the monster dies before the player", async () => {
        const deaths: string[] = [];
        game.emitter.on("on:death:monster", () => { deaths.push("monster"); });
        game.emitter.on("on:death:before-penalty", (e) => { if (e.eventIssuer instanceof Player) deaths.push("player"); });
        const fly = game.encounters.monsterIn(0)!;
        p1.setCurrentHealthPoints(1);
        active.dealDamageToEachMonsterAndPlayerEffect(game, 3)(new EffectData(p1.character, () => p1, []));
        await drain();
        expect(fly.isDead || !game.monsters.includes(fly)).toBe(true);
        expect(deaths.indexOf("monster")).toBeGreaterThanOrEqual(0);
        expect(deaths.indexOf("monster")).toBeLessThan(deaths.indexOf("player"));
    });
});

describe("Ambush (34)", () => {
    it("the slot is chosen when the loot resolves, and the active player must attack it", async () => {
        const loot = game.obtainCard("rwz-greed_butt") as LootCard; // Ambush
        game.cardHandler.addCardToHand(p1, loot);
        game.entityHandler.addLootPlay(p1, 1);
        game.actions.playCard(p1, p1.hand.length - 1, []); // no target when played
        await drain();
        const ambush = game.monsters.find(m => m.card.slug === "rwz-greed_butt")!;
        expect(ambush).toBeDefined();
        expect(p1.hasAttackRequirement).toBe(true);
        const other = game.monsters.find(m => m !== ambush)!;
        expect(p1.canAttackThisEntity(other)).not.toBe(true);
        expect(p1.canAttackThisEntity(ambush)).toBe(true);
    });
});

describe("Attacking other players (35)", () => {
    it("the most recent effect sets the evasion", () => {
        game.entityHandler.makePlayerAttackable(p2, 3, { card: p1.character, visualEffectBox: undefined });
        game.entityHandler.makePlayerAttackable(p2, 5, { card: p2.character, visualEffectBox: undefined });
        expect(p2.evasion).toBe(5);
    });
});
