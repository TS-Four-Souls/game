// This file tests various effects that don't require an entire file.
// It covers:
//  - Bonus Soul effects


import { TreasureCard, type CharacterCard, type ItemCard, type LootCard } from "@/models/cards";
import { GameError } from "@/models/GameError";
import { dischargeEachItemsAndRemoveCoins, emptyHands, setupTestGame, type GameSetupResult } from "@/tests/testHelpers";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "../models/entities/player";
import { Game } from "../models/game";
import { toSerializedTranslation } from "@/utils/translation";


async function setupGameWithCharacters(characterSlugs: string[]): Promise<GameSetupResult>
{
    return await setupTestGame({
        characters: characterSlugs,
        monsters: ["b2-fly", "b2-fatty"],
        monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
        treasureDeck: ["b2-blank_card", "b2-placebo", "b2-tech_x"],
        playerCount: characterSlugs.length,
    });
}
    
describe("Before start effects", () => {
    let game: Game;
    let player1: Player;
    let player2: Player;

    beforeEach(() => {
    });

    it("Cain plays first", async () => {
        const setup = await setupGameWithCharacters(["b2-isaac", "b2-cain"]);
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        expect(game.currentPlayer).toBe(player2);
    });

    it("Eden gets a treasure and set it eternal", async () => {
        const setup = await setupGameWithCharacters(["b2-isaac", "b2-eden"]);
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        // Wait for async event handlers to complete
        await new Promise(resolve => setTimeout(resolve, 10));
      dischargeEachItemsAndRemoveCoins(game);
      emptyHands(game);
            expect(player2.character!.slug).toBe("b2-eden");
        expect(player2.inPlay.length).toBe(1);
        expect(player2.character!.eternal).toBe(false);
        expect(player2.inPlay[0]!.eternal).toBe(true);
        expect(player2.inPlay[0]! instanceof TreasureCard).toBe(true);
    });

    it("Character card activation gives a loot play (random characters)", async () => {
        const setup = await setupGameWithCharacters(["b2-samson", "b2-isaac"]);
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        expect(game.players.length).toBe(2);
        const character1 = player1.character as CharacterCard;
        const character2 = player2.character as CharacterCard;
        game.resolveEntireStack();
        expect(game.stack.size).toBe(0);
        if(!character1 || !character2)
            throw new GameError("Characters not found", 
            toSerializedTranslation("error.behaviorError", {error: "Characters not found"}));
        const initialLootPlays1 = player1.remainingLootPlay;
        const initialLootPlays2 = player2.remainingLootPlay;
        character1.recharge();
        await game.activateItem(player1, character1, );
        await game.resolveEntireStack();
        expect(game.stack.size).toBe(0);
        expect(player1.remainingLootPlay).toBe(initialLootPlays1 + 1);
        expect(game.activateItem(player1, character1, )).rejects.toThrow(); // uncharged tap should do nothing
        await game.resolveEntireStack();
        expect(player1.remainingLootPlay).toBe(initialLootPlays1 + 1);
        character2.recharge();
        await game.activateItem(player2, character2, );
        await game.resolveEntireStack();
        expect(player2.remainingLootPlay).toBe(initialLootPlays2 + 1);

        game.currentPlayer.clearAttackRequirement(); // If krampus is visible, the test can fail because of it requiring an attack declaration before ending the turn
        await game.endTurn();
        await game.actions.resolveStack();
        await game.resolveEntireStack();
        // Ensure the loot play resets at the start of the turn
        expect(game.players.filter(p => p.id !== game.currentPlayer.id)[0]!.remainingLootPlay).toBe(0);
        expect(game.currentPlayer.remainingLootPlay).toBeGreaterThanOrEqual(1);
    });

});

