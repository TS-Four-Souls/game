import type { LootCard, MonsterCard, TreasureCard } from "@/models/cards";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "@/models/entities/player";
import { Game } from "@/models/game";
import { setupTestGame } from "../testHelpers";

let game: Game;
let p1: Player;

beforeEach(async () => {
    const s = await setupTestGame({
        characters: ["b2-isaac", "b2-judas"],
        monsters: ["b2-fly", "b2-fatty"],
        playerCount: 2,
    });
    game = s.game;
    p1 = s.player1;
    game.resetStack();
    game.resetCallbacks();
});

describe("Deck: reshuffle when the deck runs out", () => {
    it("drawing the last card of the loot deck returns it, then shuffles the discard back in", () => {
        const deck = game.decks.loot;
        const drawn: LootCard[] = [];
        while (deck.length > 1) drawn.push(deck.draw());
        for (const c of drawn) deck.addDiscardTop(c);
        const discardBefore = deck.discard.length;
        const last = deck.cards[0]!;
        const card = deck.draw();
        expect(card).toBe(last);
        // Rules: when a deck runs out, its discard is shuffled into a new deck right away.
        expect(deck.discard.length).toBe(0);
        expect(deck.cards.length).toBe(discardBefore);
    });
});

function emptyDeck(type: "treasure" | "loot" | "monster"): void {
    const deck = game.decks[type];
    for (const card of [...deck.cards, ...deck.discard]) {
        game.obtainCard(card.slug, card.globalId, type);
        game.cardHandler.putOutsideGame(card);
    }
    expect(deck.cards.length).toBe(0);
    expect(deck.discard.length).toBe(0);
}

// Ruling: drawing from a deck with no card left, even after shuffling its discard in, ends the game (isGameOver).
describe("Deck and discard both empty: a draw ends the game", () => {
    it("gaining a treasure with an empty treasure deck and discard ends the game", () => {
        emptyDeck("treasure");
        try { game.gainTreasure(p1, 1); } catch { /* the draw fails */ }
        expect(game.isGameOver).toBe(true);
    });

    it("looting with an empty loot deck and discard ends the game", () => {
        emptyDeck("loot");
        try { game.loot(p1, 1); } catch { /* the draw fails */ }
        expect(game.isGameOver).toBe(true);
    });

    it("purchasing a shop item when the treasure deck and discard are empty ends the game (its slot can't be refilled)", async () => {
        await game.resolveEntireStack();
        const player = game.currentPlayer;
        emptyDeck("treasure");
        player.gainCoins(20);
        game.actions.declarePurchase(player);
        try { game.actions.purchase(player, 0); } catch { /* the refill fails */ }
        expect(game.isGameOver).toBe(true);
    });
});

// Ruling: drawing the i-th card from the top with fewer than i cards left shuffles the discard and puts it under them.
describe("Drawing a card deeper than the deck", () => {
    it("the 3rd card from the top with 2 cards left: the discard is shuffled in under them, and the 3rd card comes from it", () => {
        const deck = game.decks.loot;
        const discarded: LootCard[] = [];
        while (deck.length > 2) discarded.push(deck.draw());
        for (const c of discarded) deck.addDiscardTop(c);
        const [first, second] = deck.cards;
        const third = deck.drawCardAt(2);
        expect(discarded).toContain(third);
        expect(deck.discard.length).toBe(0);
        expect(deck.cards.slice(0, 2)).toEqual([first!, second!]); // the two cards left stay on top
        expect(deck.cards.length).toBe(2 + discarded.length - 1); // the 2 left, then the discard but the card taken
        expect(game.isGameOver).toBe(false);
    });

    it("the 2nd card from the top with 2 cards left: no shuffle", () => {
        const deck = game.decks.loot;
        const discarded: LootCard[] = [];
        while (deck.length > 2) discarded.push(deck.draw());
        for (const c of discarded) deck.addDiscardTop(c);
        const second = deck.cards[1]!;
        expect(deck.drawCardAt(1)).toBe(second);
        expect(deck.discard.length).toBe(discarded.length);
    });
});

