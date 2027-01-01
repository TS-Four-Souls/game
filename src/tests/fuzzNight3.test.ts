import { describe, expect, it } from "bun:test";
import type { ItemCard, LootCard, MonsterCard } from "@/models/cards";
import { effectParser } from "@/models/effects/parsing/effectParser";
import { EffectData } from "@/models/types/cardTypes";
import { setupTestGame } from "./testHelpers";

// Bugs found by the continuous fuzz nights of 2027-01-01 (afternoon and evening), each reduced to the ability at fault.

const SETUP_SEED = "fuzz-night-2027-01-01-evening";

async function twoPlayers() {
    const { game, player1, player2 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"] });
    await game.resolveEntireStack();
    return { game, player1, player2 };
}

describe("fuzz nights 2027-01-01 (evening)", () => {
    // Set 723439: "At the end of the turn, ambush, then roll and gain ¢ equal to the result." on a loot card: once it
    // ambushed, "you" is the monster, which has no dice ("player.rollDice is not a function").
    it("\"roll and gain ¢ equal to the result\" by a monster does nothing", async () => {
        const { game } = await twoPlayers();
        const monster = game.monsters[0]!;
        const data = new EffectData(monster.card, () => monster, []);
        expect(await effectParser("roll and gain ¢ equal to the result", game).effectFunction(data)).toBe(false);
    });

    // Set 781548: "they" after "Choose the player with the most souls … That player destroys a soul they control" is that
    // player (parseSequence hands it on), not only the roller of a dice roll ("Target … is not a dice roll").
    it("\"…, then they must give you a loot card\" after a chosen player is that player", async () => {
        const { game, player1, player2 } = await twoPlayers();
        const soul = game.decks.monster.cards.find(c => c.soul > 0) as MonsterCard;
        game.cardHandler.takeFromZone(soul);
        game.cardHandler.addSoul(player2, soul);
        const loot = game.decks.loot.draw();
        game.cardHandler.addCardToHand(player2, loot);
        const text = "choose the player with the most souls or tied for the most. that player destroys a soul they control, then they must give you a loot card";
        const data = new EffectData(player1.character, () => player1, [player2]);
        expect(await effectParser(text, game).effectFunction(data)).toBe(true);
        expect(player2.souls).not.toContain(soul);
        expect(player1.hand.cards).toContain(loot);
    });

    // Sets 825707 and 666895: each time of "repeat 3 times: …" started with no targets, losing the trigger's ("the first
    // time you would gain ¢ on each of your turns, repeat 3 times: gain 1¢ instead": no gain to replace; "each time a player
    // rolls a 1, repeat 2 times: swap … with a non-eternal item they control": no "they").
    it("each time of \"repeat x times:\" reads what the trigger gave (the ¢ about to be gained)", async () => {
        const { game, player1 } = await twoPlayers();
        const coins = player1.coins;
        const data = new EffectData(player1.character, () => player1, [[5]]); // a gain of 5¢, as the trigger passes it
        expect(await effectParser("repeat 3 times: gain 1 ¢ instead", game).effectFunction(data)).toBe(true);
        expect(player1.coins).toBe(coins + 3);
    });

    // Sets 737254 and 753139: a treasure that became a copy of a loot card turned into an item ("This becomes an item with
    // \"Each time …, put this on the bottom of the loot deck.\"") is no loot card object: "Card is not a loot card".
    it("\"put this on the bottom of the loot deck\" by a treasure that is a copy does nothing", async () => {
        const { game, player1 } = await twoPlayers();
        const loot = game.decks.loot.draw() as LootCard;
        const treasure = game.decks.treasure.draw() as ItemCard;
        game.cardHandler.addInPlay(player1, treasure);
        treasure.becomesCopyOf(loot);
        const data = new EffectData(treasure, () => player1, []);
        expect(await effectParser("put this on the bottom of the loot deck", game).effectFunction(data)).toBe(false);
        expect(player1.inPlay).toContain(treasure);
    });

    // Set 803610: "[Paid Effect] Destroy an item you control:" could be given a dying Punching Bag (its death on the stack),
    // which can't be destroyed: refused once the card had left the hand, after a "while you have 1 or more loot cards in
    // your hand" ability had ended (its HP lost) — a refused play must change nothing.
    it("a cost \"destroy an item you control\" can't be paid with an item that is dying", async () => {
        const { game, player1 } = await twoPlayers();
        const bag = game.obtainCard("r-punching_bag") as ItemCard; // "This item can be attacked."
        game.cardHandler.addInPlay(player1, bag);
        const loot = effectParser("destroy an item you control", game);
        const options = () => loot.targetSelectors[0]!.selector(player1, player1.character);
        expect(options()).toContain(bag);
        game.entityHandler.kill("game", bag.entity!, { card: bag, visualEffectBox: undefined }); // its death on the stack
        expect(options()).not.toContain(bag);
        expect(game.cardHandler.canBeDestroyed(bag)).toBe(false);
        const spoon = game.obtainCard("b2-spoon_bender") as ItemCard; // another item: still one to pay with
        game.cardHandler.addInPlay(player1, spoon);
        expect(options()).toEqual([spoon]);
    });
});
