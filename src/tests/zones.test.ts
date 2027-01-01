import { describe, expect, it } from "bun:test";
import type { ItemCard, LootCard } from "@/models/cards";
import { destroyThisEffect } from "@/models/effects/activeEffect";
import type { Game } from "@/models/game";
import { LootCardEffect } from "@/models/stackElement";
import { EffectData } from "@/models/types/cardTypes";
import { makeZone, NOWHERE, ZoneArray, ZoneMarker, zoneConflicts } from "@/models/zones";
import { zoneMarkerProblems } from "./regressions/zones";
import { setupTestGame } from "./testHelpers";

/** Card.zone: each card knows where it is, and a card that changed zones is a new object (Card.zoneVersion). */

const card = () => { const c = { zoneMarker: undefined as unknown as ZoneMarker }; c.zoneMarker = new ZoneMarker(c); return c; };

describe("ZoneMarker", () => {
    it("goes up as the card changes zones, not as it changes control", () => {
        const c = card();
        const hand = makeZone("hand", {}), p1 = makeZone("inplay", {}), p2 = makeZone("inplay", {}), discard = makeZone("discard", {});
        c.zoneMarker.enter(hand);
        const inHand = c.zoneMarker.version;
        c.zoneMarker.leave(hand);
        c.zoneMarker.enter(p1);
        const inPlay = c.zoneMarker.version;
        expect(inPlay).not.toBe(inHand);
        // Taken from one player's play area, then put into another's (or the other way around): a change of control.
        c.zoneMarker.leave(p1);
        c.zoneMarker.enter(p2);
        expect(c.zoneMarker.version).toBe(inPlay);
        c.zoneMarker.enter(p1); // put into p1 while still in p2 (a mistake, see below): taken out of p2 first
        expect(zoneConflicts.splice(0)).toHaveLength(1);
        c.zoneMarker.leave(p2); // left after: it stays where it was put
        expect(c.zoneMarker.zone).toBe(p1);
        expect(c.zoneMarker.version).toBe(inPlay);
        c.zoneMarker.leave(p1);
        c.zoneMarker.enter(discard);
        expect(c.zoneMarker.version).not.toBe(inPlay);
        c.zoneMarker.leave(discard);
        expect(c.zoneMarker.zone).toBe(NOWHERE);
    });

    it("a ZoneArray marks what it holds; moving a card in it keeps it there", () => {
        const zone = makeZone("hand", {});
        const [a, b, c] = [card(), card(), card()];
        const array = ZoneArray.create(zone, [a, b]);
        array.push(c);
        expect([a, b, c].map(x => x.zoneMarker.zone)).toEqual([zone, zone, zone]);
        const version = a.zoneMarker.version;
        array.move(0, 2);
        expect([...array]).toEqual([b, c, a]);
        expect(a.zoneMarker.version).toBe(version);
        array.splice(0, 1);
        expect(b.zoneMarker.zone).toBe(NOWHERE);
        expect(array.pop()).toBe(a);
        expect(a.zoneMarker.zone).toBe(NOWHERE);
        expect(array.filter(() => true)).not.toBeInstanceOf(ZoneArray);
    });

    it("a card put into a zone is taken out of the one it was in: it is in one zone only", () => {
        const hand = ZoneArray.create(makeZone("hand", {}));
        const [a, b] = [card(), card()];
        // Taken from a deck, a discard or outside the game: leaving those has no effect, the card is simply taken out.
        const discard = ZoneArray.create(makeZone("discard", {}), [a]);
        hand.push(a);
        expect([...discard]).toEqual([]);
        expect([...hand]).toEqual([a]);
        expect(zoneConflicts).toEqual([]);
        // Still in play: the game must take it out (its abilities end...). It is taken out all the same, and recorded.
        const inPlay = ZoneArray.create(makeZone("inplay", {}), [b]);
        hand.push(b);
        expect([...inPlay]).toEqual([]);
        expect(b.zoneMarker.zone).toBe(hand.zone);
        expect(zoneConflicts.splice(0)).toEqual([expect.stringContaining("put into hand while still in inplay")]);
        // Put in again where it already is: still once.
        hand.push(a);
        expect([...hand]).toEqual([b, a]);
        expect(zoneConflicts.splice(0)).toEqual([expect.stringContaining("put into hand while still in hand")]);
    });
});