// Ruling: "look at the top x cards" with fewer than x cards in the deck shuffles the discard in under them; with
// still fewer, only those are looked at (the game doesn't end).
describe("Looking at the top x cards of a deck holding fewer", () => {
    it("the discard is shuffled in under the deck to make up the x cards", () => {
        const deck = game.decks.treasure;
        const discarded: TreasureCard[] = [];
        while (deck.length > 2) discarded.push(deck.draw());
        for (const c of discarded) deck.addDiscardTop(c);
        const top2 = deck.cards.slice(0, 2);
        const looked = game.cardHandler.getFirstCardsOfDeck("treasure", 4);
        expect(looked.length).toBe(4);
        expect(looked.slice(0, 2)).toEqual(top2);
        for (const c of looked.slice(2)) expect(discarded).toContain(c);
        expect(game.isGameOver).toBe(false);
    });

    it("with fewer cards even with the discard, only those are looked at, and the game goes on", () => {
        const cards = game.decks.treasure.cards.slice(0, 2);
        emptyDeck("treasure");
        game.decks.treasure.addTopPosition(cards[0]!);
        game.decks.treasure.addDiscardTop(cards[1]!);
        const looked = game.cardHandler.getFirstCardsOfDeck("treasure", 4);
        expect(looked.length).toBe(2);
        expect(looked[0]).toBe(cards[0]!);
        expect(game.isGameOver).toBe(false);
    });
});

describe("Discarding a card from a slot: the card goes to discard before the slot refills", () => {
    it("discarding a monster from its slot with an empty monster deck and discard reshuffles it back (no game over)", async () => {
        await game.resolveEntireStack();
        emptyDeck("monster");
        const fly = game.encounters.visible.find(c => c.slug === "b2-fly")!;
        let error: unknown;
        try { game.cardHandler.discard(fly); } catch (e) { error = e; }
        expect(game.isGameOver).toBe(false);
        expect(error).toBeUndefined();
        expect(game.encounters.visible).toContain(fly as never);
    });

    it("destroying a shop item with an empty treasure deck and discard reshuffles it back (no game over)", async () => {
        await game.resolveEntireStack();
        const item = game.shop.itemsInShop[0]! as TreasureCard;
        emptyDeck("treasure");
        let error: unknown;
        try { game.cardHandler.destroyCardsOrSouls([item]); } catch (e) { error = e; }
        expect(game.isGameOver).toBe(false);
        expect(error).toBeUndefined();
        expect(game.shop.itemsInShop[0]).toBe(item); // discarded, then drawn back by the refill
    });
});

describe("Obtaining the bottom card of a deck", () => {
    it("taking the bottom card of the loot deck (search) does not shuffle the discard into the deck", () => {
        const deck = game.decks.loot;
        for (let i = 0; i < 5; i++) deck.addDiscardTop(deck.draw());
        const discardBefore = deck.discard.length;
        const bottom = deck.cards[deck.cards.length - 1]!;
        const got = game.obtainCard(bottom.slug, bottom.globalId, "loot");
        expect(got).toBe(bottom);
        expect(deck.discard.length).toBe(discardBefore);
    });
});

describe("Discarding twice", () => {
    it("discarding a loot card already in the loot discard does not duplicate it", () => {
        const deck = game.decks.loot;
        const card = deck.draw();
        game.cardHandler.discard(card);
        game.cardHandler.discard(card);
        expect(deck.discard.filter(c => c === card).length).toBe(1);
    });
    it("discarding a treasure already in the treasure discard does not duplicate it (control)", () => {
        const deck = game.decks.treasure;
        const card = deck.draw();
        game.cardHandler.discard(card);
        game.cardHandler.discard(card);
        expect(deck.discard.filter(c => c === card).length).toBe(1);
    });
});

describe("Shuffling a card into a deck", () => {
    it("addRandomPosition can put the card at the bottom of the deck", () => {
        const deck = game.decks.loot;
        const card = deck.draw();
        game.random = () => 0.999999; // highest random value: the last possible position
        deck.addRandomPosition(card);
        const cards = deck.cards; // top first
        expect(cards[cards.length - 1]).toBe(card);
    });
});

describe("Replacing a character (The Clicker)", () => {
    it("the replaced starting item goes outside the game instead of vanishing", async () => {
        const oldItem = p1.startingItem!;
        expect(oldItem.slug).toBe("b2-the_d6");
        const cain = game.cardHandler.getCharactersFromSlugs(["b2-cain"])[0]!;
        await game.cardHandler.replaceCharacter(p1, cain, false);
        expect(p1.inPlay).not.toContain(oldItem);
        expect(p1.startingItem?.slug).toBe("b2-sleight_of_hand");
        expect(game.outsideGameCards).toContain(oldItem);
    });
});

