import { describe, expect, it } from "bun:test";
import type { LootCard } from "@/models/cards";
import { discardLootAndLoseCoinsBasedOnSoulsEffect } from "@/models/effects/activeEffect";
import { Game } from "@/models/game";
import { EffectData } from "@/models/types/cardTypes";
import { setupTestGame } from "../testHelpers";

// A selection made for the player (every option must be taken) gives the options chosen, not the array they were given
// in: that array may be the player's hand, which discarding the chosen cards changes as they are discarded.
describe("a selection of every option", () => {
    it("discards the whole hand when every card must be discarded (\"discard X loot cards … where X is the number of souls you control\")", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-isaac", "b2-lilith"] });
        await game.resolveEntireStack();
        game.select = Game.prototype.select.bind(game); // the game's own selection, not the tests' answers
        for (const card of [...player1.hand.cards]) game.cardHandler.discard(card);
        for (let i = 0; i < 3; i++) game.cardHandler.addCardToHand(player1, game.decks.loot.draw() as LootCard);
        for (const soul of game.decks.monster.cards.filter(c => { const s = c.json.rewards?.soul; return typeof s === "number" && s > 0; }).slice(0, 3))
            game.cardHandler.addSoul(player1, soul);
        expect(player1.hand.length).toBe(3);

        await discardLootAndLoseCoinsBasedOnSoulsEffect(game)(new EffectData(player1.character, () => player1, []));
        expect(player1.hand.length).toBe(0);
    });
});
