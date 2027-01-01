import type { LootCard } from "@/models/cards";
import { describe, expect, it } from "bun:test";
import * as passive from "../models/effects/passiveEffect";
import type { Player } from "../models/entities/player";
import type { Game } from "../models/game";
import { EffectData } from "../models/types/cardTypes";
import { mockGameSelections, setupTestGame } from "./testHelpers";

// What an effect sets up for a while ends, with its badge, as it is used, at the end of the turn or with its card,
// whichever comes first, and only once.

const listeners = (game: Game, event: string): number =>
    (game.emitter as unknown as { listeners: Map<string, unknown[]> }).listeners.get(event)?.length ?? 0;
const counts = (game: Game) => ({ wouldTake: listeners(game, "on:damage:would-take"), tillEnd: listeners(game, "till:turn:end") });

async function setup() {
    // Nothing else in play listens to rolls: the rolls below are only what these effects need.
    const { game, player1, player2 } = await setupTestGame({ characters: ["b2-isaac", "b2-cain"], monsters: ["b2-fly", "b2-fatty"], monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"], treasureDeck: ["b2-blank_card", "b2-placebo", "b2-tech_x"], rooms: false, randomSeed: "lasting" });
    mockGameSelections(game);
    while (!game.stack.isEmpty()) await game.actions.resolveStack();
    return { game, p1: player1, p2: player2!, source: game.obtainCard("b2-soul_heart") as LootCard };
}
const rolled = (game: Game, issuer: Player): void =>
    game.emit("on:dice:resolved", { eventIssuer: issuer, dice: { issuer, value: 3, attackRoll: false } } as never);

describe("effects that last a while", () => {
    it("the next damage set to 0: used by one damage, it is gone with its badge, and the next damage is dealt", async () => {
        const { game, p1, p2, source } = await setup();
        game.entityHandler.addHealth(p1, 10, "other");
        const before = counts(game);
        passive.setNextDamageToXEffect(0, game)(new EffectData(source, () => p1, [p1]));
        expect(p1.temporaryEffects).toHaveLength(1);
        expect(counts(game)).toEqual({ wouldTake: before.wouldTake + 1, tillEnd: before.tillEnd + 1 });
        const hit = async (): Promise<void> => {
            game.entityHandler.dealDamage(p2, p1, { card: p2.character, visualEffectBox: undefined } as never, 2);
            while (!game.stack.isEmpty()) await game.actions.resolveStack();
        };
        let hp = p1.currentHealthPoints;
        await hit();
        expect(p1.currentHealthPoints).toBe(hp);
        expect(p1.temporaryEffects).toHaveLength(0);
        expect(counts(game)).toEqual(before);
        hp = p1.currentHealthPoints;
        await hit();
        expect(p1.currentHealthPoints).toBe(hp - 2);
    });

    it("a shield kept with its card: gone with it, then the end of the turn finds nothing", async () => {
        const { game, p1, source } = await setup();
        const before = counts(game);
        passive.preventNextDamageUpToEffect(1, game, "any", true)(new EffectData(source, () => p1, [p1]));
        expect(p1.temporaryEffects).toHaveLength(1);
        source.cleanup();
        expect(p1.temporaryEffects).toHaveLength(0);
        expect(counts(game)).toEqual(before);
        game.emit("till:turn:end", { eventIssuer: p1 });
        expect(counts(game)).toEqual(before);
    });

    it("a stat till end of turn: reversed once, as the turn ends", async () => {
        const { game, p1, source } = await setup();
        const applied: number[] = [];
        passive.temporaryStatModifierEffect([(_, value) => { applied.push(value); }], 2, game, "issuer")(new EffectData(source, () => p1, []));
        expect(applied).toEqual([2]);
        expect(p1.temporaryEffects).toHaveLength(1);
        game.emit("on:turn:end", { eventIssuer: p1 });
        expect(applied).toEqual([2]);
        game.emit("till:turn:end", { eventIssuer: p1 });
        game.emit("till:turn:end", { eventIssuer: p1 });
        expect(applied).toEqual([2, -2]);
        expect(p1.temporaryEffects).toHaveLength(0);
    });

    it("+1 to your next roll: it outlasts the turn and ends with your roll, once", async () => {
        const { game, p1, p2, source } = await setup();
        const modifier = p1.diceModifier;
        const before = listeners(game, "till:turn:end");
        passive.nextRollModifier(game, "any", 1, "issuer")(new EffectData(source, () => p1, []));
        expect(p1.diceModifier).toBe(modifier + 1);
        expect(listeners(game, "till:turn:end")).toBe(before);
        game.emit("till:turn:end", { eventIssuer: p1 });
        rolled(game, p2);
        expect(p1.diceModifier).toBe(modifier + 1);
        rolled(game, p1);
        expect(p1.diceModifier).toBe(modifier);
        expect(p1.temporaryEffects).toHaveLength(0);
        rolled(game, p1);
        expect(p1.diceModifier).toBe(modifier);
    });

    it("the active player's next roll this turn: ended by the end of the turn if no roll came", async () => {
        const { game, p1, source } = await setup();
        const active = game.currentPlayer;
        const modifier = active.diceModifier;
        const before = listeners(game, "on:dice:resolved");
        passive.nextRollModifier(game, "any", 1, "active")(new EffectData(source, () => p1, []));
        expect(active.diceModifier).toBe(modifier + 1);
        game.emit("till:turn:end", { eventIssuer: active });
        expect(active.diceModifier).toBe(modifier);
        expect(active.temporaryEffects).toHaveLength(0);
        expect(listeners(game, "on:dice:resolved")).toBe(before);
    });
});
