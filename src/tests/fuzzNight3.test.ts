import { describe, expect, it } from "bun:test";
import type { ItemCard, LootCard, MonsterCard } from "@/models/cards";
import type { Game } from "@/models/game";
import { effectParser } from "@/models/effects/parsing/effectParser";
import { EffectData } from "@/models/types/cardTypes";
import { customCardToEngineJson } from "@/models/customSets";
import type { CustomCard } from "@/shared/customCards";
import { type GameSetupConfig, setupTestGame } from "./testHelpers";

// Bugs found by the continuous fuzz nights of 2027-01-01 (afternoon and evening), each reduced to the ability at fault.

const SETUP_SEED = "fuzz-night-2027-01-01-evening";

function custom(id: string, type: string, subtype: string | undefined, effectOutcome: string[]): CustomCard {
    return { id, type, ...(subtype ? { subtype } : {}), effectOutcome, boxes: {}, i18n: { en: { name: id } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
}

async function twoPlayers(customCards: GameSetupConfig["customCards"] = []) {
    const { game, player1, player2 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards });
    await game.resolveEntireStack();
    return { game, player1, player2: player2! };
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

    // The same check order in "give this to the player to your left" (not reached by the fuzz): a copy has no card to give.
    it("\"give this to the player to your left\" by a treasure that is a copy does nothing", async () => {
        const { game, player1, player2 } = await twoPlayers();
        const loot = game.decks.loot.draw() as LootCard;
        const treasure = game.decks.treasure.draw() as ItemCard;
        game.cardHandler.addInPlay(player1, treasure);
        treasure.becomesCopyOf(loot);
        const hand = [...player2.hand.cards];
        const data = new EffectData(treasure, () => player1, []);
        expect(await effectParser("give this to the player to your left", game).effectFunction(data)).toBe(false);
        expect(player1.inPlay).toContain(treasure);
        expect(player2.hand.cards).toEqual(hand);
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

    // Set 677094: "Players can't play more than one loot card each turn", subscribed again (a change of control and back),
    // counts the turn's plays from the cards played this turn, which missed a play of the top card of the loot deck: that
    // player could play another loot card.
    it("a play of the top card of the loot deck is a loot card played this turn", async () => {
        const once = custom("once", "eternal", undefined, ["Players can't play more than one loot card each turn."]);
        const { game, player1, player2 } = await twoPlayers([customCardToEngineJson("once1", once)]);
        const item = game.obtainCard("custom-once1-once") as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        const penny = game.obtainCard("b2-a_penny") as LootCard; // "Gain 1¢."
        game.cardHandler.takeFromZone(penny);
        game.decks.loot.addTopPosition(penny);
        player1.addCanPlayTopOfLootDeck(1);
        await game.actions.playCard(player1, "topLootCard", []);
        expect(player1.cardsPlayedThisTurn).toContain(penny);
        expect(player1.canIUseLootThisTurn).toBe(false);
        game.cardHandler.removeInPlay(player1, item, false, true);
        game.cardHandler.addInPlay(player2, item, true);
        game.cardHandler.removeInPlay(player2, item, false, true);
        game.cardHandler.addInPlay(player1, item, true);
        expect(player1.canIUseLootThisTurn).toBe(false);
    });

    // Set 699473: "[LV9 Effect] While you have 4 or more loot cards in your hand, if this would be put into discard, instead
    // give it to another player." The LV ability took what it set up off the card; the "while" ability, not finding its own
    // there, took itself for undone and set up again at the next check: two listeners (one after a change of control).
    describe("an LV ability that is a \"while …\" ability", () => {
        const text = "[LV2 Effect] While you have 1 or more loot cards in your hand, if this would be put into discard, instead give it to another player.";
        const listening = (game: Game) => ((game.emitter as unknown as { listeners: Map<string, unknown[]> }).listeners.get("on:card:discarded:before") ?? []).length;
        const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); }; // a listener taken off a moment later
        async function setUp() {
            const { game, player1, player2 } = await twoPlayers([customCardToEngineJson("lv1", custom("lv", "eternal", undefined, [text]))]);
            const base = listening(game);
            const item = game.obtainCard("custom-lv1-lv") as ItemCard;
            return { game, player1, player2, item, on: () => listening(game) - base };
        }

        it("sets up once", async () => {
            const { game, player1, player2, item, on } = await setUp();
            if (player1.hand.length === 0) game.cardHandler.addCardToHand(player1, game.decks.loot.draw());
            game.cardHandler.addInPlay(player1, item);
            game.cardHandler.addToCounter(player1, item, "normal", 2); // its level: on
            await settle();
            expect(on()).toBe(1);
            // To another player and back (the fuzz's round trip).
            game.cardHandler.removeInPlay(player1, item, false, true);
            game.cardHandler.addInPlay(player2, item, true);
            game.cardHandler.removeInPlay(player2, item, false, true);
            game.cardHandler.addInPlay(player1, item, true);
            game.cardHandler.addToCounter(player1, item, "normal", 0); // an event: the "while" abilities are checked
            await settle();
            expect(on()).toBe(1);
        });

        it("turned on after its level was reached, goes off as the level drops", async () => {
            const { game, player1, item, on } = await setUp();
            for (const c of [...player1.hand.cards]) { game.cardHandler.takeFromZone(c); game.decks.loot.addBottomPosition(c); }
            game.cardHandler.addInPlay(player1, item);
            game.cardHandler.addToCounter(player1, item, "normal", 2); // its level, but no loot card in hand: off
            await settle();
            expect(on()).toBe(0);
            game.cardHandler.addCardToHand(player1, game.decks.loot.draw());
            await settle();
            expect(on()).toBe(1);
            game.cardHandler.addToCounter(player1, item, "normal", -1);
            await settle();
            expect(on()).toBe(0);
        });
    });

    // Set 716945: "While you have no loot cards in your hand, this has the abilities of other items with gold counters on
    // them." An item given a gold counter while it held was copied, and that copy stayed as it stopped holding (only what
    // was set up as it turned on was undone): two copies once it held again, one after a change of control.
    it("the abilities of an item given a gold counter meanwhile go as a \"while …\" stops holding", async () => {
        const text = "While you have no loot cards in your hand, this has the abilities of other items with gold counters on them.";
        const { game, player1, player2 } = await twoPlayers([customCardToEngineJson("gold1", custom("gold", "eternal", undefined, [text]))]);
        const item = game.obtainCard("custom-gold1-gold") as ItemCard;
        const copies = () => ((item.tags.copiedCards as ItemCard[] | undefined) ?? []).map(c => (c.tags.copiedFrom as ItemCard).slug);
        for (const c of [...player1.hand.cards]) game.cardHandler.takeFromZone(c);
        game.cardHandler.addInPlay(player1, item);
        const bender = game.obtainCard("b2-spoon_bender") as ItemCard;
        game.cardHandler.addInPlay(player2, bender);
        expect(copies()).toEqual([]);
        game.cardHandler.addToCounter(player2, bender, "golden", 1);
        expect(copies()).toEqual(["b2-spoon_bender"]);
        const loot = game.decks.loot.draw();
        game.cardHandler.addCardToHand(player1, loot);
        expect(copies()).toEqual([]);
        game.cardHandler.takeFromZone(loot);
        game.cardHandler.addToCounter(player1, item, "normal", 0); // an event: the "while" abilities are checked
        expect(copies()).toEqual(["b2-spoon_bender"]);
    });

    // Set 670688: "At the end of each turn, this gains +1 [atk]." on a monster gave it to the active player (who issues an
    // "each turn" trigger), with the cleaner that takes it back on the monster's card: a monster covered before the trigger
    // resolved (an ambush in its slot) had its cleaners run already, and the player kept +1 [atk], the covered card a cleaner.
    describe("a monster's \"this gains +1 [atk]\"", () => {
        async function setUp() {
            const card = { ...custom("m", "monster", "bmonster", ["At the end of each turn, this gains +1 [atk]."]), stats: { healthPoints: 4, attackPoints: 1, evasionPoints: 3 } } as unknown as CustomCard;
            const { game, player1, player2 } = await twoPlayers([customCardToEngineJson("atk1", card)]);
            const monsterCard = game.obtainCard("custom-atk1-m") as MonsterCard;
            game.encounters.forceSetMonsterAtSlot(0, monsterCard);
            const monster = game.monsters.find(m => m.card === monsterCard)!;
            const attacks = (): [number, number, number] => [monster.attackPoints, player1.attackPoints, player2.attackPoints];
            return { game, player1, player2, monsterCard, attacks };
        }

        it("is that monster's, whoever issued it", async () => {
            const { game, player1, attacks } = await setUp();
            const [monster, p1, p2] = attacks();
            game.emit("on:turn:end", { eventIssuer: player1 });
            await game.resolveEntireStack();
            expect(attacks()).toEqual([monster + 1, p1, p2]);
        });

        it("covered before it resolved, nothing gains it and its card keeps no cleaner", async () => {
            const { game, player1, player2, monsterCard, attacks } = await setUp();
            const [, p1, p2] = attacks();
            game.emit("on:turn:end", { eventIssuer: player1 });
            const cover = game.obtainCard("b2-fly") as MonsterCard;
            game.decks.monster.addTopPosition(cover);
            game.encounters.drawAndGetSlot(0); // an ambush in its slot
            expect(game.monsters.some(m => m.card === monsterCard)).toBe(false);
            await game.resolveEntireStack();
            expect([player1.attackPoints, player2.attackPoints]).toEqual([p1, p2]);
            expect(monsterCard.cleaners.filter(c => c.toString().replace(/\s/g, "") !== "()=>{}")).toEqual([]);
        });
    });
});
