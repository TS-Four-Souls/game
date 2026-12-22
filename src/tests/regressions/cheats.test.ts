import { describe, expect, it } from "bun:test";
import type { ItemCard, LootCard, MonsterCard } from "@/models/cards";
import * as active from "@/models/effects/activeEffect";
import * as passive from "@/models/effects/passiveEffect";
import * as room from "@/models/effects/roomEffects";
import { EffectData } from "@/models/types/cardTypes";
import * as helper from "@/utils/gameRequestHelpers";
import type { Game } from "@/models/game";
import { setupTestGame } from "../testHelpers";
import { TargetBuilder } from "@/models/targetBuilder";

// Cheat requests (allowCheatOptions, on by default) found by the invariant fuzz with FUZZ_CHEATS.
describe("Cheats: removing cards", () => {
    it("a removed curse goes to the monster discard (it wasn't in any zone anymore)", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-isaac", "b2-cain"], playerCount: 2 });
        const curse = game.obtainCard("fsp2-curse_of_impulse") as MonsterCard;
        await game.cardHandler.addCurse(player1, curse);
        expect(player1.curses).toContain(curse);
        helper.executeDebugRemoveCardsRequest(game, { cards: [curse.jsonAPI] } as never, player1);
        expect(player1.curses).not.toContain(curse);
        expect(game.decks.monster.discard).toContain(curse);
    });
});

describe("Refilling shop slots", () => {
    // Ruling: a shop slot is never left empty: refilling it with no treasure left in the deck or its discard ends
    // the game (a draw from an exhausted deck).
    it("a shop slot that can't be refilled (no treasure left) ends the game", async () => {
        const { game } = await setupTestGame({ characters: ["b2-isaac", "b2-cain"], playerCount: 2 });
        const deck = game.decks.treasure;
        deck.drawSeveral(deck.cards.length);
        for (const card of [...deck.discard]) deck.remove(card);
        expect(deck.cards.length + deck.discard.length).toBe(0);
        try { game.shop.removeFromSlot(game.shop.cardsOnTop[0]!); game.shop.fillEmptySpots(); } catch { /* the refill fails */ }
        expect(game.isGameOver).toBe(true);
    });
});

describe("Cheats: looting or gaining a chosen card (found with the network fuzz)", () => {
    // debugLoot with an item in play took it out of play, then refused it ("Hand can only contain loot cards"):
    // the item was lost, and the refused request not recorded, so a rollback replayed a game where it was still there.
    it("looting an item in play is refused and leaves it in play", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-isaac", "b2-cain"], playerCount: 2 });
        const starting = player1.startingItem!;
        expect(() => helper.executeDebugLootRequest(game, { cards: [starting.jsonAPI] } as never, player1)).toThrow();
        expect(player1.inPlay).toContain(starting);
        expect(player1.hand.cards).not.toContain(starting as never);
    });

    it("looting an item become a copy of a trinket (Diplopia) is refused and leaves it in play", async () => {
        // Found with FUZZ_REFUSED: the copy passed the loot checks, left play, then the hand refused it.
        const { game, player1 } = await setupTestGame({ characters: ["b2-isaac", "b2-cain"], playerCount: 2 });
        const trinket = game.obtainCard("r-broken_remote") as LootCard;
        game.cardHandler.addInPlay(player1, trinket as never);
        const diplopia = game.obtainCard("b2-diplopia") as ItemCard;
        game.cardHandler.addInPlay(player1, diplopia);
        const data = new EffectData(diplopia, () => player1, [trinket]);
        active.becomesCopyOfItemUntilEndOfTurnEffect(game)(data);
        expect(diplopia.slug).toBe("r-broken_remote");
        expect(() => helper.executeDebugLootRequest(game, { cards: [diplopia.jsonAPI] } as never, player1)).toThrow();
        expect(player1.inPlay).toContain(diplopia);
    });

    it("gaining a loot card as a treasure is refused and leaves it in the hand", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-isaac", "b2-cain"], playerCount: 2 });
        const loot = game.obtainCard("b2-a_penny") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        try { helper.executeDebugGainTreasureRequest(game, { cards: [loot.jsonAPI] } as never, player1); } catch { /* refused */ }
        expect(player1.hand.cards.includes(loot) || player1.inPlay.includes(loot as never)).toBe(true);
    });
});

