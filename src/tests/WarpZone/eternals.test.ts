import type { ItemCard, LootCard, MonsterCard, RoomCard } from "@/models/cards";
import { beforeEach, describe, expect, it } from "bun:test";
import { setTimeout } from "timers/promises";
import { Game } from "../../models/game";
import { Player } from "../../models/entities/player";
import { emptyHands, setupTestGame } from "../testHelpers";
import { AttackRollData, DiceRoll } from "@/models/stackElement";
import { executeActivateRequest } from "@/utils/gameRequestHelpers";
import { TargetBuilder } from "@/models/targetBuilder";

async function characterAdd1LootPlay(player1: Player, game: Game) {
    // verify character card works.
    const lootPlay = player1.remainingLootPlay;
    game.cardHandler.recharge(player1.character as ItemCard);
    await game.activateItem(player1, player1.character!, [], "tap");
    await game.actions.resolveStack();
    await game.actions.resolveStack();
    expect(player1.remainingLootPlay).toBe(lootPlay + 1);
}
describe("Four Souls+2 Eternal Items", () => {
    let game: Game;
    let player1: Player;
    let player2: Player;
    let rs: () => Promise<void>;
    
    beforeEach(() => {
    });
    
    // it("rwz-edmund", async () => {
    //     const setup = await setupTestGame({
    //         characters: ["rwz-edmund", "b2-lilith"],
    //         monsters: ["b2-fly", "b2-fatty"],
    //         monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
    //         treasureDeck: ["b2-blank_card"],
    //         playerCount: 2
    //     });
    //     game = setup.game;
    //     player1 = setup.player1;
    //     player2 = setup.player2!;
        // const eternal = player1.inPlay[0]! as ItemCard;
        // game.cardHandler.recharge(eternal, "other");
    // });
    
    it("rwz-crewmate", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-crewmate", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");
        let p1 = 0;
        let p2 = 0;
        game.selectMultiple = async (selections: {
            player: Player;
            min: number;
            max: number;
            options: readonly any[];
            asMany?: boolean;
        }[]): Promise<{ playerId: string; selected: any[]; remaining: any[] }[]> => {
            selections.forEach(sel => {
                if(sel.player === player1)
                    p1 += 1;
                if(sel.player === player2)
                    p2 += 1;
            });
            return selections.map(sel => ({
                playerId: sel.player.id,
                selected: sel.options.slice(0, sel.max),
                remaining: sel.options.slice(sel.max)
            }));
        };
        game.entityHandler.addHealth(game.monsters[0]!, 10);
        await game.activateItem(player1, eternal, [], "tap");
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(game.monsters[0]!.currentHealthPoints).toBe(game.monsters[0]!.healthPoints - 1);
        expect(p1).toBe(2);
        expect(p2).toBe(1);
    });
    
    it("rwz-baba", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-baba", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");
        const loot = game.obtainCard("b2-a_dime") as LootCard;
        game.cardHandler.addCardToHand(player2, loot);
        await game.activateItem(player1, player1.character, [player2], "tap");
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player1.hand.freeCards.length).toBe(1);
        await game.actions.playCard(player1, 0);
        await game.actions.resolveStack();
        expect(player1.hand.freeCards.length).toBe(0);
        expect(player1.coins).toBe(10);
        game.cardHandler.loot(player1, 1);
        // is_you test
        await game.activateItem(player1,
            eternal, ["Look at a player's hand. You may swap a card from your hand with one of theirs.", player2]);
        await game.actions.resolveStack();
        expect(player1.hand.length).toBe(1);
        expect(player1.hand.cards[0]!.slug).toBe("b2-a_dime");

    });
    
    it("rwz-bum_bo_the_weird", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-bum_bo_the_weird", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");
        const loot = game.obtainCard("b2-a_dime") as LootCard;
        game.decks.loot.addTopPosition(loot);
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player1.coins).toBe(10);
        expect(player2.coins).toBe(10);
    });

    it("rwz-salad_fingers", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-salad_fingers", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");
        const loot = game.obtainCard("b2-a_dime") as LootCard;
        game.cardHandler.addCardToHand(player2, loot);
        await game.activateItem(player1, eternal, [player2], "tap");
        await game.actions.resolveStack();
        expect(player1.hand.freeCards.length).toBe(1);
        expect(player2.hand.length).toBe(0);
        const initPlay = player1.remainingLootPlay;
        game.actions.playCard(player1, 0);
        await game.actions.resolveStack();
        expect(player1.hand.freeCards.length).toBe(0);
        expect(player1.remainingLootPlay).toBe(initPlay);
        expect(player1.coins).toBe(10);

        await game.actions.resolveStack();
        expect(player1.hand.length).toBe(1);
        expect(player2.hand.length).toBe(1);
        await game.endTurn();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(eternal.charged).toBe(true);
        await game.activateItem(player1, eternal, [player2], "tap");
        await game.actions.resolveStack();
        expect(player1.hand.freeCards.length).toBe(1);
        await game.endTurn();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player1.hand.freeCards.length).toBe(0);
    });
    
    it("rwz-ash all lvl 1", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-ash", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");
        game.cardHandler.addToCounter(player1, eternal, "normal", -5);

        expect(player1.remainingLootPlay).toBe(10);
        game.cardHandler.loot(player1, 1);
        const card = player1.hand._hand[0] as LootCard;
        await game.endTurn();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player1.hand.length).toBe(1);
        expect(player1.hand.cards.includes(card)).toBe(true);
    });

    it("rwz-ash all lvl 3", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-ash", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");

        expect(player1.remainingLootPlay).toBe(11);
        game.cardHandler.loot(player1, 1);
        game.cardHandler.addToCounter(player1, eternal, "normal", -3);
        const card = player1.hand._hand[0] as LootCard;
        await game.endTurn();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player1.hand.length).toBe(1);
        expect(player1.hand.cards.includes(card)).toBe(true);
    });
    
    it("rwz-ash all effects", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-ash", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");

        expect(player1.remainingLootPlay).toBe(11);
        game.cardHandler.loot(player1, 1);
        const card = player1.hand._hand[0] as LootCard;
        await game.endTurn();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player1.hand.length).toBe(2);
        expect(player1.hand.cards.includes(card)).toBe(false);
        game.gainCoins(player1, 1, "debug");
        game.gainTreasure(player1, 1);
        game.entityHandler.kill(player1, player1, {card: eternal, visualEffectBox: null as any});
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player1.hand.length).toBe(2);
        expect(player1.coins).toBe(1);
        expect(player1.inPlay.length).toBe(2);
        expect(eternal.counters.getCounter("normal").value).toBe(5);
    });

    it("rwz-ash level down instead of death penalty doesn't deactivate", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-ash", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(player1.character as ItemCard, "other");
        game.entityHandler.kill(player1, player1, {card: eternal, visualEffectBox: null as any});
        while (!game.stack.isEmpty()) await game.actions.resolveStack();
        expect(eternal.counters.getCounter("normal").value).toBe(5);
        expect(player1.character.charged).toBe(true);
    });
    
    it("rwz-boyfriend your turn when double dice", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-boyfriend", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");

        game.random = () => 3/6-0.01;
        let dice = game.rollDice(player1, eternal);
        await game.actions.resolveStack();
        expect(eternal.counters.getCounter("normal").value).toBe(0);
        game.random = () => 4/6-0.01;
        dice = game.rollDice(player1, eternal);
        game.cardHandler.recharge(eternal, "other");
        await game.activateItem(player1, eternal, [dice, 1], "tap");
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(dice.value).toBe(3);
        expect(eternal.counters.getCounter("normal").value).toBe(1);
    });
    
    it("rwz-boyfriend not your turn when double dice", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-boyfriend", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");

        game.cardHandler.addToCounter(player1, eternal, "normal", 11);
        await game.actions.resolveStack();
        expect(player1.currentHealthPoints).toBe(7);
        game.entityHandler.kill(player1, player1, {card: eternal, visualEffectBox: null as any});
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(eternal.counters.getCounter("normal").value).toBe(6);
        await game.actions.resolveStack();
        game.random = () => 3/6-0.01;
        let dice = game.rollDice(player1, eternal);
        await game.actions.resolveStack();
        expect(eternal.counters.getCounter("normal").value).toBe(6);
        game.random = () => 4/6-0.01;
        dice = game.rollDice(player1, eternal);
        game.cardHandler.recharge(eternal, "other");
        await game.activateItem(player1, eternal, [dice, 1], "tap");
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(dice.value).toBe(3);
        expect(eternal.counters.getCounter("normal").value).toBe(6);
    });
    
    it("rwz-the_knight 3 counter", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-the_knight", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");
        for(let i = 0; i < 3; i++) {
            const card = game.decks.loot.draw();
            card.soul = 1;
            game.cardHandler.addSoul(player1, card);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
        }
        game.entityHandler.addHealth(game.monsters[0]!, 10);
        
        // "[LV1 Effect] You have +1 [ATK] for your first attack roll each turn.",
        game.random = () => 2/6-0.01;
        await game.actions.resolveStack();
        game.actions.declareAttack(player1);
        await game.actions.declareAttackOnEntity(player1, game.monsters[0]!);
        game.actions.attackRoll(player1);
        const initHP = game.monsters[0]!.currentHealthPoints;
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(game.monsters[0]!.currentHealthPoints).toBe(initHP - 2);

        // "[LV2 Effect] The first time you activate your character each round, recharge it.",
        await game.activateItem(player1, player1.character, [], "tap");
        await game.actions.resolveStack();
        expect(game.stack.isEmpty()).toBe(true);
        expect(player1.character.charged).toBe(true);
        await game.activateItem(player1, player1.character, [], "tap");
        await game.actions.resolveStack();
        expect(game.stack.isEmpty()).toBe(true);
        expect(player1.character.charged).toBe(false);
        // "[LV3 Effect] Prevent the first instance of damage you would take each turn."
        game.random = () => 1/6-0.01;
        game.actions.attackRoll(player1);
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player1.currentHealthPoints).toBe(2);
    });
    
    it("rwz-the_knight LV3 reached after non-combat damage this turn doesn't prevent", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-the_knight", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.entityHandler.addHealth(player1, 5, "other");
        const hp = player1.currentHealthPoints;
        game.entityHandler.dealDamage(player2, player1, {card: eternal, visualEffectBox: null as any}, 1);
        while (!game.stack.isEmpty()) await game.actions.resolveStack();
        expect(player1.currentHealthPoints).toBe(hp - 1);
        for(let i = 0; i < 3; i++) {
            const card = game.decks.loot.draw();
            card.soul = 1;
            game.cardHandler.addSoul(player1, card);
            while (!game.stack.isEmpty()) await game.actions.resolveStack();
        }
        game.entityHandler.dealDamage(player2, player1, {card: eternal, visualEffectBox: null as any}, 1);
        while (!game.stack.isEmpty()) await game.actions.resolveStack();
        expect(player1.currentHealthPoints).toBe(hp - 2);
    });

    it("rwz-the_knight 2 counter", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-the_knight", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");
        for(let i = 0; i < 2; i++) {
            const card = game.decks.loot.draw();
            card.soul = 1;
            game.cardHandler.addSoul(player1, card);
            await game.actions.resolveStack();
        }
        game.entityHandler.addHealth(game.monsters[0]!, 10);
        
        // "[LV1 Effect] You have +1 [ATK] for your first attack roll each turn.",
        game.random = () => 2/6-0.01;
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        game.actions.declareAttack(player1);
        await game.actions.declareAttackOnEntity(player1, game.monsters[0]!);
        game.actions.attackRoll(player1);
        const initHP = game.monsters[0]!.currentHealthPoints;
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(game.monsters[0]!.currentHealthPoints).toBe(initHP - 2);

        // "[LV2 Effect] The first time you activate your character each round, recharge it.",
        await game.activateItem(player1, player1.character, [], "tap");
        await game.actions.resolveStack();
        expect(game.stack.isEmpty()).toBe(true);
        expect(player1.character.charged).toBe(true);
        await game.activateItem(player1, player1.character, [], "tap");
        await game.actions.resolveStack();
        expect(game.stack.isEmpty()).toBe(true);
        expect(player1.character.charged).toBe(false);
        // "[LV3 Effect] Prevent the first instance of damage you would take each turn."
        game.random = () => 1/6-0.01;
        game.actions.attackRoll(player1);
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player1.currentHealthPoints).toBe(1);
    });
    
    it("rwz-the_knight 1 counter", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-the_knight", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");
        const card = game.decks.loot.draw();
        card.soul = 1;
        game.entityHandler.addHealth(game.monsters[0]!, 10);
        game.cardHandler.addSoul(player1, card);
        
        // "[LV1 Effect] You have +1 [ATK] for your first attack roll each turn.",
        game.random = () => 2/6-0.01;
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        game.actions.declareAttack(player1);
        await game.actions.declareAttackOnEntity(player1, game.monsters[0]!);
        game.actions.attackRoll(player1);
        const initHP = game.monsters[0]!.currentHealthPoints;
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(game.monsters[0]!.currentHealthPoints).toBe(initHP - 2);

        // "[LV2 Effect] The first time you activate your character each round, recharge it.",
        await game.activateItem(player1, player1.character, [], "tap");
        await game.actions.resolveStack();
        expect(game.stack.isEmpty()).toBe(true);
        expect(player1.character.charged).toBe(false);
        // "[LV3 Effect] Prevent the first instance of damage you would take each turn."
        game.random = () => 1/6-0.01;
        game.actions.attackRoll(player1);
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player1.currentHealthPoints).toBe(1);
    });
    
    it("rwz-quote add 3 to roll", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-quote", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");
        game.entityHandler.addHealth(game.monsters[0]!, 10);
        await game.activateItem(player1, player1.character, [eternal], "tap");
        await game.actions.resolveStack();
        game.random = () => 1/6-0.01;
        game.actions.declareAttack(player1);
        await game.actions.declareAttackOnEntity(player1, game.monsters[0]!);
        game.actions.attackRoll(player1);
        const dice = game.stack.elements[0]! as DiceRoll;
        game.entityHandler.addDC(game.monsters[0]!, 5);
        game.cardHandler.addToCounter(player1, eternal, "normal", 5);
        await game.activateItem(player1, eternal, ["Remove any number of counters from this. Add 1 to a roll for each counter removed in this way.", 5, dice], "tap");
        await game.actions.resolveStack();
        expect(eternal.counters.getCounter("normal").value).toBe(0);
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(game.monsters[0]!.currentHealthPoints).toBe(game.monsters[0]!.healthPoints - 1);
        expect(player1.currentHealthPoints).toBe(player1.healthPoints);
    });
    
    it("rwz-quote add 3 atk", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-quote", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");
        game.entityHandler.addHealth(game.monsters[0]!, 10);
        game.cardHandler.addToCounter(player1, eternal, "normal", 5);
        await game.activateItem(player1, eternal, ["Remove any number of counters from this. Gain +1 [ATK] for your next attack roll this turn for each counter removed this way.", 3], "tap");
        await game.actions.resolveStack();
        expect(eternal.counters.getCounter("normal").value).toBe(2);
        game.random = () => 6/6-0.01;
        game.actions.declareAttack(player1);
        await game.actions.declareAttackOnEntity(player1, game.monsters[0]!);
        game.actions.attackRoll(player1);
        const initHP = game.monsters[0]!.currentHealthPoints;
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(game.monsters[0]!.currentHealthPoints).toBe(initHP - 4);
        game.actions.attackRoll(player1);
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(game.monsters[0]!.currentHealthPoints).toBe(initHP - 5);
    });
    
    it("rwz-quote add counters", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-quote", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");
        await game.activateItem(player1, eternal, ["Put a counter on this."], "tap");
        await game.actions.resolveStack();
        expect(eternal.counters.getCounter("normal").value).toBe(1);
        await game.activateItem(player1, player1.character, [eternal], "tap");
        await game.actions.resolveStack();
        expect(eternal.charged).toBe(true);
        await game.activateItem(player1, eternal, ["Put a counter on this."], "tap");
        await game.actions.resolveStack();
        expect(eternal.counters.getCounter("normal").value).toBe(2);
    });
    
    it("rwz-guy_spelunky", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-guy_spelunky", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        await characterAdd1LootPlay(player1, game);
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");
        expect(eternal.counters.getCounter("normal").value).toBe(3);

        game.entityHandler.kill(player1, game.monsters[0]!, {card: eternal, visualEffectBox: null as any});
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(eternal.counters.getCounter("normal").value).toBe(5);
        expect(player1.coins).toBe(1);

        // Choose one-\n+1 to your next roll\nGain 3¢\nPut a shop item into discard.
        await game.activateItem(player1, eternal, ["Gain 3¢"], 0);
        await game.actions.resolveStack();
        expect(player1.coins).toBe(4);

        await game.activateItem(player1, eternal, ["+1 to your next roll"], 0);
        await game.actions.resolveStack();
        game.random = () => 1/6-0.01;
        let dice = game.rollDice(player1, eternal);
        await game.actions.resolveStack();
        expect(dice.value).toBe(2);
        dice = game.rollDice(player1, eternal);
        await game.actions.resolveStack();
        expect(dice.value).toBe(1);

        const shopItem = game.shop.cardsOnTop[0]!;
        await game.activateItem(player1, eternal, ["Put a shop item into discard.", shopItem], 0);
        await game.actions.resolveStack();
        expect(game.shop.cardsOnTop[0]!).not.toBe(shopItem);

    });
    
    it("rwz-pink_knight their kill", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-pink_knight", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");
        game.monsters[0]!.card.json.rewards = {coin: 10}
        await game.endTurn();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        game.entityHandler.kill(player2, game.monsters[0]!, {card: eternal, visualEffectBox: null as any});
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player2.coins).toBe(10);
        expect(player1.coins).toBe(5);
    });
    
    it("rwz-pink_knight my kill", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-pink_knight", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");
        game.monsters[0]!.card.json.rewards = {coin: 10}
        game.entityHandler.kill(player1, game.monsters[0]!, {card: eternal, visualEffectBox: null as any});
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player1.coins).toBe(10);
        expect(player2.coins).toBe(10);
    });
    
    for (const killer of ["my", "their"] as const) {
        it(`rwz-pink_knight ${killer} kill of an each-player reward doesn't give it again`, async () => {
            const setup = await setupTestGame({
                characters: ["rwz-pink_knight", "b2-lilith"],
                monsters: ["b2-fly", "b2-fatty"],
                monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
                treasureDeck: ["b2-blank_card"],
                playerCount: 2
            });
            game = setup.game;
            player1 = setup.player1;
            player2 = setup.player2!;
            const eternal = player1.inPlay[0]! as ItemCard;
            game.cardHandler.recharge(eternal, "other");
            game.monsters[0]!.card.json.rewards = {coin: {all: true, count: 2}}
            game.entityHandler.kill(killer === "my" ? player1 : player2, game.monsters[0]!, {card: eternal, visualEffectBox: null as any});
            while (!game.stack.isEmpty()) await game.actions.resolveStack();
            expect(player1.coins).toBe(2);
            expect(player2.coins).toBe(2);
        });
    }

    it("rwz-johnny", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-johnny", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");
        await game.endTurn()
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player1.hand.length).toBe(0);
        expect(player2.hand.length).toBe(2);
        await game.activateItem(player1, eternal, [player2], "tap");
        game.random = () => 1/6-0.01;
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player1.inPlay.length).toBe(0);
        expect(player2.inPlay.length).toBe(2);
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player1.hand.length).toBe(1);
        expect(player2.hand.length).toBe(4);
        game.random = () => 6/6-0.01;
        game.cardHandler.recharge(eternal, "other");
        await game.activateItem(player2, eternal, [player1], "tap");
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player1.inPlay.length).toBe(1);
        expect(player2.inPlay.length).toBe(1);
        expect(player2.hand.length).toBe(2);
        expect(player1.hand.length).toBe(3);
    });
    
    it("rwz-steven eternal", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-steven", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");
        
        game.entityHandler.kill(player2, player2, {card: eternal, visualEffectBox: null as any});
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(eternal.counters.getCounter("normal").value).toBe(1);
        game.entityHandler.kill(player2, game.monsters[0]!, {card: eternal, visualEffectBox: null as any});
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(eternal.counters.getCounter("normal").value).toBe(2);
        game.cardHandler.addToCounter(player1, eternal, "normal", 9);
        expect(game.currentPlayer === player1).toBe(true);
        await game.endTurn();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.activateItem(player1, eternal, [], 0);
        await game.actions.resolveStack();
        expect(game.currentPlayer === player2).toBe(true);
        await game.endTurn();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(game.stack.isEmpty()).toBe(true);
        expect(game.currentPlayer === player2).toBe(true);
        expect(eternal.counters.getCounter("normal").value).toBe(1);
    });
    
    it("rwz-steven", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-steven", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");
        await game.activateItem(player1, player1.character, [], "tap");
        await game.actions.resolveStack();
        expect(player1.remainingLootPlay).toBe(10);

        const card = game.decks.loot.draw();
        card.soul = 3;
        game.cardHandler.addSoul(player1, card);
        game.cardHandler.recharge(player1.character, "other");
        await game.activateItem(player1, player1.character, [], "tap");
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player1.remainingLootPlay).toBe(13);
    });
    
    it("rwz-blind_johnny eternal", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-blind_johnny", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");
        await game.activateItem(player1, eternal, [player2], "tap");
        await game.actions.resolveStack()
        await game.actions.resolveStack()
        expect(player2.currentHealthPoints).toBe(1);
        game.entityHandler.kill(player2, player2, {card: eternal, visualEffectBox: null as any});
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(eternal.charged).toBe(true);
    });
    
    it("rwz-blind_johnny", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-blind_johnny", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");
        game.loot(player2, 1, "other");
        const card = player2.hand.cards[0]!;
        await game.activateItem(player1, player1.character, [player2], "tap");
        await game.actions.resolveStack()
        expect( player1.hand.length).toBe(1);
        expect( player2.hand.length).toBe(0);
        expect(player1.hand.cards[0]! === card).toBe(true);
    });
    
    it("rwz-yung_venuz", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-yung_venuz", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;

        game.cardHandler.recharge(eternal, "other");
        const bs = game.obtainCard("b2-two_cents") as LootCard;
        game.cardHandler.addCardToHand(player1, bs);
        game.actions.playCard(player1, 0, []);
        await game.activateItem(player1, eternal, [game.stack.elements[0]!], "tap");
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player1.coins).toBe(4);
    });
    
    it("rwz-the_silent", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-the_silent", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");
        await game.activateItem(player1, player1.character, [], "tap");
        expect(player1.character.charged).toBe(false);
        await game.actions.resolveStack();
        game.actions.declareAttack(player1);
        await game.actions.resolveStack();
        expect(player1.character.charged).toBe(true);
        expect(player1.hand.length).toBe(1);
    });
    
    it("rwz-psycho_goreman", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-psycho_goreman", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        expect(player1.currentHealthPoints).toBe(2);
        await game.endTurn();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(game.currentPlayer).toBe(player2);
        expect(player1.currentHealthPoints).toBe(3);
        await game.endTurn();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player1.currentHealthPoints).toBe(2);
    });
    
    it("rwz-captain_viridian", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-captain_viridian", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");
        const dice = game.rollDice(player1, eternal);
        const value = dice.value;
        await game.activateItem(player1, eternal, [dice], "tap");
        await game.actions.resolveStack();
        expect(dice.value).toBe(7 - value);
        await game.activateItem(player1, player1.character, [eternal], "tap");
        await game.actions.resolveStack();
        expect(eternal.charged).toBe(true);
    });
    
    it("rwz-blue_archer", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-blue_archer", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");
        const mob = game.monsters[0]!;
        const initDc = mob.evasion;
        await game.activateItem(player1, eternal, [mob], "tap");
        await game.actions.resolveStack();
        expect(mob.evasion).toBe(initDc - 1);
        game.entityHandler.kill(player1, mob, {card: eternal, visualEffectBox: null as any});
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(game.stack.isEmpty()).toBe(true);
        expect(player1.coins).toBe(4);

    });
    
    it("rwz-edmund", async () => {
        const setup = await setupTestGame({
            characters: ["rwz-edmund", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
            playerCount: 2
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        const bs = game.obtainCard("b2-two_cents") as LootCard;
        const eternal = player1.inPlay[0]! as ItemCard;
        game.cardHandler.recharge(eternal, "other");
        game.cardHandler.addCardToHand(player1, bs);
        game.actions.playCard(player1, 0, []);
        await game.activateItem(player1, eternal, [game.stack.peek()!]);
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player1.coins).toBe(1);
    });

    describe("Warp Zone eternals over several turns", () => {
        async function setupCharacters(characters: string[]): Promise<void> {
            const setup = await setupTestGame({
                characters,
                monsters: ["b2-fly", "b2-fatty"],
                monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
                treasureDeck: ["b2-blank_card"],
                playerCount: characters.length
            });
            game = setup.game;
            player1 = setup.player1;
            player2 = setup.player2!;
        }

        async function resolveWholeStack(): Promise<void> {
            for (let i = 0; i < 20 && !game.stack.isEmpty(); i++)
                await game.actions.resolveStack();
            expect(game.stack.isEmpty()).toBe(true);
        }

        /** Ends the current turn and resolves everything until the next player's turn has started. */
        async function nextTurn(): Promise<void> {
            await resolveWholeStack();
            await game.endTurn();
            await resolveWholeStack();
        }

        it("rwz-is_you copies an eternal item again at the start of each of your turns", async () => {
            await setupCharacters(["rwz-baba", "b2-lilith"]);
            const isYou = player1.inPlay[0]! as ItemCard;
            const incubus = player2.inPlay[0]! as ItemCard;
            let choices = 0;
            const select = game.select.bind(game);
            game.select = (async (player: Player, min: number, max: number, options: any[], ...rest: any[]) => {
                if(options.includes(incubus))
                    choices++;
                return (select as any)(player, min, max, options, ...rest);
            }) as any;
            for(let turn = 1; turn <= 3; turn++) {
                if(game.currentPlayer !== player1)
                    await nextTurn();
                await resolveWholeStack();
                expect(game.currentPlayer).toBe(player1);
                expect(choices).toBe(turn - 1); // the first choice was made as the game started
                expect(isYou.name).toBe(incubus.name);
                expect(isYou.hasTapEffect()).toBe(true);
                await nextTurn();
                expect(game.currentPlayer).toBe(player2);
                // Till the start of your next turn.
                expect(isYou.name).toBe(incubus.name);
            }
        });

        // A change of control while it is a copy used to unsubscribe its own "As your turn starts" ability for good
        // (only the copied abilities were subscribed again): it skipped its next choice (found with the round-trip fuzz).
        it("rwz-is_you still copies an eternal item as your turn starts after another player controlled it meanwhile", async () => {
            await setupCharacters(["rwz-baba", "b2-lilith"]);
            const isYou = player1.inPlay[0]! as ItemCard;
            const incubus = player2.inPlay[0]! as ItemCard;
            await resolveWholeStack();
            expect(isYou.name).toBe(incubus.name);
            game.cardHandler.stealItemAnywhere(player2, isYou);
            game.cardHandler.stealItemAnywhere(player1, isYou);
            let choices = 0;
            const select = game.select.bind(game);
            game.select = (async (player: Player, min: number, max: number, options: any[], ...rest: any[]) => {
                if(options.includes(incubus))
                    choices++;
                return (select as any)(player, min, max, options, ...rest);
            }) as any;
            await nextTurn();
            await nextTurn();
            expect(game.currentPlayer).toBe(player1);
            expect(choices).toBe(1);
            expect(isYou.name).toBe(incubus.name);
        });

        // Copying an item that "starts with 3 counters", a change of control subscribed the copied abilities again
        // as if it had just entered play: 3 more counters each time (found with the round-trip fuzz).
        it("rwz-is_you copying Spelunking Pack is not given its starting counters again by a change of control", async () => {
            await setupCharacters(["rwz-baba", "rwz-guy_spelunky"]);
            const isYou = player1.inPlay[0]! as ItemCard;
            const pack = player2.inPlay[0]! as ItemCard;
            expect(pack.slug).toBe("rwz-spelunking_pack");
            await resolveWholeStack();
            expect(isYou.name).toBe(pack.name);
            const counters = isYou.counters.value("normal");
            game.cardHandler.stealItemAnywhere(player2, isYou);
            await resolveWholeStack();
            game.cardHandler.stealItemAnywhere(player1, isYou);
            await resolveWholeStack();
            expect(isYou.name).toBe(pack.name);
            expect(isYou.counters.value("normal")).toBe(counters);
        });

        // Reported: Is You choosing Ball of Tumors each turn piled its levels up (6, then 12, ...): "This starts at
        // level 6" added 6 counters to those left on Is You. It sets the number of counters (counters aren't copied).
        it("rwz-is_you copying Ball of Tumors each turn starts at level 6 each time, its levels don't pile up", async () => {
            await setupCharacters(["rwz-baba", "rwz-ash"]);
            const isYou = player1.inPlay[0]! as ItemCard;
            const ball = player2.inPlay.find(c => c.slug === "rwz-ball_of_tumors") as ItemCard;
            expect(ball).toBeDefined();
            await resolveWholeStack();
            expect(isYou.name).toBe(ball.name);
            expect(isYou.counters.value("normal")).toBe(6);
            for (let turn = 1; turn <= 2; turn++) {
                // A counter put on it meanwhile (e.g. Marbles) doesn't carry over to the next copy either.
                game.cardHandler.addToCounter(player1, isYou, "normal", 1);
                await nextTurn();
                if (game.currentPlayer !== player1) await nextTurn();
                await resolveWholeStack();
                expect(game.currentPlayer).toBe(player1);
                expect(isYou.name).toBe(ball.name);
                expect(isYou.counters.value("normal")).toBe(6);
            }
            // The original keeps its own levels.
            expect(ball.counters.value("normal")).toBe(6);
        });

        // Found with the round-trip fuzz (Is You having gained Spelunking Pack's abilities, then Girlfriend's): a card
        // gaining abilities while it keeps its own was marked as not having been given its starting counters, and its own
        // "This starts with 3 counters", subscribed again by a change of control, gave them again.
        it("a card keeping its own 'starts with' ability as it gains others' is not given those counters again by a change of control", async () => {
            await setupCharacters(["rwz-guy_spelunky", "b2-lilith"]);
            const pack = player1.inPlay[0]! as ItemCard;
            expect(pack.slug).toBe("rwz-spelunking_pack");
            await resolveWholeStack();
            const counters = pack.counters.value("normal");
            expect(counters).toBe(3);
            const girlfriend = game.obtainCard("rwz-girlfriend") as ItemCard;
            pack.becomesCopyOf(girlfriend, (card) => game.cardHandler.attachEffectsToCard(card, true), undefined, false, true);
            pack.resubscribe(() => player1);
            await resolveWholeStack();
            expect(pack.counters.value("normal")).toBe(counters);
            game.cardHandler.stealItemAnywhere(player2, pack);
            await resolveWholeStack();
            game.cardHandler.stealItemAnywhere(player1, pack);
            await resolveWholeStack();
            expect(pack.counters.value("normal")).toBe(counters);
        });

        // Turned into a D6 by the Isaac of Isaac room while it was a copy, it kept "As your turn starts" under the D6,
        // and lost it for good once the room left: it never chose again (found with the round-trip fuzz).
        it("rwz-is_you is only a D6 under the Isaac of Isaac room, and copies again once the room left", async () => {
            const setup = await setupTestGame({
                characters: ["rwz-baba", "b2-lilith"],
                monsters: ["b2-fly", "b2-fatty"],
                monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
                treasureDeck: ["b2-blank_card"],
                playerCount: 2,
                rooms: true,
            });
            game = setup.game;
            player1 = setup.player1;
            player2 = setup.player2!;
            const isYou = player1.inPlay[0]! as ItemCard;
            const incubus = player2.inPlay[0]! as ItemCard;
            await resolveWholeStack();
            expect(isYou.name).toBe(incubus.name);
            const room = game.obtainCard("rwz-the_isaac_of_isaac_re_isaac") as RoomCard;
            game.decks.room.addTopPosition(room);
            game.rooms?.discardTop(0);
            await resolveWholeStack();
            expect(isYou.slug).toBe("b2-the_d6");
            const turnStart = (): number => ((game.emitter as any).listeners.get("as:turn:start") ?? []).filter((l: { callback: unknown }) => String(l.callback).includes("addReplacement")).length;
            expect(turnStart()).toBe(0); // only the D6's reroll
            game.rooms?.discardTop(0);
            await resolveWholeStack();
            expect(isYou.slug).not.toBe("b2-the_d6");
            expect(turnStart()).toBe(1);
            let choices = 0;
            const select = game.select.bind(game);
            game.select = (async (player: Player, min: number, max: number, options: any[], ...rest: any[]) => {
                if(options.includes(incubus))
                    choices++;
                return (select as any)(player, min, max, options, ...rest);
            }) as any;
            if(game.currentPlayer === player1)
                await nextTurn();
            await nextTurn();
            await resolveWholeStack();
            expect(game.currentPlayer).toBe(player1);
            expect(choices).toBe(1);
            expect(isYou.name).toBe(incubus.name);
        });

        // Its gained abilities ending as your turn starts ended the D6 made on top of them: it was Is You again while the
        // room was still in play.
        it("rwz-is_you stays a D6 under the Isaac of Isaac room as your turn starts, and copies again once the room left", async () => {
            const setup = await setupTestGame({
                characters: ["rwz-baba", "b2-lilith"],
                monsters: ["b2-fly", "b2-fatty"],
                monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
                treasureDeck: ["b2-blank_card"],
                playerCount: 2,
                rooms: true,
            });
            game = setup.game;
            player1 = setup.player1;
            player2 = setup.player2!;
            const isYou = player1.inPlay[0]! as ItemCard;
            const incubus = player2.inPlay[0]! as ItemCard;
            await resolveWholeStack();
            const room = game.obtainCard("rwz-the_isaac_of_isaac_re_isaac") as RoomCard;
            game.decks.room.addTopPosition(room);
            game.rooms?.discardTop(0);
            await resolveWholeStack();
            if (game.currentPlayer === player1)
                await nextTurn();
            await nextTurn();
            await resolveWholeStack();
            expect(game.currentPlayer).toBe(player1);
            expect(isYou.slug).toBe("b2-the_d6");
            expect(incubus.slug).toBe("b2-the_d6");
            game.rooms?.discardTop(0);
            await resolveWholeStack();
            expect(isYou.slug).toBe("rwz-is_you");
            expect(incubus.slug).toBe("b2-incubus");
            await nextTurn();
            await nextTurn();
            await resolveWholeStack();
            expect(game.currentPlayer).toBe(player1);
            expect(isYou.name).toBe(incubus.name);
        });

        // Magic Marker changing a number of the copy unsubscribed what was subscribed after the copy began, its own
        // "As your turn starts" included once a change of control had subscribed it again: it was lost for good (found with the round-trip fuzz).
        it("rwz-is_you still copies as your turn starts after a change of control and a Magic Marker on the copied text", async () => {
            await setupCharacters(["rwz-baba", "b2-samson"]);
            const isYou = player1.inPlay[0]! as ItemCard;
            const sleight = player2.inPlay[0]! as ItemCard;
            await resolveWholeStack();
            expect(isYou.name).toBe(sleight.name);
            game.cardHandler.stealItemAnywhere(player2, isYou);
            game.cardHandler.stealItemAnywhere(player1, isYou);
            await resolveWholeStack();
            const turnStart = (): number => ((game.emitter as any).listeners.get("as:turn:start") ?? []).filter((l: { callback: unknown }) => String(l.callback).includes("addReplacement")).length;
            expect(turnStart()).toBe(1);
            const mm = game.obtainCard("r-magic_marker") as LootCard;
            game.cardHandler.addCardToHand(player1, mm);
            const select = game.select.bind(game);
            let choices = 0;
            game.select = (async (player: Player, min: number, max: number, options: any[], ...rest: any[]) => {
                if (typeof options[0] === "number")
                    return { selected: [options[0]], remaining: options.slice(1) };
                if (options.includes(sleight))
                    choices++;
                return (select as any)(player, min, max, options, ...rest);
            }) as any;
            if (game.currentPlayer !== player1)
                await nextTurn();
            (player1 as any)._remainingLootPlay = 1;
            game.actions.playCard(player1, player1.hand.cards.indexOf(mm), [isYou]);
            await resolveWholeStack();
            expect(isYou.effectOutcomes.join(" ")).not.toContain("+1 [ATK]");
            expect(turnStart()).toBe(1);
            choices = 0;
            await nextTurn();
            await nextTurn();
            await resolveWholeStack();
            expect(game.currentPlayer).toBe(player1);
            expect(choices).toBe(1);
            expect(turnStart()).toBe(1);
        });

        it("rwz-baba reveals the hand to the other players, and the free copy expires at the end of the turn", async () => {
            const setup = await setupTestGame({
                characters: ["rwz-baba", "b2-lilith", "b2-isaac"],
                monsters: ["b2-fly", "b2-fatty"],
                monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
                treasureDeck: ["b2-blank_card"],
                playerCount: 3
            });
            game = setup.game;
            player1 = setup.player1;
            player2 = setup.player2!;
            const player3 = setup.player3!;
            await resolveWholeStack();
            const loot = game.obtainCard("b2-a_dime") as LootCard;
            game.cardHandler.addCardToHand(player2, loot);
            const revealedTo: Player[] = [];
            const selectMultiple = game.selectMultiple.bind(game);
            game.selectMultiple = (async (selections: any[]) => {
                for (const sel of selections)
                    if (sel.max === 0 && sel.options.includes(loot))
                        revealedTo.push(sel.player);
                return selectMultiple(selections);
            }) as any;
            game.cardHandler.recharge(player1.character, "other");
            await game.activateItem(player1, player1.character, [player2], "tap");
            await resolveWholeStack();
            expect(revealedTo).toEqual([player1, player3]);
            expect(player1.hand.freeCards.length).toBe(1);

            // Not played this turn: the copy is gone at the end of the turn.
            await nextTurn();
            expect(player1.hand.freeCards.length).toBe(0);
            expect(player1.hand.length).toBe(0);
        });

        it("rwz-bow_and_arrow gives 3¢ for each monster with a bounty counter that dies", async () => {
            await setupCharacters(["rwz-blue_archer", "b2-lilith"]);
            await resolveWholeStack();
            const eternal = player1.inPlay[0]! as ItemCard;
            const fly = game.monsters[0]!;
            const fatty = game.monsters[1]!;
            const coins = player1.coins;
            game.cardHandler.recharge(eternal, "other");
            await game.activateItem(player1, eternal, [fly], "tap");
            await resolveWholeStack();
            game.entityHandler.kill(player1, fly, {card: eternal, visualEffectBox: null as any});
            await resolveWholeStack();
            expect(player1.coins).toBe(coins + 1 + 3);

            game.cardHandler.recharge(eternal, "other");
            await game.activateItem(player1, eternal, [fatty], "tap");
            await resolveWholeStack();
            game.entityHandler.kill(player1, fatty, {card: eternal, visualEffectBox: null as any});
            await resolveWholeStack();
            expect(player1.coins).toBe(coins + 1 + 3 + 3);
        });

        it("rwz-bow_and_arrow restores the [DC] when the bounty counter is removed", async () => {
            await setupCharacters(["rwz-blue_archer", "b2-lilith"]);
            await resolveWholeStack();
            const eternal = player1.inPlay[0]! as ItemCard;
            const mob = game.monsters[0]!;
            const initDc = mob.evasion;
            game.cardHandler.recharge(eternal, "other");
            await game.activateItem(player1, eternal, [mob], "tap");
            await resolveWholeStack();
            expect(mob.evasion).toBe(initDc - 1);
            // A second counter doesn't lower it again.
            game.cardHandler.addToCounter(player1, mob.card, "bounty", 1);
            expect(mob.evasion).toBe(initDc - 1);
            game.cardHandler.addToCounter(player1, mob.card, "bounty", -1);
            expect(mob.evasion).toBe(initDc - 1);
            game.cardHandler.addToCounter(player1, mob.card, "bounty", -1);
            expect(mob.evasion).toBe(initDc);
        });

        it("rwz-football asks for the player to give it to when activated", async () => {
            await setupCharacters(["rwz-johnny", "b2-lilith", "b2-isaac"]);
            await resolveWholeStack();
            const eternal = player1.inPlay[0]! as ItemCard;
            game.cardHandler.recharge(eternal, "other");
            const step = TargetBuilder.getNextSelector(game, player1, eternal, [], "tap");
            expect(step.complete).toBe(false);
            expect(step.options.length).toBe(2);
            // Targets built as the client would, choosing the first other player.
            const targets = await TargetBuilder.buildTargetsOnResolve(game, player1, eternal, "tap");
            expect(targets).toEqual([player2]);
            game.random = () => 1/6-0.01;
            await game.activateItem(player1, eternal, targets, "tap");
            await resolveWholeStack();
            expect(player1.inPlay.includes(eternal)).toBe(false);
            expect(player2.inPlay.includes(eternal)).toBe(true);
        });

        it("rwz-girlfriend counts the same result twice in a row on each of your turns only", async () => {
            await setupCharacters(["rwz-boyfriend", "b2-lilith"]);
            await resolveWholeStack();
            const eternal = player1.inPlay[0]! as ItemCard;
            const rollTwice = async (player: Player, value: number): Promise<void> => {
                game.random = () => value/6-0.01;
                game.rollDice(player, eternal);
                await resolveWholeStack();
                game.rollDice(player, eternal);
                await resolveWholeStack();
            };
            await rollTwice(player1, 3);
            expect(eternal.counters.getCounter("normal").value).toBe(1);
            await nextTurn();
            expect(game.currentPlayer).toBe(player2);
            // Not your turn.
            await rollTwice(player1, 4);
            expect(eternal.counters.getCounter("normal").value).toBe(1);
            await nextTurn();
            expect(game.currentPlayer).toBe(player1);
            // A streak doesn't carry over from a previous turn.
            game.random = () => 4/6-0.01;
            game.rollDice(player1, eternal);
            await resolveWholeStack();
            expect(eternal.counters.getCounter("normal").value).toBe(1);
            await rollTwice(player1, 5);
            expect(eternal.counters.getCounter("normal").value).toBe(2);
        });

        it("rwz-strange_marble: a player who declines doesn't play the copy", async () => {
            await setupCharacters(["rwz-bum_bo_the_weird", "b2-lilith"]);
            const loot = game.obtainCard("b2-a_dime") as LootCard;
            game.decks.loot.addTopPosition(loot);
            const select = game.select.bind(game);
            game.select = (async (player: Player, min: number, max: number, options: any[], description: any, ...rest: any[]) => {
                if (player === player2 && description?.key === "pending.playFreeCopyOfCard")
                    return { selected: [], remaining: options };
                return (select as any)(player, min, max, options, description, ...rest);
            }) as any;
            await resolveWholeStack();
            expect(player1.coins).toBe(10);
            expect(player2.coins).toBe(0);
        });

        it("rwz-strange_marble: a player who can't play loot cards now (e.g. Shadow of Famine) is skipped", async () => {
            await setupCharacters(["rwz-bum_bo_the_weird", "b2-lilith"]);
            const loot = game.obtainCard("b2-a_dime") as LootCard;
            game.decks.loot.addTopPosition(loot);
            player2.addToCanIUseLootThisTurn(1);
            await resolveWholeStack();
            expect(player1.coins).toBe(10);
            expect(player2.coins).toBe(0);
            expect(player2.hand.freeCards.length).toBe(0);
        });

        it("rwz-strange_marble: a player who can't play the revealed card is skipped", async () => {
            await setupCharacters(["rwz-bum_bo_the_weird", "b2-lilith"]);
            const loot = game.obtainCard("r-emergency_contact") as LootCard;
            game.decks.loot.addTopPosition(loot);
            await resolveWholeStack();
            expect(player1.hand.freeCards.length).toBe(0);
            expect(player2.hand.freeCards.length).toBe(0);
        });

        it("rwz-rusty_spoons uses the game's seeded random", async () => {
            await setupCharacters(["rwz-salad_fingers", "b2-lilith"]);
            await resolveWholeStack();
            const eternal = player1.inPlay[0]! as ItemCard;
            game.cardHandler.recharge(eternal, "other");
            emptyHands(game); // first: the only A Dime! may have been looted
            const first = game.obtainCard("b2-a_penny") as LootCard;
            const second = game.obtainCard("b2-a_dime") as LootCard;
            game.cardHandler.addCardToHand(player2, first);
            game.cardHandler.addCardToHand(player2, second);
            const mathRandom = Math.random;
            Math.random = () => 0;
            try {
                game.random = () => 0.99;
                await game.activateItem(player1, eternal, [player2], "tap");
                await resolveWholeStack();
            } finally {
                Math.random = mathRandom;
            }
            expect(player2.hand.cards).toEqual([first]);
            expect(player1.hand.freeCards.length).toBe(1);
            expect(player1.hand.freeCards[0]!.card.slug).toBe("b2-a_dime");
        });
    });

    describe("rwz-possession", () => {
        let sack: ItemCard;

        async function setupPossession(): Promise<void> {
            const setup = await setupTestGame({
                characters: ["rwz-abe", "b2-lilith"],
                monsters: ["b2-fly", "b2-fatty"],
                monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
                treasureDeck: ["b2-blank_card"],
                playerCount: 2
            });
            game = setup.game;
            player1 = setup.player1;
            player2 = setup.player2!;
            expect(player1.inPlay[0]!.slug).toBe("rwz-possession");
            sack = game.obtainCard("b2-sack_of_pennies") as ItemCard;
            game.cardHandler.addInPlay(player2, sack);
            game.cardHandler.deactivateItem(sack);
            game.cardHandler.deactivateItem(player2.inPlay[0]!);
            // Possession triggered at the start of player1's first turn and waits on the stack.
            expect(game.stack.isEmpty()).toBe(false);
        }

        async function resolveWholeStack(): Promise<void> {
            for (let i = 0; i < 10 && !game.stack.isEmpty(); i++)
                await game.actions.resolveStack();
            expect(game.stack.isEmpty()).toBe(true);
        }

        /** The sack as player1's client sees it in player2's in-play area. */
        function sackSeenByPlayer1() {
            const other = game.detailedStateJSON(player1).players.find((p) => p.name === player2.id)!;
            return other.inPlay.find((c) => c.globalId === sack.globalId)!;
        }

        it("recharges another player's items, which you may activate till end of turn", async () => {
            await setupPossession();
            expect(game.actions.canActivate(sack, player2, player1)).not.toBe(true);
            expect(game.activateItem(player1, sack)).rejects.toThrow();
            expect(sackSeenByPlayer1().effects).toBeUndefined();

            await resolveWholeStack();
            expect(sack.charged).toBe(true);
            expect(player2.inPlay[0]!.charged).toBe(true); // Lilith's eternal
            expect(game.actions.canActivate(sack, player2, player1)).toBe(true);
            expect(sackSeenByPlayer1().capabilities.activate).toBe(true);
            expect(sackSeenByPlayer1().effects!.length).toBeGreaterThan(0);
            // Only items: the character card of the other player stays theirs.
            expect(game.actions.canActivate(player2.character, player2, player1)).not.toBe(true);

            const coins1 = player1.coins;
            const coins2 = player2.coins;
            await game.activateItem(player1, sack, [], "tap");
            await game.actions.resolveStack();
            expect(player1.coins).toBe(coins1 + 1);
            expect(player2.coins).toBe(coins2);
            expect(sack.charged).toBe(false);
        });

        it("activates another player's item through an activation request with ownerId", async () => {
            await setupPossession();
            const index = player2.inPlay.indexOf(sack);
            const request = { type: "inPlay" as const, index, effectIndex: "tap" as const, ownerId: player2.id };
            expect(executeActivateRequest(game, request, player1)).rejects.toThrow();

            await resolveWholeStack();
            const coins1 = player1.coins;
            const response = await executeActivateRequest(game, request, player1);
            expect(response.complete).toBe(true);
            await game.actions.resolveStack();
            expect(player1.coins).toBe(coins1 + 1);
        });

        it("makes that player loot 2 at the end of your turn, then stops", async () => {
            await setupPossession();
            await resolveWholeStack();
            const hand2 = player2.hand.length;
            await game.endTurn();
            // The loot is the first thing resolving at the end of the turn, before the next turn starts.
            await game.actions.resolveStack();
            expect(player2.hand.length).toBe(hand2 + 2);
            for (let i = 0; i < 5 && !game.stack.isEmpty(); i++)
                await game.actions.resolveStack();
            expect(game.currentPlayer).toBe(player2);
            expect(player1.canActivateItemsOf(player2)).toBe(false);
            game.cardHandler.recharge(sack);
            expect(game.actions.canActivate(sack, player2, player1)).not.toBe(true);
        });

        it("does nothing when you choose no player", async () => {
            await setupPossession();
            game.select = async (_player: Player, _min: number, _max: number, options: any[]) => ({ selected: [], remaining: options });
            await resolveWholeStack();
            expect(sack.charged).toBe(false);
            expect(player1.canActivateItemsOf(player2)).toBe(false);
            const hand2 = player2.hand.length;
            await game.endTurn();
            await game.actions.resolveStack();
            expect(player2.hand.length).toBe(hand2);
        });
    });

});