describe("Card.zone in a game", () => {
    async function setup(): Promise<{ game: Game; player1: Game["players"][number]; player2: Game["players"][number] }> {
        const result = await setupTestGame({ randomSeed: "zones", characters: ["b2-isaac", "b2-lilith"] });
        await result.game.resolveEntireStack();
        return { game: result.game, player1: result.player1, player2: result.player2! };
    }

    it("follows a card from the deck to a hand, play, another player and the discard", async () => {
        const { game, player1, player2 } = await setup();
        expect(zoneMarkerProblems(game)).toEqual([]);
        const loot = game.decks.loot.draw() as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        expect(loot.heldBy()).toBe(player1);
        expect(loot.isIn("hand", player1)).toBe(true);
        const item = game.decks.treasure.draw() as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        expect(game.getOwner(item)).toBe(player1);
        expect(game.cardHandler.isInPlay(item)).toBe(true);
        const version = item.zoneVersion;
        game.cardHandler.swapItems(item, player2.inPlay.find(c => !c.eternal) ?? (() => { const other = game.decks.treasure.draw() as ItemCard; game.cardHandler.addInPlay(player2, other); return other; })());
        expect(game.getOwner(item)).toBe(player2);
        expect(item.zoneVersion).toBe(version); // a change of control
        game.cardHandler.destroyCardsOrSouls([item]);
        expect(item.isIn("discard", game.decks.treasure)).toBe(true);
        expect(game.getOwner(item)).toBeNull();
        expect(item.zoneVersion).not.toBe(version);
        expect(zoneMarkerProblems(game)).toEqual([]);
    });

    it("a card put into play, a hand or souls from a deck or a discard leaves it", async () => {
        const { game, player1 } = await setup();
        const item = game.decks.treasure.cards[3] as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        expect(game.decks.treasure.cards).not.toContain(item);
        const loot = game.decks.loot.cards[0] as LootCard;
        game.cardHandler.discard(loot);
        game.cardHandler.addCardToHand(player1, loot);
        expect(game.decks.loot.discard).not.toContain(loot);
        expect(player1.hand.cards).toContain(loot);
        expect(zoneMarkerProblems(game)).toEqual([]);
    });

    it("discarding a card takes it out of the zone it is in, as the game does", async () => {
        const { game, player1, player2 } = await setup();
        const soul = game.decks.monster.cards.find(c => c.soul > 0)!;
        game.cardHandler.addSoul(player2, soul);
        game.cardHandler.discard(soul);
        expect(player2.souls).not.toContain(soul);
        expect(soul.isIn("discard", game.decks.monster)).toBe(true);
        // A player's character never leaves play.
        game.cardHandler.discard(player1.character);
        expect(player1.character.isIn("character", player1)).toBe(true);
        expect(zoneMarkerProblems(game)).toEqual([]);
    });

    it("a card in play as a copy of a card of another type goes to its own discard as it is discarded", async () => {
        const { game, player1 } = await setup();
        const item = game.decks.treasure.draw() as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        const loot = game.decks.loot.cards[0] as LootCard;
        item.becomesCopyOf(loot, (c) => game.cardHandler.attachEffectsToCard(c, true));
        expect(item.type).toBe("loot"); // a copy of the loot card...
        game.cardHandler.discard(item); // ...till it leaves play: it is the treasure again
        expect(item.isIn("discard", game.decks.treasure)).toBe(true);
        expect(player1.inPlay).not.toContain(item);
        expect(zoneMarkerProblems(game)).toEqual([]);
    });

    it("\"Destroy this\" doesn't destroy the card put back into play before it resolved: another object", async () => {
        const { game, player1 } = await setup();
        const item = game.decks.treasure.draw() as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        const data = new EffectData(item, () => player1, []);
        game.cardHandler.destroyCardsOrSouls([item]);
        game.decks.treasure.getFromDiscard(item);
        game.cardHandler.addInPlay(player1, item);
        expect(data.itMoved).toBe(true);
        expect(destroyThisEffect(game)(data)).toBe(false);
        expect(player1.inPlay).toContain(item);
    });

    describe("a loot card being played is on the stack, with its effect", () => {
        async function play(slug: string) {
            const { game, player1, player2 } = await setup();
            const loot = game.decks.loot.getCardFromSlug(slug) as LootCard;
            game.cardHandler.addCardToHand(player1, loot);
            game.actions.playCard(player1, player1.hand.cards.indexOf(loot));
            const effect = game.stack.peek() as LootCardEffect;
            expect(effect).toBeInstanceOf(LootCardEffect);
            expect(loot.isIn("stack", effect)).toBe(true);
            expect(loot.heldBy()).toBeUndefined();
            expect(player1.hand.cards).not.toContain(loot);
            expect(zoneMarkerProblems(game)).toEqual([]);
            return { game, player1, player2, loot, effect };
        }

        it("then in the discard once it resolves", async () => {
            const { game, loot } = await play("b2-a_nickel");
            await game.actions.resolveStack();
            expect(loot.isIn("discard", game.decks.loot)).toBe(true);
            expect(zoneMarkerProblems(game)).toEqual([]);
        });

        it("in the discard if it is cancelled", async () => {
            const { game, loot } = await play("b2-a_nickel");
            game.cancelStack();
            expect(loot.isIn("discard", game.decks.loot)).toBe(true);
            expect(zoneMarkerProblems(game)).toEqual([]);
        });

        it("a trinket enters play from it", async () => {
            const { game, player1, loot } = await play("b2-bloody_penny");
            await game.actions.resolveStack();
            expect(loot.isIn("inplay", player1)).toBe(true);
            expect(zoneMarkerProblems(game)).toEqual([]);
        });

        it("a copy is on it too, and in no zone once it resolves or is cancelled", async () => {
            const { game, player1, loot, effect } = await play("b2-a_nickel");
            const [resolved, cancelled] = [0, 1].map(() => {
                const copy = game.cardHandler.copyCard(loot, player1) as LootCard;
                copy.afterEffect = "nothing";
                const copyEffect = new LootCardEffect(player1, copy, []);
                game.addToStack(copyEffect);
                expect(copy.isIn("stack", copyEffect)).toBe(true);
                return copy;
            });
            game.cancelStack(); // the second copy
            expect(cancelled!.zone).toBe(NOWHERE);
            await game.actions.resolveStack(); // the first copy
            expect(resolved!.zone).toBe(NOWHERE);
            expect(loot.isIn("stack", effect)).toBe(true); // the card itself, under them
            expect(zoneMarkerProblems(game)).toEqual([]);
        });

        it("put elsewhere meanwhile (given to another player), it is taken off it, and its effect knows it moved", async () => {
            const { game, player2, loot, effect } = await play("b2-a_nickel");
            const played = loot.zoneVersion;
            game.cardHandler.addCardToHand(player2, loot); // no zone conflict (the suite fails on one)
            expect(loot.isIn("hand", player2)).toBe(true);
            expect(loot.zoneVersion).not.toBe(played);
            expect(game.stack.elements).toContain(effect);
            expect(zoneMarkerProblems(game)).toEqual([]);
        });
    });

    describe("moveCard: a card taken out of its zone as the game does, then put where it goes", () => {
        it("a loot card from the deck to a hand, then to the bottom of the loot deck", async () => {
            const { game, player1 } = await setup();
            const loot = game.decks.loot.cards[2] as LootCard;
            expect(game.cardHandler.moveCard(loot, { kind: "hand", player: player1 })).toBe(true);
            expect(loot.isIn("hand", player1)).toBe(true);
            expect(game.decks.loot.cards).not.toContain(loot);
            expect(game.cardHandler.moveCard(loot, { kind: "hand", player: player1 })).toBe(false); // already there
            expect(game.cardHandler.moveCard(loot, { kind: "bottom" })).toBe(true);
            expect(player1.hand.cards).not.toContain(loot);
            expect(game.decks.loot.cards.at(-1)).toBe(loot);
            expect(zoneMarkerProblems(game)).toEqual([]);
        });

        it("an item to another player's play area, or a soul to another player's souls: a change of control", async () => {
            const { game, player1, player2 } = await setup();
            const item = game.decks.treasure.cards[0] as ItemCard;
            expect(game.cardHandler.moveCard(item, { kind: "inplay", player: player1 })).toBe(true);
            const version = item.zoneVersion;
            expect(game.cardHandler.moveCard(item, { kind: "inplay", player: player2 })).toBe(true);
            expect(item.isIn("inplay", player2)).toBe(true);
            expect(player1.inPlay).not.toContain(item);
            expect(item.zoneVersion).toBe(version); // the same object
            expect(game.cardHandler.moveCard(item, { kind: "inplay", player: player2 })).toBe(false);
            const soul = game.decks.monster.cards.find(c => c.soul > 0)!;
            expect(game.cardHandler.moveCard(soul, { kind: "soul", player: player1 })).toBe(true);
            const soulVersion = soul.zoneVersion;
            expect(game.cardHandler.moveCard(soul, { kind: "soul", player: player2 })).toBe(true);
            expect(player2.souls).toContain(soul);
            expect(player1.souls).not.toContain(soul);
            expect(soul.zoneVersion).toBe(soulVersion);
            expect(zoneMarkerProblems(game)).toEqual([]);
        });

        it("an item in play as a copy of a loot card leaves play, then goes to the bottom of its own deck", async () => {
            const { game, player1 } = await setup();
            const item = game.decks.treasure.draw() as ItemCard;
            game.cardHandler.addInPlay(player1, item);
            item.becomesCopyOf(game.decks.loot.cards[0] as LootCard, (c) => game.cardHandler.attachEffectsToCard(c, true));
            expect(item.type).toBe("loot");
            expect(game.cardHandler.moveCard(item, { kind: "bottom" })).toBe(true);
            expect(game.decks.treasure.cards.at(-1)).toBe(item);
            expect(player1.inPlay).not.toContain(item);
            expect(zoneMarkerProblems(game)).toEqual([]);
        });

        it("to the discard, then outside the game; a player's character stays where it is", async () => {
            const { game, player1 } = await setup();
            const item = game.decks.treasure.draw() as ItemCard;
            game.cardHandler.addInPlay(player1, item);
            expect(game.cardHandler.moveCard(item, { kind: "discard" })).toBe(true);
            expect(item.isIn("discard", game.decks.treasure)).toBe(true);
            expect(player1.inPlay).not.toContain(item);
            expect(game.cardHandler.moveCard(item, { kind: "discard" })).toBe(false);
            expect(game.cardHandler.moveCard(item, { kind: "outside" })).toBe(true);
            expect(item.isIn("outside")).toBe(true);
            expect(game.decks.treasure.discard).not.toContain(item);
            for (const to of [{ kind: "discard" }, { kind: "bottom" }, { kind: "outside" }] as const)
                expect(game.cardHandler.moveCard(player1.character, to)).toBe(false);
            expect(player1.character.isIn("character", player1)).toBe(true);
            expect(zoneMarkerProblems(game)).toEqual([]);
        });
    });
});
