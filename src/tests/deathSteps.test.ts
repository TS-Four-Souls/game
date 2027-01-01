import { EffectData, type ItemCard, type LootCard, type MonsterCard } from "@/models/cards";
import * as active from "@/models/effects/activeEffect";
import { DeathOnStack } from "@/models/stackElement";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "../models/entities/player";
import { Game } from "../models/game";
import { setupTestGame } from "./testHelpers";

// Rules, Player Death.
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

    it("with a timer, a cancelled death of the active player doesn't cost a round; one that happens does", async () => {
        inPlay(p1, "rwz-girlfriend");
        game.gameParameters.timer.value = 10;
        (game as unknown as { _timerIsUsed: boolean })._timerIsUsed = true;
        game.entityHandler.kill(p2, p1, { card: p2.character, visualEffectBox: undefined });
        await resolveDeath();
        active.cancelStackEffect(game)(new EffectData(p2.character, () => p2, [], undefined as never));
        await game.resolveCallbacks();
        await drain();
        expect(p1.isDead).toBe(false);
        expect(game.gameParameters.timer.value).toBe(10);

        const active2 = game.currentPlayer;
        game.entityHandler.kill(p1, active2, { card: p1.character, visualEffectBox: undefined });
        await game.resolveEntireStack(); // the death ends the turn (everyone heals as it ends)
        expect(game.gameParameters.timer.value).toBe(9);
    });

    it("the stack reset during the death of a player who must attack (loop vote): the turn still ends", async () => {
        inPlay(p1, "rwz-girlfriend");
        game.entityHandler.kill(p2, p1, { card: p2.character, visualEffectBox: undefined });
        await resolveDeath();
        p1.mustAttack("topDeck", p2.character, false); // e.g. I Am Error resolving above the death: "You must make an additional attack on the monster deck."
        game.cancelEverything();
        await game.resolveCallbacks();
        await drain();
        expect(p1.isDead).toBe(false);
        expect(game.currentPlayer).toBe(p2);
    });
});

// Rules, Leaving Play: a card that leaves play and comes back is a new object.
describe("A monster back in play before its death finishes", () => {
    it("stays in its slot (Ragling put on the monster deck, then drawn by the refill of an event's slot)", async () => {
        await game.resolveEntireStack();
        const ragling = game.obtainCard("g2-ragling") as MonsterCard; // "When this dies, after gaining rewards, the active player rolls- 1 or 6: Put this on top of the Monster Deck."
        game.encounters.forceSetMonsterAtSlot(0, ragling);
        game.decks.monster.addTopPosition(game.obtainCard("b2-chest_2") as MonsterCard); // an event: it refills Ragling's slot, then its own slot draws Ragling
        game.random = () => 5.5 / 6;
        game.entityHandler.kill(p1, game.monsters.find((m) => m.card === ragling)!, { card: ragling, visualEffectBox: undefined });
        await game.resolveEntireStack();

        expect(game.encounters._slots.flat().filter((c) => c === ragling).length).toBe(1);
        expect(game.monsters.some((m) => m.card === ragling)).toBe(true);
        expect(game.decks.monster.discard).not.toContain(ragling);
    });
});

