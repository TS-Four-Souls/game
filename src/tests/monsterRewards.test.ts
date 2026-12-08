import { type MonsterCard, type RoomCard } from "@/models/cards";
import { DiceRoll } from "@/models/stackElement";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "../models/entities/player";
import { Game } from "../models/game";
import { setupTestGame } from "./testHelpers";

// Rules (Monster Death): gaining rewards doesn't use the stack (only a roll reward's dice roll does),
// and the rewards are gained (on:death:rewards) once the roll rewards resolved.
let game: Game;
let p1: Player;

beforeEach(async () => {
    const s = await setupTestGame({
        characters: ["fsp2-guppy", "b2-lilith"],
        monsters: ["b2-fly", "b2-fatty"],
        monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
        treasureDeck: ["b2-boomerang", "b2-no", "b2-blank_card"],
        playerCount: 2,
    });
    game = s.game;
    p1 = s.player1;
    game.resetStack();
    game.resetCallbacks();
});

async function drain(): Promise<void> {
    for (let i = 0; i < 40 && !game.stack.isEmpty(); i++)
        await game.actions.resolveStack();
}

function killInSlot(slug: string): MonsterCard {
    const card = game.obtainCard(slug) as MonsterCard;
    game.encounters.forceSetMonsterAtSlot(0, card);
    game.resetStack();
    game.entityHandler.kill(p1, game.monsters[0]!, { card, visualEffectBox: undefined });
    return card;
}

describe("Monster rewards (46)", () => {
    it("a shop item reward is gained without going on the stack", async () => {
        const shopItem = game.shop.itemsInShop.find(c => c !== undefined)!;
        killInSlot("rwz-shopkeeper"); // rewards: 1 shop item
        await game.actions.resolveStack(); // the death: the reward is gained at once, nothing to resolve first
        expect(p1.inPlay).toContain(shopItem);
    });

    it("rewards are gained (on:death:rewards) once the roll rewards resolved", async () => {
        let rollsOnStackAtRewards = null as number | null;
        game.emitter.on("on:death:rewards", () => {
            rollsOnStackAtRewards = game.stack.elements.filter(e => e instanceof DiceRoll).length;
        });
        killInSlot("b2-keeper_head"); // rewards: roll ¢
        await game.actions.resolveStack(); // the death: the roll reward is on the stack
        expect(game.stack.elements.some(e => e instanceof DiceRoll)).toBe(true);
        expect(rollsOnStackAtRewards).toBeNull();
        await drain();
        expect(rollsOnStackAtRewards).toBe(0);
    });
});

describe("Kills (49, 52)", () => {
    it("\"each time you kill a monster or player\" doesn't trigger on an attackable item (Head of the Keeper)", async () => {
        const p2 = game.players[1]!;
        game.cardHandler.addInPlay(p1, game.obtainCard("fsp2-head_of_the_keeper") as never); // "Each time you kill a monster or player, gain 2¢."
        const bag = game.obtainCard("r-punching_bag")!; // "This item can be attacked."
        game.cardHandler.addInPlay(p2, bag as never);
        const coins = p1.coins;
        game.entityHandler.kill(p1, bag.entity!, { card: bag, visualEffectBox: undefined });
        await drain();
        expect(p1.coins).toBe(coins + 5); // the bag's 5¢ reward, no +2¢
        game.entityHandler.kill(p1, game.monsters[0]!, { card: p1.character, visualEffectBox: undefined });
        await drain();
        expect(p1.coins).toBeGreaterThanOrEqual(coins + 5 + 2); // a monster: +2¢ (and its rewards)
    });

    it("a kill sets HP to 0: preventing that death leaves 1 HP", () => {
        const p2 = game.players[1]!;
        expect(p2.currentHealthPoints).toBe(2);
        game.entityHandler.kill(p1, p2, { card: p1.character, visualEffectBox: undefined });
        expect(p2.currentHealthPoints).toBe(0);
        game.entityHandler.preventDeath(p2);
        expect(p2.currentHealthPoints).toBe(1);
        expect(game.stack.isEmpty()).toBe(true);
    });
});

describe("Healing (55)", () => {
    it("a dead player can't be healed by an ability, but heals at the end of the turn", async () => {
        const p2 = game.players[1]!;
        game.entityHandler.kill(p1, p2, { card: p1.character, visualEffectBox: undefined });
        await drain();
        expect(p2.isDead).toBe(true);
        game.entityHandler.heal(p2, "full");
        expect(p2.currentHealthPoints).toBe(0);
        await game.endTurn();
        await drain();
        expect(p2.currentHealthPoints).toBe(p2.healthPoints);
    });
});