describe("A starting item that became a soul", () => {
    // Found with FUZZ_CHEATS: Is You gained The Bone's abilities and became a soul; Forget Me Now destroyed it.
    it("destroyed, it goes outside the game (starting items have no discard pile): it doesn't vanish", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-isaac", "b2-cain"], playerCount: 2 });
        const item = player1.startingItem!;
        game.cardHandler.removeInPlay(player1, item);
        if (player1.inPlay.includes(item)) player1.inPlay.splice(player1.inPlay.indexOf(item), 1);
        item.soul = 1; // as when it has The Bone's abilities ("... this becomes a soul")
        game.cardHandler.addSoul(player1, item);
        expect(player1.souls).toContain(item);
        expect(game.cardHandler.destroyCardsOrSouls([item])).toBe(true);
        expect(player1.souls).not.toContain(item);
        expect(game.cardHandler.outsideGameCards).toContain(item);
    });
});

describe("A copy of Sticky Nickel (Strange Marble)", () => {
    // Found with the invariant fuzz: the copy's "Give this to the player to your left" put the copy in a hand.
    it("isn't given to the player on the left: the copy ceases to exist as it leaves the stack", async () => {
        const { game, player1, player2 } = await setupTestGame({ characters: ["b2-isaac", "b2-cain"], playerCount: 2 });
        const nickel = game.obtainCard("r-sticky_nickel") as LootCard;
        const copy = game.cardHandler.copyCard(nickel, player1) as LootCard;
        copy.parentCard = "rwz-strange_marble";
        const before = player2!.hand.cards.length;
        expect(active.giveThisToPlayerOnLeftEffect(game)(new EffectData(copy, () => player1, []))).toBe(false);
        expect(player2!.hand.cards.length).toBe(before);
        expect(player1.hand.cards).not.toContain(copy);
    });
});

describe("Abilities of a monster card back in play (found with FUZZ_LISTENERS=2)", () => {
    const listeners = (game: Game, event: string) =>
        (game.emitter as unknown as { listeners: Map<string, unknown[]> }).listeners.get(event)?.length ?? 0;

    it("Delirium (while you control this soul, ...) listens once when its abilities are subscribed again", async () => {
        // Its listener is kept when it dies (the soul is gained afterwards): drawn again, it must not listen twice.
        const { game } = await setupTestGame({ characters: ["b2-isaac", "b2-cain"], playerCount: 2 });
        const delirium = game.obtainCard("box-delirium") as MonsterCard;
        game.encounters.forceSetMonsterAtSlot(0, delirium);
        const once = listeners(game, "on:soul:gained");
        const monster = game.encounters.monsterIn(0)!;
        delirium.onAddInPlay(() => monster);
        expect(listeners(game, "on:soul:gained")).toBe(once);
    });

    it("a monster's \"while this is at x [HP]\" stops when it leaves play", async () => {
        // Known monsters: the one replaced in slot 0 mustn't have such a listener itself.
        const { game } = await setupTestGame({ characters: ["b2-isaac", "b2-cain"], playerCount: 2, monsters: ["b2-fly", "b2-fatty"] });
        const before = listeners(game, "on:get:monster:evasion");
        const mask = game.obtainCard("b2-mask_of_infamy") as MonsterCard; // "While this is at 1 [HP], it has +2 [DC]."
        game.encounters.forceSetMonsterAtSlot(0, mask);
        expect(listeners(game, "on:get:monster:evasion")).toBe(before + 1);
        mask.cleanup();
        expect(listeners(game, "on:get:monster:evasion")).toBe(before);
    });
});

describe("A \"this turn\" effect played during the end phase (found with FUZZ_TEMP)", () => {
    // on:turn:end is emitted, then its triggers resolve: a loot played meanwhile (e.g. Soul Heart) must still end
    // with this turn (till:turn:end), not with the next one.
    it("prevent the next 1 damage this turn: gone at the end of this turn", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-isaac", "b2-cain"], playerCount: 2 });
        const soulHeart = game.obtainCard("b2-soul_heart") as LootCard;
        game.emit("on:turn:end", { eventIssuer: player1 });
        passive.preventNextDamageUpToEffect(1, game)(new EffectData(soulHeart, () => player1, [player1]));
        expect(player1.temporaryEffects.length).toBe(1);
        game.emit("till:turn:end", { eventIssuer: player1 });
        expect(player1.temporaryEffects.length).toBe(0);
    });
});

