import { ItemCard } from "@/models/cards";
import { setupTestGame } from "@/tests/testHelpers";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "../models/entities/player";
import { Game } from "../models/game";

// Rulebook (Abilities, Fizzle): targets are chosen when an ability is put on the stack;
// if a target is no longer valid when the ability resolves, the ability fizzles.
describe("Activated abilities fizzle when their targets become invalid", () => {
    let game: Game;
    let player1: Player;
    let player2: Player;

    beforeEach(async () => {
        const setup = await setupTestGame({
            characters: ["b2-samson", "b2-isaac"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
    });

    it("a ↷ ability targeting a monster that left play fizzles", async () => {
        const knives = game.obtainCard("rwz-johnnys_knives") as ItemCard;
        game.cardHandler.addInPlay(player1, knives);
        game.cardHandler.recharge(knives);
        const target = game.monsters[0]!;

        await game.activateItem(player1, knives, [target], "tap");
        game.discardMonster(player1, 0); // the targeted monster leaves play before the ability resolves
        const newMonster = game.encounters.monsterIn(0)!;
        expect(newMonster).not.toBe(target);
        const hpBefore = game.monsters.map(m => m.currentHealthPoints);

        await game.resolveEntireStack();

        expect(game.monsters.map(m => m.currentHealthPoints)).toEqual(hpBefore);
        expect(knives.charged).toBe(false); // the cost stays paid
    });

    it("a $ ability fizzles but its cost stays paid", async () => {
        const razor = game.shop.obtainCard("b2-golden_razor_blade") as ItemCard;
        game.cardHandler.addInPlay(player1, razor);
        player1.gainCoins(10);
        const coins = player1.coins;
        const target = game.monsters[0]!;

        await game.activateItem(player1, razor, [target], 0);
        game.discardMonster(player1, 0);
        const hpBefore = game.monsters.map(m => m.currentHealthPoints);

        await game.resolveEntireStack();

        expect(game.monsters.map(m => m.currentHealthPoints)).toEqual(hpBefore);
        expect(player1.coins).toBe(coins - 5);
    });

    it("the targets of a cost are not re-checked: the ability resolves after they are destroyed", async () => {
        const contract = game.shop.obtainCard("b2-contract_from_below") as ItemCard;
        const item1 = game.shop.obtainCard("b2-blank_card") as ItemCard;
        const item2 = game.shop.obtainCard("b2-dry_baby") as ItemCard;
        const stolen = game.shop.obtainCard("b2-book_of_sin") as ItemCard;
        game.cardHandler.addInPlay(player1, contract);
        game.cardHandler.addInPlay(player1, item1);
        game.cardHandler.addInPlay(player1, item2);
        game.cardHandler.addInPlay(player2, stolen);

        await game.activateItem(player1, contract, [item1, item2, stolen], 0);
        expect(player1.inPlay.includes(item1)).toBe(false); // destroyed as the cost
        await game.resolveEntireStack();

        expect(player1.inPlay.includes(stolen)).toBe(true);
    });

    it("a $ ability whose item target was destroyed fizzles instead of stealing it from the discard", async () => {
        const contract = game.shop.obtainCard("b2-contract_from_below") as ItemCard;
        const item1 = game.shop.obtainCard("b2-blank_card") as ItemCard;
        const item2 = game.shop.obtainCard("b2-dry_baby") as ItemCard;
        const stolen = game.shop.obtainCard("b2-book_of_sin") as ItemCard;
        game.cardHandler.addInPlay(player1, contract);
        game.cardHandler.addInPlay(player1, item1);
        game.cardHandler.addInPlay(player1, item2);
        game.cardHandler.addInPlay(player2, stolen);

        await game.activateItem(player1, contract, [item1, item2, stolen], 0);
        game.cardHandler.destroyCardsOrSouls([stolen]); // the target leaves play before the ability resolves
        await game.resolveEntireStack();

        expect(player1.inPlay.includes(stolen)).toBe(false);
        expect(player2.inPlay.includes(stolen)).toBe(false);
    });

    it("a ↷ ability whose target no longer matches its condition fizzles (Modeling Clay, target became eternal)", async () => {
        const clay = game.obtainCard("b2-modeling_clay") as ItemCard;
        const target = game.shop.obtainCard("b2-book_of_sin") as ItemCard;
        game.cardHandler.addInPlay(player1, clay);
        game.cardHandler.addInPlay(player2, target);
        game.cardHandler.recharge(clay);

        await game.activateItem(player1, clay, [target], "tap");
        target.setEternal(true); // "Choose a non-eternal item": no longer a valid target
        await game.resolveEntireStack();

        expect(clay.name).toBe("Modeling Clay");
    });

    it("a valid target still resolves normally", async () => {
        const knives = game.obtainCard("rwz-johnnys_knives") as ItemCard;
        game.cardHandler.addInPlay(player1, knives);
        game.cardHandler.recharge(knives);
        const target = game.monsters[0]!;
        const hp = target.currentHealthPoints;

        await game.activateItem(player1, knives, [target], "tap");
        await game.resolveEntireStack();

        expect(target.currentHealthPoints).toBe(hp - 1);
    });
});
