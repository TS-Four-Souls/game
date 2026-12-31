import { describe, expect, it } from "bun:test";
import type { Card, ItemCard, LootCard, MonsterCard } from "@/models/cards";
import { customCardToEngineJson } from "@/models/customSets";
import * as active from "@/models/effects/activeEffect";
import * as monsterEffects from "@/models/effects/monsterEffects";
import type { Game } from "@/models/game";
import { EffectData } from "@/models/types/cardTypes";
import type { CustomCard } from "@/shared/customCards";
import { duplicates } from "./regressions/zones";
import { randomSelect, setupTestGame } from "./testHelpers";

/**
 * Cards found in two places, or lost, in the fuzz night of 2026-12-31 (customSetFuzz.ts, group "cards").
 */

const SEED = "fuzz-night1-cards";
const custom = (id: string, type: string, effectOutcome: string[], extra: Record<string, unknown> = {}) =>
    ({ id, type, effectOutcome, boxes: {}, i18n: { en: { name: id } }, count: 1, minimumPlayers: 1, ...extra }) as unknown as CustomCard;

async function withCustom(card: CustomCard) {
    const setup = await setupTestGame({ randomSeed: SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("night1", card)] });
    await setup.game.resolveEntireStack();
    setup.game.select = randomSelect;
    return setup;
}

async function resolveAll(game: Game) {
    for (let i = 0; i < 60 && !game.stack.isEmpty(); i++) await game.actions.resolveStack();
}

/** Plays the custom loot card from player 1's hand and resolves the stack. */
async function playLoot(game: Game, player: Game["players"][number], slug: string): Promise<LootCard> {
    const card = (game.decks.loot as unknown as { getCard(f: (c: Card) => boolean): Card }).getCard(c => c.slug === slug) as LootCard;
    game.cardHandler.addCardToHand(player, card);
    game.entityHandler.addLootPlay(player, 1);
    await game.actions.playCard(player, player.hand.cards.indexOf(card), []);
    await resolveAll(game);
    return card;
}

describe("A played loot card given to the player on the left (#6, #24, #14, #46)", () => {
    for (const text of ["Give this to the player to your left. If you do, put this on the bottom of the loot deck.", "Give this to the player to your left. Put this on the bottom of the loot deck."])
        it(`"${text}": in that player's hand only, not also in the loot deck`, async () => {
            const { game, player1, player2 } = await withCustom(custom("give", "loot", [text]));
            const card = await playLoot(game, player1, "custom-night1-give");
            expect(player2!.hand.cards).toContain(card);
            expect(game.decks.loot.cards).not.toContain(card);
            expect(duplicates(game)).toEqual([]);
        });

    it("\"Give this to the player to your left. This becomes a soul. Gain it.\": in that player's hand only, not also a soul", async () => {
        const { game, player1, player2 } = await withCustom(custom("give", "loot", ["Give this to the player to your left. This becomes a soul. Gain it."]));
        const card = await playLoot(game, player1, "custom-night1-give");
        expect(player2!.hand.cards).toContain(card);
        expect(player1.souls).not.toContain(card);
        expect(duplicates(game)).toEqual([]);
    });
});

describe("\"Put this on the bottom of the loot deck\" after the card moved (#23, #41)", () => {
    it("\"This becomes a soul. Gain it, then put this on the bottom of the loot deck.\": a soul only", async () => {
        const { game, player1 } = await withCustom(custom("soul", "loot", ["This becomes a soul. Gain it, then put this on the bottom of the loot deck."]));
        const card = await playLoot(game, player1, "custom-night1-soul");
        expect(player1.souls).toContain(card);
        expect(game.decks.loot.cards).not.toContain(card);
        expect(duplicates(game)).toEqual([]);
    });

    it("\"At the end of the turn, put this on the bottom of the loot deck.\": back in a hand meanwhile, it stays there", async () => {
        const { game, player1 } = await withCustom(custom("later", "loot", ["At the end of the turn, put this on the bottom of the loot deck."]));
        const card = await playLoot(game, player1, "custom-night1-later");
        // Discarded once resolved, then taken back into a hand before the end of the turn (looted again, Hallowed Ground…).
        expect(game.decks.loot.getFromDiscard(card)).toBe(true);
        game.cardHandler.addCardToHand(player1, card);
        await game.endTurn();
        await resolveAll(game);
        expect(player1.hand.cards).toContain(card);
        expect(game.decks.loot.cards).not.toContain(card);
        expect(duplicates(game)).toEqual([]);
    });
});

describe("\"…: Put this on top of the monster deck\" on a roll (#3, #10, #34, #42)", () => {
    const texts = [
        "Put this in the monster deck 1 cards from the top. If you do, the active player rolls-\n2 or 3: Put this on top of the monster deck.",
        "This becomes a soul. Gain it. If you do, roll-\n2 or 3: Put this on top of the monster deck.",
    ];
    for (const text of texts)
        it(`an event's "${text.replace("\n", " ")}": the card is on top of the monster deck once, and nowhere else`, async () => {
            const { game, player1 } = await withCustom(custom("ev", "monster", [text], { subtype: "gevent" }));
            const card = game.obtainCard("custom-night1-ev") as MonsterCard;
            game.decks.monster.addTopPosition(card);
            game.random = () => 0.2; // rolls a 2
            game.actions.declareAttack(player1);
            await game.actions.declareAttackOnEntity(player1, "topDeck", 0);
            await resolveAll(game);
            expect(game.decks.monster.cards.filter(c => c === card).length).toBe(1);
            expect(game.decks.monster.cards[0]).toBe(card);
            expect(player1.souls).not.toContain(card);
            expect(duplicates(game)).toEqual([]);
        });

    it("the same ability resolved twice (\"Each time a monster dies, the active player rolls- 3 or 2: Put this on top …\"): on top once", async () => {
        const { game, player1 } = await withCustom(custom("boss", "monster", ["Each time a monster dies, the active player rolls-\n3 or 2: Put this on top of the monster deck."], { subtype: "boss", stats: { healthPoints: 3, attackPoints: 1, evasionPoints: 3 }, rewards: { soul: 1 } }));
        const card = game.obtainCard("custom-night1-boss") as MonsterCard;
        game.random = () => 0.2; // rolls a 2
        const putOnTop = active.putOnTopOfMonsterDeckOnRollEffect(game, [3, 2]);
        putOnTop(new EffectData(card, () => player1, []));
        putOnTop(new EffectData(card, () => player1, []));
        await resolveAll(game);
        expect(game.decks.monster.cards.filter(c => c === card).length).toBe(1);
        expect(duplicates(game)).toEqual([]);
    });
});