describe("An item becoming a soul twice (The Bone)", () => {
    it("two activations of 'remove 5 counters: this becomes a soul' make one soul", async () => {
        const s = await setupTestGame({ characters: ["b2-the_forgotten", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"], playerCount: 2 });
        const player = s.player1;
        const bone = player.inPlay.find(c => c.slug === "b2-the_bone")!;
        s.game.cardHandler.addToCounter(player, bone, "normal", 10);
        const souls = player.totalSouls;
        await s.game.activateItem(player, bone, [], 2);
        await s.game.activateItem(player, bone, [], 2); // both paid before either resolves
        await s.game.resolveEntireStack();
        expect(player.souls.filter(c => c === bone).length).toBe(1);
        expect(player.totalSouls).toBe(souls + 1);
    });
});

describe("A flipped card with a \"choose one-\" ability (Polar Star / Booster V2.0)", () => {
    it("each option of the flipped side keeps its own effect box, so the player view still builds", async () => {
        const s = await setupTestGame({ characters: ["rwz-quote", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"], playerCount: 2 });
        const player = s.player1;
        const star = player.inPlay.find(c => c.slug === "rwz-polar_star")!;
        s.game.cardHandler.flip(player, star);
        expect(star.flipped).toBe(true);
        const boxes = star.activeEffectList.map(e => star.visualEffectBoxFromDescription(star.getEffectIdAndChooseOneChoiceFromSeparatorId(e.visualEffectBox.startIndex).choice?.[0]?.description ?? ""));
        expect(boxes.map(b => b.startIndex)).toEqual([0, 1]);
        expect(() => JSON.stringify(s.game.detailedStateJSON(player))).not.toThrow();
    });

    // The abilities must match the side shown: each active ability's text is one of the card's current effect texts.
    const consistent = (card: { activeEffectList: readonly { description: string }[]; effectOutcomes: string[] }) =>
        card.activeEffectList.every(e => card.effectOutcomes.includes(e.description));

    it("flipping while a copy is active (a changed number till end of turn), then ending the copy, keeps the abilities on the right side", async () => {
        const s = await setupTestGame({ characters: ["rwz-quote", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"], playerCount: 2 });
        const player = s.player1;
        const star = player.inPlay.find(c => c.slug === "rwz-polar_star")!;
        const { restore } = star.becomesCopyOf(star, (card) => s.game.cardHandler.attachEffectsToCard(card, true));
        s.game.cardHandler.flip(player, star);
        expect(consistent(star)).toBe(true);
        restore(); // the copy ends while the card is flipped
        expect(star.flipped).toBe(true);
        expect(consistent(star)).toBe(true);
        s.game.cardHandler.flip(player, star);
        expect(star.flipped).toBe(false);
        expect(consistent(star)).toBe(true);
        s.game.cardHandler.flip(player, star);
        expect(consistent(star)).toBe(true);
        expect(() => JSON.stringify(s.game.detailedStateJSON(player))).not.toThrow();
    });

    it("a copy made while the card is flipped keeps the flipped side", async () => {
        const s = await setupTestGame({ characters: ["rwz-quote", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"], playerCount: 2 });
        const player = s.player1;
        const star = player.inPlay.find(c => c.slug === "rwz-polar_star")!;
        s.game.cardHandler.flip(player, star);
        const { restore } = star.becomesCopyOf(star, (card) => s.game.cardHandler.attachEffectsToCard(card, true));
        expect(star.flipped).toBe(true);
        expect(consistent(star)).toBe(true);
        expect(star.effectOutcomes[0]).toContain("Add 1 to a roll");
        s.game.cardHandler.flip(player, star);
        expect(consistent(star)).toBe(true);
        expect(star.effectOutcomes[0]).toContain("Gain +1 [ATK]");
        restore();
        expect(consistent(star)).toBe(true);
        s.game.cardHandler.flip(player, star);
        expect(consistent(star)).toBe(true);
        expect(star.effectOutcomes[0]).toContain("Add 1 to a roll");
    });

    it("a card that lost all its abilities has none after flipping, and regains those of the side it shows", async () => {
        const s = await setupTestGame({ characters: ["rwz-quote", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"], playerCount: 2 });
        const player = s.player1;
        const star = player.inPlay.find(c => c.slug === "rwz-polar_star")!;
        const regain = star.loseAllAbilities();
        expect(star.activeEffectList.length).toBe(0);
        s.game.cardHandler.flip(player, star);
        expect(star.flipped).toBe(true);
        expect(star.activeEffectList.length).toBe(0);
        regain();
        star.cleanup(); // leaving play also gives the abilities back
        expect(star.activeEffectList.length).toBeGreaterThan(0);
        expect(consistent(star)).toBe(true);
        expect(star.effectOutcomes[0]).toContain("Add 1 to a roll");
    });

    it("a copy of another card keeps the copied abilities when flipped, and gets the side it shows back when the copy ends", async () => {
        const s = await setupTestGame({ characters: ["rwz-quote", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"], playerCount: 2 });
        const player = s.player1;
        const star = player.inPlay.find(c => c.slug === "rwz-polar_star")!;
        const d6 = s.player2!.inPlay.find(c => c.slug === "b2-the_d6")!;
        s.game.cardHandler.flip(player, star);
        const { restore } = star.becomesCopyOf(d6, (card) => s.game.cardHandler.attachEffectsToCard(card, true));
        expect(star.slug).toBe("b2-the_d6");
        expect(consistent(star)).toBe(true);
        s.game.cardHandler.flip(player, star); // flipped back to Polar Star's front, still a copy of the D6
        expect(star.flipped).toBe(false);
        expect(star.slug).toBe("b2-the_d6");
        expect(consistent(star)).toBe(true);
        expect(star.activeEffectList.map(e => e.description)).toEqual(d6.activeEffectList.map(e => e.description));
        expect(() => JSON.stringify(s.game.detailedStateJSON(player))).not.toThrow();
        restore();
        expect(star.slug).toBe("rwz-polar_star");
        expect(consistent(star)).toBe(true);
        expect(star.effectOutcomes[0]).toContain("Gain +1 [ATK]");
        s.game.cardHandler.flip(player, star);
        expect(consistent(star)).toBe(true);
        expect(star.effectOutcomes[0]).toContain("Add 1 to a roll");
        expect(() => JSON.stringify(s.game.detailedStateJSON(player))).not.toThrow();
    });

    it("Anima Sola flipped to The Revenant while a copy of itself keeps the Revenant's stats and rewards when the copy ends", async () => {
        const s = await setupTestGame({ characters: ["rwz-quote", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"], playerCount: 2 });
        const player = s.player1;
        const sola = s.game.obtainCard("r-anima_sola") as TreasureCard;
        s.game.cardHandler.addInPlay(player, sola);
        const { restore } = sola.becomesCopyOf(sola, (card) => s.game.cardHandler.attachEffectsToCard(card, true));
        s.game.cardHandler.flip(player, sola); // The Revenant: 2 HP, rewards loot 2, "This item can be attacked."
        expect(sola.flipped).toBe(true);
        expect(() => restore()).not.toThrow();
        expect(sola.json.stats?.healthPoints).toBe(2);
        expect(sola.json.rewards?.loot).toBe(2);
        expect(consistent(sola)).toBe(true);
        expect(() => JSON.stringify(s.game.detailedStateJSON(player))).not.toThrow();
        s.game.cardHandler.flip(player, sola); // back to Anima Sola, which has no stats
        expect(sola.flipped).toBe(false);
        expect(sola.json.stats).toBeUndefined();
        expect(consistent(sola)).toBe(true);
    });
});

describe("Copies: ending a copy undoes each of its bonuses once (found with the invariant fuzz)", () => {
    it("a copy of Cube of Meat whose bonus is active loses only that bonus when the copy ends", () => {
        const copier = game.obtainCard("box-lil_delirium") as TreasureCard;
        const cube = game.obtainCard("box-cube_of_meat") as TreasureCard;
        const cube3 = game.obtainCard("box-cube_of_meat_3") as TreasureCard;
        game.cardHandler.addInPlay(p1, copier);
        game.cardHandler.addInPlay(p1, cube3);
        const before = game.entityHandler.getAttack(p1);
        const { restore } = copier.becomesCopyOf(cube, (card) => game.cardHandler.attachEffectsToCard(card, true), undefined, true);
        copier.resubscribe(() => p1); // as Lil Delirium does
        expect(game.entityHandler.getAttack(p1)).toBe(before + 1);
        restore();
        expect(game.entityHandler.getAttack(p1)).toBe(before);
    });

    it("a copy of Cube of Meat whose bonus started during the copy loses only that bonus when the copy ends", () => {
        const copier = game.obtainCard("box-lil_delirium") as TreasureCard;
        const cube = game.obtainCard("box-cube_of_meat") as TreasureCard;
        const cube3 = game.obtainCard("box-cube_of_meat_3") as TreasureCard;
        game.cardHandler.addInPlay(p1, copier);
        const before = game.entityHandler.getAttack(p1);
        const { restore } = copier.becomesCopyOf(cube, (card) => game.cardHandler.attachEffectsToCard(card, true), undefined, true);
        copier.resubscribe(() => p1); // as Lil Delirium does
        // The bonus starts after the copy: its remover is registered after the copied ability's own cleaner,
        // which used to run it again after the copy ending had run it.
        game.cardHandler.addInPlay(p1, cube3);
        restore();
        game.cardHandler.removeInPlay(p1, cube3);
        expect(game.entityHandler.getAttack(p1)).toBe(before);
    });
});