describe("Attackable objects that aren't monsters (47, 48)", () => {
    it("Gus dies like a monster: rewards, then the active player gains it as a soul", async () => {
        const s = await setupTestGame({
            characters: ["fsp2-guppy", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-boomerang", "b2-no", "b2-blank_card"],
            playerCount: 2,
            rooms: true,
        });
        game = s.game;
        p1 = s.player1;
        const gus = game.obtainCard("r-gus") as RoomCard; // rewards: 1 soul, each player gains +1 treasure
        game.rooms!.forceRoomAtSlot(0, gus);
        await drain();
        const items = game.players.map(p => p.inPlay.length);
        game.entityHandler.kill(p1, gus.entity!, { card: gus, visualEffectBox: undefined });
        await drain();
        expect(p1.souls).toContain(gus);
        expect(p1.totalSouls).toBe(1);
        expect(game.rooms!.activeRooms).not.toContain(gus);
        expect(game.players.map(p => p.inPlay.length)).toEqual(items.map(n => n + 1));
    });

    it("destroying Punching Bag outside combat kills it: its reward, then the discard", async () => {
        const p2 = game.players[1]!;
        const bag = game.obtainCard("r-punching_bag")!; // "This item can be attacked." rewards: 5¢
        game.cardHandler.addInPlay(p2, bag as never);
        let destroyedEvents = 0;
        game.emitter.on("on:item:destroyed", (e) => { if (e.cards.includes(bag)) destroyedEvents++; });
        const coins = p1.coins;
        expect(game.cardHandler.destroyCardsOrSouls([bag])).toBe(true);
        await drain();
        expect(p1.coins).toBe(coins + 5); // the active player gains the rewards
        expect(p2.inPlay).not.toContain(bag);
        expect(game.decks.treasure.discard).toContain(bag as never);
        expect(destroyedEvents).toBe(1); // destroyed once: then it dies
    });
});

describe("Cancelled death (54)", () => {
    it("a player healed while their death is on the stack keeps that HP when the death is cancelled", () => {
        const p2 = game.players[1]!;
        game.entityHandler.addHealth(p2, 2); // 4 HP
        p2.receiveDamage(p2.currentHealthPoints);
        game.entityHandler.death(p2, p1, { card: p1.character, visualEffectBox: undefined });
        game.entityHandler.heal(p2, 3); // allowed: not dead yet
        game.cancelStackElement(game.stack.peek()!);
        expect(p2.currentHealthPoints).toBe(3);
    });
});

describe("Monster death steps (45)", () => {
    it("\"when this dies\" resolves before the rewards are gained (Greedling)", async () => {
        // Rewards 7¢; "When this dies, the active player chooses a player. They lose 7¢."
        game.select = (async (_p: Player, _min: number, max: number, options: unknown[]) =>
            ({ selected: options.includes(p1) ? [p1] : options.slice(0, max), remaining: [] })) as never;
        game.loseCoins(p1, p1.coins, true, "other");
        killInSlot("b2-greedling");
        await drain();
        expect(p1.coins).toBe(7); // loses 7 (has none), then gains 7
    });

    it("\"after gaining rewards\" triggers only after the other death triggers and the rewards (Charmed Bony)", async () => {
        // Rewards 5¢; "When this dies, after gaining rewards, choose another player. They gain 5¢."
        const empathy = game.obtainCard("r-curse_of_empathy") as MonsterCard; // "Each time a monster dies, discard a loot card and lose 1¢."
        await game.cardHandler.addCurse(p1, empathy);
        game.resetStack();
        game.gainCoins(p1, 3, "debug");
        game.loot(p1, 1);
        const coins = p1.coins;
        killInSlot("r-charmed_bony");
        await game.actions.resolveStack(); // the death: only the step-2 trigger (Curse Of Empathy)
        expect(game.stack.size).toBe(1);
        expect(p1.coins).toBe(coins);
        await game.actions.resolveStack(); // Curse Of Empathy (-1¢); then the rewards (+5¢); then Charmed Bony's trigger
        expect(p1.coins).toBe(coins - 1 + 5);
        expect(game.stack.size).toBe(1);
        await drain();
    });
});

describe("Monster death: discard before refill (40)", () => {
    it("with an empty monster deck and discard, the dead monster is reshuffled back into its slot (no game over)", async () => {
        for (const card of [...game.decks.monster.cards]) {
            game.obtainCard(card.slug, card.globalId, "monster");
            game.cardHandler.putOutsideGame(card);
        }
        for (const card of [...game.decks.monster.discard]) {
            game.obtainCard(card.slug, card.globalId, "monster");
            game.cardHandler.putOutsideGame(card);
        }
        expect(game.decks.monster.cards.length).toBe(0);
        expect(game.decks.monster.discard.length).toBe(0);
        const fly = game.monsters.find(m => m.card.slug === "b2-fly")!.card; // no soul: goes to discard
        game.entityHandler.kill(p1, fly.entity!, { card: fly, visualEffectBox: undefined });
        await drain();
        expect(game.isGameOver).toBe(false);
        expect(game.encounters.visible).toContain(fly as never);
    });
});