describe("Bonus Soul effects", () => {
    let game: Game;
    let player1: Player;
    let player2: Player;

    beforeEach(async() => {
        const setup = await setupTestGame({
                            characters: ["b2-judas", "b2-isaac"],
                            monsters: ["b2-fly", "b2-fatty"],
                            monsterDeck: ["b2-red_host", "b2-pooter","b2-cod_worm","b2-spider","b2-conjoined_fatty", "b2-dip","b2-leech","b2-gurdy"],
                            treasureDeck: ["b2-boomerang", "b2-guppys_head", "b2-no", "b2-blank_card"],
                            bonusSouls: [],
                            playerCount: 2
                        });
            game = setup.game;
            player1 = setup.player1;
            player2 = setup.player2!;
        });

    it("Greed", async () => {
        const initSoul = player1.totalSouls;
        game.gainCoins(player1, 24, ("debug"));
        expect(player1.coins).toBe(24);
        expect(player1.totalSouls).toBe(initSoul);
        game.gainCoins(player1, 1, ("debug"));
        expect(player1.totalSouls).toBe(initSoul + 1);

        // only one player gets the soul bonus
        const player2souls = player2.totalSouls;
        game.gainCoins(player2, 24, ("debug"));
        expect(player2.coins).toBe(24);
        expect(player2.totalSouls).toBe(player2souls);
        game.gainCoins(player2, 1, ("debug"));
        expect(player2.totalSouls).toBe(player2souls);
    });

    it("Gluttony", async () => {
        const initSoul = player1.totalSouls;
        game.loot(player1, 9);
        expect(player1.totalSouls).toBe(initSoul);
        game.loot(player1, 1);
        expect(player1.totalSouls).toBe(initSoul + 1);

        // only one player gets the soul bonus
        const player2souls = player2.totalSouls;
        game.loot(player2, 9);
        expect(player2.totalSouls).toBe(player2souls);
        game.loot(player2, 1);
        expect(player2.totalSouls).toBe(player2souls);
    });

    it("Guppy combination 1", async () => {
        const initSoul = player1.totalSouls;
        const guppyItem1 = game.shop.obtainCard("b2-guppys_head");
        const guppyItem2 = game.shop.obtainCard("b2-guppys_collar");
        if(!guppyItem1 || !guppyItem2)
            throw new GameError("Guppy items not found in treasure deck", toSerializedTranslation("error.behaviorError", {error: "Guppy items not found in treasure deck"}));
        game.cardHandler.addInPlay(player1, guppyItem1);
        expect(player1.totalSouls).toBe(initSoul);
        game.cardHandler.addInPlay(player1, guppyItem2);
        expect(player1.totalSouls).toBe(initSoul + 1);

        // only one player gets the soul bonus: given both items, the other player doesn't
        const player2souls = player2.totalSouls;
        game.cardHandler.give(player1, player2, guppyItem1);
        expect(player2.totalSouls).toBe(player2souls);
        game.cardHandler.give(player1, player2, guppyItem2);
        expect(player2.totalSouls).toBe(player2souls);

    });

    it("Guppy combination 2", async () => {
        const initSoul = player1.totalSouls;
        const guppyItem1 = game.shop.obtainCard("b2-guppys_paw")
        const guppyItem2 = game.shop.obtainCard("b2-guppys_collar");
        if (!guppyItem1 || !guppyItem2)
            throw new Error("Guppy items not found in treasure deck");
        game.cardHandler.addInPlay(player1, guppyItem1);
        expect(player1.totalSouls).toBe(initSoul);
        game.cardHandler.addInPlay(player1, guppyItem2);
        expect(player1.totalSouls).toBe(initSoul + 1);
    });

    it("Guppy combination 3", async () => {
        const initSoul = player1.totalSouls;
        const guppyItem1 = game.obtainCard("b2-guppys_hairball") as LootCard;
        const guppyItem2 = game.shop.obtainCard("b2-guppys_collar");
        if (!guppyItem1 || !guppyItem2)
            throw new Error("Guppy items not found in treasure deck");
        player1.hand.addToHand(guppyItem1);
        game.cardHandler.addInPlay(player1, guppyItem2);
        expect(player1.totalSouls).toBe(initSoul);
        game.actions.playCard(player1, 0); // Play guppy's hairball
        await game.actions.resolveStack();
        expect(player1.totalSouls).toBe(initSoul + 1);
    });
});
describe("Character souls", () => {
    let game: Game;
    let player1: Player;

    beforeEach(async() => {
        const setup = await setupGameWithCharacters(["b2-isaac", "b2-judas"]);
        game = setup.game;
        player1 = setup.player1;
    });

    it("replacing character with The Lost counts its soul without gaining it", async () => {
        let soulsGained = 0;
        game.emitter.on("on:soul:gained", () => soulsGained++);
        const before = player1.totalSouls;
        const theLost = game.cardHandler.getCharactersFromSlugs(["g2-the_lost"])[0]!;
        await game.cardHandler.replaceCharacter(player1, theLost, false);
        expect(player1.character.slug).toBe("g2-the_lost");
        expect(player1.totalSouls).toBe(before + player1.character.soul);
        expect(player1.targetableSouls).not.toContain(player1.character);
        expect(player1.souls).not.toContain(player1.character); // a character with a soul value is not a soul
        expect(soulsGained).toBe(0);
        expect(game.reachedEnd).toBe(false);
    });

    it("replacing character with The Lost can trigger the win condition", async () => {
        const theLost = game.cardHandler.getCharactersFromSlugs(["g2-the_lost"])[0]!;
        game.gameParameters.nbSoulsToWin.value = player1.totalSouls + theLost.soul;
        await game.cardHandler.replaceCharacter(player1, theLost, false);
        expect(game.reachedEnd).toBe(true);
    });

    it("replacing The Lost removes its soul", async () => {
        const theLost = game.cardHandler.getCharactersFromSlugs(["g2-the_lost"])[0]!;
        await game.cardHandler.replaceCharacter(player1, theLost, false);
        const withLost = player1.totalSouls;
        const isaac = game.cardHandler.getCharactersFromSlugs(["b2-isaac"])[0]!;
        await game.cardHandler.replaceCharacter(player1, isaac, false);
        expect(player1.totalSouls).toBe(withLost - theLost.soul);
    });
});