describe("\"Till end of turn\" effects last through the end phase", () => {
    const listeners = (game: Game, event: string) =>
        (game.emitter as unknown as { listeners: Map<string, unknown[]> }).listeners.get(event)?.length ?? 0;

    it("each item they control gains eternal till end of turn: still eternal during the end phase, then the listener is gone", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-isaac", "b2-cain"], playerCount: 2 });
        const item = game.obtainCard("b2-breakfast") as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        expect(item.eternal).toBe(false);
        const source = game.obtainCard("b2-the_d6") as ItemCard;
        const before = listeners(game, "till:turn:end");
        passive.gainEternalTillEndOfTurnEffect(game)(new EffectData(source, () => player1, [player1]));
        expect(item.eternal).toBe(true);
        game.emit("on:turn:end", { eventIssuer: player1 });
        expect(item.eternal).toBe(true); // an end of turn effect can't destroy it
        game.emit("till:turn:end", { eventIssuer: player1 });
        expect(item.eternal).toBe(false);
        expect(listeners(game, "till:turn:end")).toBe(before);
    });

    it("rewards are doubled till end of turn: also for a monster killed during the end phase", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-isaac", "b2-cain"], playerCount: 2 });
        const source = game.obtainCard("b2-the_d6") as ItemCard;
        passive.doubleRewardsTillEndOfTurnEffect(game)(new EffectData(source, () => player1, []));
        game.emit("on:turn:end", { eventIssuer: player1 });
        const before = game.stack.size;
        game.emit("on:death:rewards", { eventIssuer: player1, entity: game.monsters[0]!, reason: "kill", half: false } as never);
        expect(game.stack.size).toBe(before + 1);
        game.emit("till:turn:end", { eventIssuer: player1 });
        game.emit("on:death:rewards", { eventIssuer: player1, entity: game.monsters[0]!, reason: "kill", half: false } as never);
        expect(game.stack.size).toBe(before + 1);
    });
});

describe("The next shop item you purchase this turn costs x (Credit Card)", () => {
    const setup = async () => {
        const { game, player1, player2 } = await setupTestGame({ characters: ["b2-isaac", "b2-cain"], playerCount: 2 });
        const source = game.obtainCard("g2-credit_card") as ItemCard;
        return { game, player1, player2: player2!, source, normal: game.shop.priceAt(0, player1) };
    };

    it("two of them the same turn: the price is back to normal after the purchase", async () => {
        const { game, player1, source, normal } = await setup();
        passive.nextShopItemThisTurnCosts(game, 0)(new EffectData(source, () => player1, []));
        passive.nextShopItemThisTurnCosts(game, 0)(new EffectData(source, () => player1, []));
        expect(game.shop.priceAt(0, player1)).toBe(0);
        game.emit("on:purchase:success", { eventIssuer: player1, index: 0 } as never);
        expect(game.shop.priceAt(0, player1)).toBe(normal);
    });

    it("only for you, and not used up by the top of the treasure deck", async () => {
        const { game, player1, player2, source, normal } = await setup();
        passive.nextShopItemThisTurnCosts(game, 0)(new EffectData(source, () => player1, []));
        expect(game.shop.priceAt(0, player2)).toBe(normal);
        game.emit("on:purchase:success", { eventIssuer: player2, index: 0 } as never);
        game.emit("on:purchase:success", { eventIssuer: player1, index: "top" } as never);
        expect(game.shop.priceAt(0, player1)).toBe(0);
    });

    it("used during the end phase (after the end of turn triggers), it ends with this turn", async () => {
        const { game, player1, player2, source, normal } = await setup();
        game.emit("on:turn:end", { eventIssuer: player1 });
        passive.nextShopItemThisTurnCosts(game, 0)(new EffectData(source, () => player1, []));
        game.emit("till:turn:end", { eventIssuer: player1 });
        expect(game.shop.priceAt(0, player1)).toBe(normal);
        expect(game.shop.priceAt(0, player2)).toBe(normal);
        expect(game.shop.priceOverrides).toEqual([]);
    });
});

