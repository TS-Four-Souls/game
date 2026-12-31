import { describe, expect, it } from "bun:test";
import type { ItemCard, LootCard } from "@/models/cards";
import { destroyThisEffect } from "@/models/effects/activeEffect";
import type { Game } from "@/models/game";
import { EffectData } from "@/models/types/cardTypes";
import { makeZone, NOWHERE, ZoneArray, ZoneMarker } from "@/models/zones";
import { zoneMarkerProblems } from "./regressions/zones";
import { setupTestGame } from "./testHelpers";

/** Card.zone: each card knows where it is, and a card that changed zones is a new object (Card.zoneVersion). */

const card = () => ({ zoneMarker: new ZoneMarker() });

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
        c.zoneMarker.enter(p1);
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
});
