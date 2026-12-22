import { EffectData, type MonsterCard } from "@/models/cards";
import * as active from "@/models/effects/activeEffect";
import { addPassiveEffectToStack } from "@/models/effects/passiveEffect";
import { Monster } from "@/models/entities/monster";
import { DamageOnStack, DeathOnStack, DiceRoll } from "@/models/stackElement";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "@/models/entities/player";
import { Game } from "@/models/game";
import { setupTestGame } from "../testHelpers";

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
    for (let i = 0; i < 40 && !game.stack.isEmpty(); i++)
        await game.actions.resolveStack();
}

describe("dead active player's End step", () => {
    it("\"cancel everything\" after the death penalty was paid: the dead active player's turn still ends", async () => {
        expect(game.currentPlayer).toBe(p1);
        // Something already on the stack below the death (e.g. a loot p2 played).
        addPassiveEffectToStack(game, () => true, new EffectData(p2.character, () => p2, []), "dummy");
        game.entityHandler.kill(p2, p1, { card: p2.character, visualEffectBox: undefined });
        expect(game.stack.peek()).toBeInstanceOf(DeathOnStack);
        await game.actions.resolveStack(); // death resolves, penalty paid; the cleanup step waits for the dummy effect
        expect(p1.isDead).toBe(true);
        expect(game.stack.size).toBe(1);
        // e.g. Gun That Can Kill the Past: "Destroy this. If you do, cancel everything that hasn't resolved."
        active.cancelStackEffect(game)(new EffectData(p2.character, () => p2, []));
        await game.resolveCallbacks();
        await drain();
        expect(game.stack.isEmpty()).toBe(true);
        // Rules (Player Death, End step): the dead active player's turn is set to the end phase.
        expect(game.currentPlayer).toBe(p2);
    });
});

describe("damage removed from the stack while its replacement roll is pending", () => {
    it("combat damage removed by the end of the attack is not dealt after the Duke of Flies roll resolves", async () => {
        const duke = game.obtainCard("b2-the_duke_of_flies") as MonsterCard;
        // "Each time this would take damage, the active player rolls- 1: Prevent that damage."
        game.encounters.forceSetMonsterAtSlot(0, duke);
        await drain();
        const dukeMonster = game.encounters.monsterIn(0)!;
        expect(dukeMonster).toBeInstanceOf(Monster);
        const damageTaken: number[] = [];
        game.emitter.on("on:damage:taken", ({ eventIssuer, damage }: { eventIssuer: unknown; damage: number }) => {
            if (eventIssuer === dukeMonster) damageTaken.push(damage);
        });
        game.actions.declareAttack(p1);
        await game.actions.declareAttackOnEntity(p1, dukeMonster);
        await drain();
        game.random = () => 5.5 / 6; // every roll is a 6: the attack hits, the Duke does not prevent
        game.actions.attackRoll(p1);
        await game.actions.resolveStack(); // attack roll: combat damage on the stack
        expect(game.stack.peek()).toBeInstanceOf(DamageOnStack);
        await game.actions.resolveStack(); // the damage would be taken: the roll of the Duke is put above it
        expect(game.stack.peek()).toBeInstanceOf(DiceRoll);
        // In response to the roll, another player kills the attacking player: the attack ends,
        // and its unresolved combat damage is removed from the stack (rules, Attacking).
        game.entityHandler.kill(p2, p1, { card: p2.character, visualEffectBox: undefined });
        await game.actions.resolveStack(); // p1's death
        expect(p1.isEngagedInCombat).toBe(false);
        expect(game.stack.elements.some(e => e instanceof DamageOnStack)).toBe(false);
        await drain();
        await game.resolveCallbacks();
        await drain();
        expect(damageTaken).toEqual([]);
    });
});

describe("attack roll removed from the stack while its would-roll trigger is pending", () => {
    it("a removed attack roll does not resolve once the trigger above it resolves", async () => {
        game.cardHandler.addInPlay(p1, game.obtainCard("b2-sacred_heart") as never); // "When you would roll a 1, you may change the result to a 6."
        const fly = game.encounters.monsterIn(0)!;
        game.actions.declareAttack(p1);
        await game.actions.declareAttackOnEntity(p1, fly);
        await drain();
        const resolvedRolls: unknown[] = [];
        game.emitter.on("on:attack:roll", ({ dice }: { dice: unknown }) => { resolvedRolls.push(dice); });
        game.emitter.on("on:dice:resolved", ({ dice }: { dice: unknown }) => { resolvedRolls.push(dice); });
        game.random = () => 0; // a 1
        game.actions.attackRoll(p1);
        const roll = game.stack.peek();
        expect(roll).toBeInstanceOf(DiceRoll);
        await game.actions.resolveStack(); // the roll would resolve: Sacred Heart's trigger goes above it
        expect(game.stack.peek()).not.toBe(roll);
        expect(game.stack.elements).toContain(roll!);
        // In response, the attack is cancelled ("Cancel an attack. That player may attack an additional time."):
        // the unresolved attack roll is removed from the stack.
        active.cancelAttackAndAttackAgain(game)(new EffectData(p2.character, () => p2, [p1]));
        expect(game.stack.elements).not.toContain(roll!);
        game.select = (async (_p: unknown, _min: number, _max: number, opts: unknown[]) => ({ selected: [], remaining: opts })) as never; // keep the 1
        await drain();
        await game.resolveCallbacks();
        expect(resolvedRolls).toEqual([]);
    });
});

describe("Winning with the souls of the characters", () => {
    it("a team whose characters already have enough souls at setup (The Lost, 1 soul to win) has won", async () => {
        const s = await setupTestGame({ characters: ["box-the_lost", "b2-isaac"], playerCount: 2, parameters: new Map([["nbSoulsToWin", 1]]) });
        expect(s.player1.totalSouls).toBe(1);
        expect(s.game.won).toBe(true);
    });
    it("is not won at setup when the character souls are not enough", async () => {
        const s = await setupTestGame({ characters: ["box-the_lost", "b2-isaac"], playerCount: 2 });
        expect(s.game.won).toBe(false);
    });
});