describe("Shop items the active player purchases cost x less (room)", () => {
    it("removed between two turns, it doesn't make the next player's items more expensive", async () => {
        const { game } = await setupTestGame({ characters: ["b2-isaac", "b2-cain"], playerCount: 2 });
        const current = game.currentPlayer;
        const other = game.players.find((p) => p !== current)!;
        const source = game.obtainCard("b2-the_d6") as ItemCard;
        room.cheaperShopItemsEffect(game, 2)(new EffectData(source, () => current, []));
        expect(current.priceModifier).toBe(-2);
        game.emit("till:turn:end", { eventIssuer: current });
        expect(current.priceModifier).toBe(0);
        source.cleanup(); // the room is covered before the next turn starts
        expect(current.priceModifier).toBe(0);
        expect(other.priceModifier).toBe(0);
    });
});

describe("A dying monster with HP again (found with the invariant fuzz)", () => {
    // The Collector (+1 HP per counter) died; a player died meanwhile (a counter): Broken Remote put it into discard,
    // then its death gave its soul too (the card was in both).
    it("can't be put into discard as a monster not being attacked", async () => {
        const { game } = await setupTestGame({ characters: ["b2-isaac", "b2-cain"], playerCount: 2 });
        const collector = game.obtainCard("rwz-the_collector") as MonsterCard;
        game.encounters.forceSetMonsterAtSlot(0, collector);
        const monster = game.encounters.monsterIn(0)!;
        expect(game.encounters.monstersNotBeingAttacked).toContain(monster);
        monster.die();
        monster.setCurrentHealthPoints(1);
        expect(game.encounters.monstersNotBeingAttacked).not.toContain(monster);
    });
});

describe("Cheats: putting a room", () => {
    it("a card that isn't a room is refused before it leaves its zone", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-isaac", "b2-cain"], playerCount: 2, rooms: true });
        game.loot(player1, 1);
        const loot = player1.hand.cards[0]!;
        const room = game.rooms!.activeRooms[0]!;
        expect(() => helper.executeDebugPutRoomRequest(game, { card: loot.jsonAPI, toCover: room.jsonAPI } as never, player1)).toThrow();
        expect(player1.hand.cards).toContain(loot);
        expect(game.rooms!.activeRooms[0]).toBe(room);
    });

    it("a room can't cover itself", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-isaac", "b2-cain"], playerCount: 2, rooms: true });
        const room = game.rooms!.activeRooms[0]!;
        expect(() => helper.executeDebugPutRoomRequest(game, { card: room.jsonAPI, toCover: room.jsonAPI } as never, player1)).toThrow();
        expect(game.rooms!.activeRooms[0]).toBe(room);
    });
});

describe("No treasure left (found with the invariant fuzz)", () => {
    it("looking at the top card of an empty treasure deck (Golden Horseshoe) does nothing", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-isaac", "b2-cain"], playerCount: 2 });
        const deck = game.decks.treasure;
        deck.drawSeveral(deck.cards.length);
        for (const card of [...deck.discard]) deck.remove(card);
        const horseshoe = game.obtainCard("b2-golden_horseshoe") as LootCard;
        expect(horseshoe).toBeDefined();
        const data = new EffectData(horseshoe, () => player1, []);
        // It threw that no card could be drawn.
        expect(await active.LookAndPutBottomEffect("treasure", game)(data)).toBe(false);
    });

    it("choosing a starting eternal among the top treasures (Eden replaced in late) with none left does nothing", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-isaac", "b2-cain"], playerCount: 2 });
        const deck = game.decks.treasure;
        deck.drawSeveral(deck.cards.length);
        for (const card of [...deck.discard]) deck.remove(card);
        const inPlay = player1.inPlay.length;
        const data = new EffectData(player1.character, () => player1, []);
        // It put undefined in play (TypeError).
        expect(await active.selectEternalAmongX(game, 3)(data)).toBe(false);
        expect(player1.inPlay.length).toBe(inPlay);
    });
});