describe("A dying monster, still in its slot till its death finishes", () => {
    it("isn't a monster not being attacked (Broken Remote can't put it into discard)", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-samson", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"] });
        await game.resolveEntireStack();
        const [dying, other] = game.monsters;
        dying!.die();
        let options: unknown[] = [];
        game.select = (async (_p: unknown, _min: number, _max: number, opts: unknown[]) => { options = opts; return { selected: [], remaining: opts }; }) as never;

        await active.putRoomOrMonsterIntoDiscardEffect(game, true)(new EffectData(player1.character, () => player1, []));
        expect(options).toContain(other!.card);
        expect(options).not.toContain(dying!.card);
    });

    it("Ballos back in another slot while its dead copy's death finishes: Broken Remote discards the new one", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-samson", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"] });
        await game.resolveEntireStack();
        const ballos = game.obtainCard("rwz-ballos") as MonsterCard;
        game.encounters.forceSetMonsterAtSlot(0, ballos);
        const dying = game.monsters[0]!;
        const fatty = game.monsters[1]!.card;
        dying.die();
        // Its death trigger puts it in a slot not being attacked, as a new monster.
        game.select = (async (_p: unknown, _min: number, _max: number, opts: unknown[]) => ({ selected: [opts.includes(fatty) ? fatty : ballos], remaining: [] })) as never;
        await game.encounters.selectValidIndexAndDraw(game, player1, new EffectData(ballos, () => player1, []), false, [ballos], ballos);
        const back = game.monsters[1]!;
        expect(back.card).toBe(ballos);
        expect(back).not.toBe(dying);

        await active.putRoomOrMonsterIntoDiscardEffect(game, true)(new EffectData(player1.character, () => player1, []));
        expect(game.monsters[1]!.card).toBe(fatty);
        expect(game.monsters[0]).toBe(dying); // it leaves its slot as its death finishes
        expect(game.decks.monster.discard).toContain(ballos);
    });

    it("Ballos back in another slot while its dead copy's death finishes: the slot chosen by its card is the new one's (The Adversary covers it)", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-samson", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"] });
        await game.resolveEntireStack();
        const ballos = game.obtainCard("rwz-ballos") as MonsterCard;
        game.encounters.forceSetMonsterAtSlot(0, ballos);
        const dying = game.monsters[0]!;
        const fatty = game.monsters[1]!.card;
        dying.die();
        game.select = (async (_p: unknown, _min: number, _max: number, opts: unknown[]) => ({ selected: [opts.includes(fatty) ? fatty : ballos], remaining: [] })) as never;
        await game.encounters.selectValidIndexAndDraw(game, player1, new EffectData(ballos, () => player1, []), false, [ballos], ballos);

        await active.putTopMonsterInAnotherSlotEffect(game)(new EffectData(fatty, () => player1, []));
        expect(game.encounters.slots[0]).toEqual([]); // its card left it (in one slot only): it waits, empty and not covered, for the death to finish
        expect(game.encounters.slots[1]!.length).toBe(3);
    });

    it("Ballos back in another slot while its dead copy's death finishes: an ambush on it covers the new one, and the dead copy leaves as its death finishes", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-samson", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"] });
        await game.resolveEntireStack();
        const ballos = game.obtainCard("rwz-ballos") as MonsterCard;
        game.encounters.forceSetMonsterAtSlot(0, ballos);
        const dying = game.monsters[0]!;
        const fatty = game.monsters[1]!.card;
        dying.die();
        game.select = (async (_p: unknown, _min: number, _max: number, opts: unknown[]) => ({ selected: [opts.includes(fatty) ? fatty : ballos], remaining: [] })) as never;
        await game.encounters.selectValidIndexAndDraw(game, player1, new EffectData(ballos, () => player1, []), false, [ballos], ballos);
        expect(game.encounters.slots[1]!.at(-1)).toBe(ballos);

        const butt = game.obtainCard("rwz-greed_butt") as LootCard;
        const monster = game.cardHandler.ambush(ballos, butt);
        expect(game.encounters.slots[0]).toEqual([]); // its card left it (in one slot only): it waits, empty and not covered, for the death to finish
        expect(game.encounters.slots[1]!.at(-2)).toBe(ballos);
        expect(monster).toBe(game.monsters[1]);

        // Its death finishes: the dead copy leaves its slot, and the card stays only under the ambush.
        expect(game.encounters.takeKilled(dying)).toBe(0);
        const shown = game.encounters.slots.filter(s => s.includes(ballos)).length;
        expect(shown).toBe(1);
    });

    it("stays dead as the turn ends (not healed: damage to each monster doesn't kill it again, e.g. Wrath)", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-samson", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"] });
        await game.resolveEntireStack();
        const [dying, other] = game.monsters;
        dying!.die();
        game.entityHandler.dealDamage(player1, other!, { card: player1.character, visualEffectBox: undefined }, 1);
        await game.resolveEntireStack();

        await game.endTurn();
        await game.resolveEntireStack();
        expect(dying!.isDead).toBe(true);
        expect(dying!.currentHealthPoints).toBe(0);
        expect(other!.currentHealthPoints).toBe(other!.healthPoints);
    });
});