describe("A monster's \"put the top card of the loot discard into your hand\" (#22)", () => {
    it("takes nothing (a monster has no hand), instead of losing the card in a crash", async () => {
        const { game, player1 } = await withCustom(custom("found", "loot", ["Loot 1."]));
        const loot = await playLoot(game, player1, "custom-night1-found");
        expect(game.decks.loot.discard[0]).toBe(loot);
        const monster = game.monsters[0]!;
        const take = active.getCardFromLootDiscardEffect("top", game, false);
        expect(await take(new EffectData(monster.card, () => monster, []))).toBe(false);
        expect(game.decks.loot.discard[0]).toBe(loot);
    });
});

describe("An item made a soul while its swap is on the stack (#28)", () => {
    it("isn't swapped from the souls into another player's area", async () => {
        const { game, player1, player2 } = await setupTestGame({ randomSeed: SEED, characters: ["b2-isaac", "b2-lilith"] });
        await game.resolveEntireStack();
        const decoy = game.obtainCard("b2-decoy") as ItemCard;
        decoy.soul = 1; // "If this would be destroyed, it becomes a soul instead."
        game.cardHandler.addSoul(player1, decoy);
        const other = player2!.inPlay.find(c => !c.eternal) ?? (() => { const c = game.obtainCard("b2-the_d4") as ItemCard; game.cardHandler.addInPlay(player2!, c); return c; })();
        expect(game.cardHandler.swapItems(decoy, other)).toBe(false);
        expect(player1.souls).toContain(decoy);
        expect(player2!.inPlay).not.toContain(decoy);
        expect(player2!.inPlay).toContain(other);
        expect(duplicates(game)).toEqual([]);
    });
});

describe("An Eternal monster card turned into an item as it dies (#37)", () => {
    it("goes to discard when the item leaves play before its death ends, instead of being lost", async () => {
        const { game, player1 } = await withCustom(custom("undying", "monster", ["When another monster dies, this dies."], { subtype: "cmonster", eternal: true, stats: { healthPoints: 1, attackPoints: 1, evasionPoints: 3 }, rewards: { coin: 1 } }));
        const card = game.obtainCard("custom-night1-undying") as MonsterCard;
        expect(card.eternal).toBe(true);
        game.encounters.forceSetMonsterAtSlot(0, card);
        // Its death not finished yet: its card is still in its slot, the item stands in for it.
        const item = game.cardHandler.turnMonsterIntoItem(player1, card, ["+1 [atk]."]);
        expect(game.cardHandler.removeInPlay(player1, item)).toBe(true);
        game.cardHandler.discard(item);
        expect(game.decks.monster.discard).toContain(card);
    });
});

describe("Ballos put into discard while its death finishes (#17)", () => {
    it("its \"… put it in a monster slot not being attacked\" leaves it in discard, not in discard and a slot", async () => {
        const { game, player1 } = await setupTestGame({ randomSeed: SEED, characters: ["b2-isaac", "b2-lilith"] });
        await game.resolveEntireStack();
        game.select = randomSelect;
        const ballos = game.obtainCard("rwz-ballos") as MonsterCard;
        game.decks.monster.addDiscardTop(ballos);
        const effect = monsterEffects.putAcounterAndInSlot(game);
        expect(await effect(new EffectData(ballos, () => player1, []))).toBe(false);
        expect(game.encounters.visible).not.toContain(ballos);
        expect(game.decks.monster.discard).toContain(ballos);
        expect(duplicates(game)).toEqual([]);
    });
});

describe("\"Choose another player. You and that player each loot 1.\" given something else than a player (#32)", () => {
    it("loots nothing, instead of drawing a card for no one (lost)", async () => {
        const { game, player1, player2 } = await setupTestGame({ randomSeed: SEED, characters: ["b2-isaac", "b2-lilith"] });
        await game.resolveEntireStack();
        const item = player1.inPlay[0]!;
        const deck = game.decks.loot.cards.length;
        const hands = [player1.hand.cards.length, player2!.hand.cards.length];
        const effect = active.chooseAnotherPlayerAndLootXEffect(game, 1);
        expect(effect(new EffectData(item, () => player1, [item, player2!]))).toBe(false);
        expect(game.decks.loot.cards.length).toBe(deck);
        expect([player1.hand.cards.length, player2!.hand.cards.length]).toEqual(hands);
        // Nor does looting for something that isn't a player draw a card.
        expect(() => game.cardHandler.loot(item as never, 1)).toThrow();
        expect(game.decks.loot.cards.length).toBe(deck);
    });
});