// Rules (Damage): marked damage stays with the player when their character changes;
// if their max HP goes down, empty HP are lost first.
describe("Replacing a character keeps marked damage", () => {
    let game: Game;
    let player1: Player;

    beforeEach(async () => {
        const setup = await setupGameWithCharacters(["b2-isaac", "b2-judas"]);
        game = setup.game;
        player1 = setup.player1;
    });

    async function replace(slug: string): Promise<void> {
        await game.cardHandler.replaceCharacter(player1, game.cardHandler.getCharactersFromSlugs([slug])[0]!, false);
    }
    function damage(n: number): void {
        player1.receiveDamage(n);
    }

    it("same max HP: 1/2 stays 1/2", async () => {
        expect(player1.healthPoints).toBe(2);
        damage(1);
        await replace("b2-cain");
        expect([player1.currentHealthPoints, player1.healthPoints]).toEqual([1, 2]);
    });

    it("higher max HP: the damage stays marked", async () => {
        await replace("g2-the_lost"); // 1 HP
        game.cardHandler.addInPlay(player1, game.obtainCard("b2-breakfast") as ItemCard); // +1 [HP]
        damage(1);
        expect([player1.currentHealthPoints, player1.healthPoints]).toEqual([1, 2]);
        await replace("b2-cain"); // 2 HP
        expect([player1.currentHealthPoints, player1.healthPoints]).toEqual([2, 3]);
    });

    it("lower max HP: empty HP are lost first", async () => {
        game.cardHandler.addInPlay(player1, game.obtainCard("b2-breakfast") as ItemCard); // +1 [HP]: 3 HP
        damage(2);
        expect([player1.currentHealthPoints, player1.healthPoints]).toEqual([1, 3]);
        await replace("g2-the_lost"); // 1 HP: 2 max
        expect([player1.currentHealthPoints, player1.healthPoints]).toEqual([1, 2]);
    });
});
