import { MonsterCard } from "@/models/cards";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "@/models/entities/player";
import { Game } from "@/models/game";
import { setupTestGame } from "../testHelpers";

let game: Game;
let p1: Player;

beforeEach(async () => {
    const s = await setupTestGame({
        characters: ["b2-samson", "b2-isaac"],
        monsters: ["b2-fly", "b2-fatty"],
        monsterDeck: ["b2-spider", "b2-pooter", "b2-dip", "b2-clotty"],
    });
    game = s.game;
    p1 = s.player1;
    game.resetStack();
    game.resetCallbacks();
    await game.resolveEntireStack();
});

async function drain(): Promise<void> {
    for (let i = 0; i < 60 && !game.stack.isEmpty(); i++)
        await game.actions.resolveStack();
}

function put(slug: string, slot: number): MonsterCard {
    const card = game.obtainCard(slug, undefined, "monster") as MonsterCard;
    game.encounters.forceSetMonsterAtSlot(slot, card);
    game.resetStack();
    return card;
}

describe("untested monsters vs card text", () => {
    it("g2-deaths_head: When another monster dies, this dies (and its loot reward goes to the active player)", async () => {
        const head = put("g2-deaths_head", 0);
        const fly = game.encounters.visible[1]!;
        const hand = p1.hand.cards.length;
        game.entityHandler.kill(p1, fly.entity!, { card: p1.character, visualEffectBox: undefined });
        await drain();
        expect(game.encounters.visible).not.toContain(head as never);
        expect(game.decks.monster.discard).toContain(head as never);
    });

    it("g2-deaths_head: Monsters have +1 [ATK] (other monsters)", async () => {
        const other = game.encounters.monsterIn(1)!;
        const atk = game.entityHandler.getAttack(other);
        put("g2-deaths_head", 0);
        expect(game.entityHandler.getAttack(game.encounters.monsterIn(1)!)).toBe(atk + 1);
    });

    it("b2-war: Each time this takes damage, it gains +1 [ATK] till end of turn", async () => {
        put("b2-war", 0);
        const war = game.encounters.monsterIn(0)!;
        const atk = game.entityHandler.getAttack(war);
        game.entityHandler.takeDamage(war, { card: p1.character, visualEffectBox: undefined } as never, 1);
        await drain();
        expect(game.entityHandler.getAttack(war)).toBe(atk + 1);
        game.entityHandler.takeDamage(war, { card: p1.character, visualEffectBox: undefined } as never, 1);
        await drain();
        expect(game.entityHandler.getAttack(war)).toBe(atk + 2);
    });

    it("g2-fistula: Each time this takes damage, it gains +1 [DC] till end of turn", async () => {
        put("g2-fistula", 0);
        const m = game.encounters.monsterIn(0)!;
        const dc = game.entityHandler.getDC(m);
        game.entityHandler.takeDamage(m, { card: p1.character, visualEffectBox: undefined } as never, 1);
        await drain();
        expect(game.entityHandler.getDC(m)).toBe(dc + 1);
    });

    it("g2-begotten: While this is at 1 [HP], it has +1 [ATK]", async () => {
        put("g2-begotten", 0);
        const m = game.encounters.monsterIn(0)!;
        const atk = game.entityHandler.getAttack(m);
        game.entityHandler.takeDamage(m, { card: p1.character, visualEffectBox: undefined } as never, 2);
        await drain();
        expect(m.currentHealthPoints).toBe(1);
        expect(game.entityHandler.getAttack(m)).toBe(atk + 1);
    });

    it("r-cursed_mulligan: Each time a monster dies, expand monster slots by 1", async () => {
        put("r-cursed_mulligan", 0);
        const n = game.encounters.slots.length;
        const fly = game.encounters.visible[1]!;
        game.entityHandler.kill(p1, fly.entity!, { card: p1.character, visualEffectBox: undefined });
        await drain();
        expect(game.encounters.slots.length).toBe(n + 1);
        expect(game.encounters.slots.every(s => s.length > 0)).toBe(true);
    });
});

describe("flushing monster slots", () => {
    it("put each monster into discard: an indomitable monster revealed by a refill (Mega Satan) stays in play", async () => {
        const satan = game.obtainCard("r-mega_satan", undefined, "monster") as MonsterCard;
        game.decks.monster.addTopPosition(satan); // revealed when slot 0 refills
        const before = game.encounters.visible.slice();
        game.encounters.flushWithException([]);
        await drain();
        for (const c of before) expect(game.encounters.visible).not.toContain(c as never);
        expect(game.encounters.visible).toContain(satan as never);
        expect(game.decks.monster.discard).not.toContain(satan as never);
    });

    // Indomitable only means "can't be covered" (and "expand the slot instead"): it can be put into discard or on the
    // bottom of the deck like any monster (extended rules, Keyworded Abilities).
    it("put each monster into discard: an indomitable monster already in a slot is put into discard too", async () => {
        const satan = game.obtainCard("r-mega_satan", undefined, "monster") as MonsterCard;
        game.decks.monster.addTopPosition(satan);
        game.encounters.discardTop(0); // the refill reveals Mega Satan: a new slot
        await drain();
        expect(game.encounters.visible).toContain(satan as never);
        game.encounters.flushWithException([]);
        await drain();
        expect(game.encounters.visible).not.toContain(satan as never);
        expect(game.decks.monster.discard).toContain(satan as never);
    });

    it("put each monster on the bottom of the deck: an indomitable monster already in a slot goes too", async () => {
        const satan = game.obtainCard("r-mega_satan", undefined, "monster") as MonsterCard;
        game.decks.monster.addTopPosition(satan);
        game.encounters.discardTop(0);
        await drain();
        expect(game.encounters.visible).toContain(satan as never);
        game.encounters.flushToBottomWithException([]);
        await drain();
        expect(game.encounters.visible).not.toContain(satan as never);
        expect(game.decks.monster.cards).toContain(satan as never);
        expect(game.decks.monster.discard).not.toContain(satan as never);
    });

    it("put each monster on the bottom of the deck: an indomitable monster revealed by a refill stays in play", async () => {
        const satan = game.obtainCard("r-mega_satan", undefined, "monster") as MonsterCard;
        game.decks.monster.addTopPosition(satan);
        game.encounters.flushToBottomWithException([]);
        await drain();
        expect(game.encounters.visible).toContain(satan as never);
    });
});

describe("Boss Rush with two monsters of the same name in the slots", () => {
    it("puts the boss on the slot chosen, not on the other monster with that name", async () => {
        const { bossRushEffect } = await import("@/models/effects/monsterEffects");
        const { EffectData } = await import("@/models/cards");
        const [fly, fatty] = game.monsters.map(m => m.card);
        fatty!.changeName(fly!.name, fly!); // both are named "Fly"
        const gurdy = game.obtainCard("b2-gurdy") as MonsterCard;
        game.decks.monster.addTopPosition(gurdy);
        const rush = game.obtainCard("fsp2-boss_rush") as MonsterCard;
        game.select = (async (_p: unknown, _min: number, _max: number, opts: unknown[]) => ({ selected: [opts.includes(fly) ? fly : opts[0]], remaining: [] })) as never;
        await bossRushEffect(game, 1)(new EffectData(rush, () => p1, []));
        expect(game.encounters.slots[0]!.at(-1)).toBe(gurdy);
        expect(game.encounters.slots[1]!.at(-1)).toBe(fatty);
    });
});
