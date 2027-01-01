import { ItemCard, TreasureCard } from "@/models/cards";
import { setupTestGame } from "@/tests/testHelpers";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "../../models/entities/player";
import { Game } from "../../models/game";
import { DiceRoll } from "../../models/stackElement";

describe("Treasure - \"at the end of your turn\" effects", () => {
    let game: Game;
    let player1: Player;
    let player2: Player;

    beforeEach(async () => {
        const setup = await setupTestGame({
            characters: ["b2-samson", "b2-isaac"],
            monsters: ["b2-fly", "b2-fatty"], // fly = 1 coin and fatty = 1 loot.
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
            treasureDeck: ["b2-blank_card"],
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
    });
    // b2 - fanny_pack    "Each time you take damage, loot 1."
    // b2 - greeds_gullet    "Each time you die, before paying penalties, gain 8¢."
    // b2 - curse_of_the_tower    "Each time you take damage, roll-\n1-3: Each other player takes 1 damage.\n4-6: Deal 1 damage to a monster."
    // b2 - suicide_king    "Each time you die, before paying penalties, loot 3."
    // b2 - the_midas_touch    "Each time a monster dies, gain 3¢."

    // b2 - bobs_brain    "Each time you declare an attack, roll-\n1-2: Deal 1 damage to a monster.\n3-4: Deal 1 damage to a player.\n5-6: Take 1 damage."
    // b2 - dads_lost_coin    "Each time a player would roll a ❶, you may force that player to reroll it."
    // b2 - guppys_collar    "Each time you would die, roll-\n1-3: Prevent death. If it's your turn, cancel everything that hasn't resolved and end your turn."
    // b2 - shiny_rock    "Each time you activate an item, gain 1¢."

    it("bobs_brain - roll 1-2: deal 1 damage to a monster", async () => {
        const bobsBrain = game.shop.obtainCard("b2-bobs_brain") as TreasureCard;
        game.cardHandler.addInPlay(player1, bobsBrain);
        game.entityHandler.addAttackThisTurn(player1, 1); // Give player1 an attack to use

        const monster = game.monsters[0]!;
        const initialMonsterHP = monster.currentHealthPoints;

        // Declare an attack to trigger the effect
        game.actions.declareAttack(player1);
        await game.actions.resolveStack(); // Resolve any stack effects

        expect(game.stack.elements.length).toBeGreaterThan(0);
        // Get the dice roll and set it to 1
        const dice = game.stack.elements[0] as DiceRoll;
        if (dice) {
            dice.value = 1;
            dice.targets = [monster];
        }


        await game.actions.resolveStack();
        await game.actions.resolveStack();

        // Monster should take 1 damage
        expect(monster.currentHealthPoints).toBe(initialMonsterHP - 1);
    });

    it("bobs_brain - roll 3-4: deal 1 damage to a player", async () => {
        const bobsBrain = game.shop.obtainCard("b2-bobs_brain") as TreasureCard;
        game.cardHandler.addInPlay(player1, bobsBrain);
        game.entityHandler.addAttackThisTurn(player1, 1); // Give player1 an attack to use

        const monster = game.monsters[0]!;
        const initialHP = player2.currentHealthPoints;

        // Declare an attack
        game.actions.declareAttack(player1);
        await game.actions.resolveStack(); // Resolve any stack effects

        expect(game.stack.elements.length).toBeGreaterThan(0);

        // Get the dice roll and set it to 3
        const dice = game.stack.elements[0] as DiceRoll;
        game.select = async (_issuer, _min, _max, opts, _optional) => {
            return { selected: [opts[1]], remaining: [] } as any; // Select player2 as the target
        };
        if (dice) {
            dice.value = 3;
        }

        await game.actions.resolveStack();
        await game.actions.resolveStack();

        // Player2 should take 1 damage
        expect(player2.currentHealthPoints).toBe(initialHP - 1);
    });

    it("bobs_brain - roll 5-6: take 1 damage", async () => {
        const bobsBrain = game.shop.obtainCard("b2-bobs_brain") as TreasureCard;
        game.cardHandler.addInPlay(player1, bobsBrain);
        game.entityHandler.addAttackThisTurn(player1, 1); // Give player1 an attack to use
        const monster = game.monsters[0]!;
        const initialHP = player1.currentHealthPoints;

        // Declare an attack
        game.actions.declareAttack(player1);
        await game.actions.resolveStack(); // Resolve any stack effects

        expect(game.stack.elements.length).toBeGreaterThan(0);

        // Get the dice roll and set it to 5
        const dice = game.stack.elements[0] as DiceRoll;
        if (dice) {
            dice.value = 5;
        }

        await game.actions.resolveStack();
        await game.actions.resolveStack();

        // Player1 should take 1 damage
        expect(player1.currentHealthPoints).toBe(initialHP - 1);
    });

    it("shiny_rock - gain 1¢ when activating an item", async () => {
        const shinyRock = game.shop.obtainCard("b2-shiny_rock") as TreasureCard;
        const battery = game.shop.obtainCard("b2-the_battery") as ItemCard;
        game.cardHandler.addInPlay(player1, shinyRock);
        game.cardHandler.addInPlay(player1, battery);

        const initialCoins = player1.coins;

        // Activate the battery
        game.cardHandler.recharge(battery);
        await game.activateItem(player1, battery);
        await game.actions.resolveStack();

        // Player should gain 1¢
        expect(player1.coins).toBe(initialCoins + 1);
    });

    it("shiny_rock - triggers on multiple activations", async () => {
        const shinyRock = game.shop.obtainCard("b2-shiny_rock") as TreasureCard;
        const battery1 = game.shop.obtainCard("b2-the_battery") as ItemCard;
        const battery2 = game.shop.obtainCard("b2-sack_of_pennies") as ItemCard;
        game.cardHandler.addInPlay(player1, shinyRock);
        game.cardHandler.addInPlay(player1, battery1);
        game.cardHandler.addInPlay(player1, battery2);

        const initialCoins = player1.coins;

        // Activate both items
        game.cardHandler.recharge(battery1);
        await game.activateItem(player1, battery1);
        await game.actions.resolveStack();
        await game.actions.resolveStack(); // Resolve any stack effects
        game.cardHandler.recharge(battery2);
        await game.activateItem(player1, battery2); // gain 1 coin
        await game.actions.resolveStack(); // Resolve any stack effects
        await game.actions.resolveStack();

        // Player should gain 2¢ (1¢ per activation)
        expect(player1.coins).toBe(initialCoins + 3);
    });

    it("dads_lost_coin - force player to reroll a 1", async () => {
        const dadsLostCoin = game.shop.obtainCard("b2-dads_lost_coin") as TreasureCard;
        game.cardHandler.addInPlay(player1, dadsLostCoin);

        // Mock game.select to choose to force reroll
        game.select = async (_issuer, _min, _max, opts, _optional) => {
            return { selected: [opts[0]], remaining: [] } as any;
        };
        const rand = game.random;
        game.random = () => 0.1; // Force dice rolls to be 1
        // Player2 rolls a dice
        const dice = game.rollDice(player2, dadsLostCoin);
        dice._TEST_setRandom( () => 0.6); // Force dice rolls to be 4
        
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(dice.value).not.toBe(1); // The dice should have been rerolled (value changed from 1)
        expect(dice.value).toBeGreaterThanOrEqual(1);
        expect(dice.value).toBeLessThanOrEqual(6);
    });

    it("dads_lost_coin - choose not to force reroll", async () => {
        const dadsLostCoin = game.shop.obtainCard("b2-dads_lost_coin") as TreasureCard;
        game.cardHandler.addInPlay(player1, dadsLostCoin);

        // Mock game.select to choose NOT to force reroll
        game.select = async (_issuer, _min, _max, opts, _optional) => {
            return { selected: [], remaining: [...opts] };
        };
        game.random = () => 0.1; // Force dice rolls to be 1
        // Player2 rolls a dice
        const dice = game.rollDice(player2, dadsLostCoin);
        dice._TEST_setRandom( () => 0.6); // Force dice rolls to be 4

        game.addToStack(dice);
        await game.actions.resolveStack();

        // The dice should still be 1
        expect(dice.value).toBe(1);
    });

    it("guppys_collar - roll 1-3: prevent death", async () => {
        const guppysCollar = game.shop.obtainCard("b2-guppys_collar") as TreasureCard;
        game.cardHandler.addInPlay(player1, guppysCollar);

        // Kill player1
        game.entityHandler.kill(player2, player1, {card: guppysCollar, visualEffectBox: undefined});
        await game.actions.resolveStack(); // Resolve any stack effects

        // Get the dice roll and set it to 2
        expect(game.stack.elements.length).toBeGreaterThan(0);

        const dice = game.stack.elements[1] as DiceRoll;
        if (dice) {
            dice.value = 2;
        }

        await game.actions.resolveStack();
        await game.actions.resolveStack();

        // Player should not be dead
        expect(player1.isDead).toBe(false);
        await game.actions.resolveStack(); // resolve effect
        expect(game.stack.elements.length).toBe(1);
        await game.actions.resolveStack(); // resolve effect
        expect(game.stack.elements.length).toBe(0);
    });

    it("guppys_collar - roll 4-6: death not prevented", async () => {
        const guppysCollar = game.shop.obtainCard("b2-guppys_collar") as TreasureCard;
        game.cardHandler.addInPlay(player1, guppysCollar);

        // Kill player1
        game.entityHandler.kill(player2, player1, {card: guppysCollar, visualEffectBox: undefined});
        await game.actions.resolveStack(); // Resolve any stack effects

        // Get the dice roll and set it to 5
        expect(game.stack.elements.length).toBeGreaterThan(0);

        const dice = game.stack.elements[1] as DiceRoll;
        if (dice) {
            dice.value = 5;
        }

        await game.actions.resolveStack();
        await game.actions.resolveStack();

        // Player should be dead
        expect(player1.isDead).toBe(true);
    });

    it("the_midas_touch - gain 3¢ when a monster dies", async () => {
        const midasTouch = game.shop.obtainCard("b2-the_midas_touch") as TreasureCard;
        game.cardHandler.addInPlay(player1, midasTouch);

        const initialCoins = player1.coins;

        // Get a monster and kill it
        const monster = game.monsters[0]!;
        expect(monster).toBeDefined();

        // Kill the monster
        game.entityHandler.kill(player2, monster, {card: midasTouch, visualEffectBox: undefined});
        await game.actions.resolveStack(); // death on stack
        await game.actions.resolveStack(); // gain coins

        // Player should gain 3¢ + fly = 1 coins
        expect(player1.coins).toBe(initialCoins + 3 + 1);

        // Kill the player
        game.entityHandler.kill(player2, player2, {card: midasTouch, visualEffectBox: undefined});
        await game.actions.resolveStack(); // death on stack

        // Player should gain 3¢
        expect(player1.coins).toBe(initialCoins + 3 + 1);
    });

    it("the_midas_touch - triggers multiple times", async () => {
        const midasTouch = game.shop.obtainCard("b2-the_midas_touch") as TreasureCard;
        game.cardHandler.addInPlay(player1, midasTouch);

        const initialCoins = player1.coins;

        // Kill two monsters
        const monster1 = game.monsters[0]!;
        const monster2 = game.monsters[1]!;

        game.entityHandler.kill(player2, monster1, {card: midasTouch, visualEffectBox: undefined});
        game.entityHandler.kill(player2, monster2, {card: midasTouch, visualEffectBox: undefined});
        await game.actions.resolveStack(); // death on stack
        await game.actions.resolveStack(); // gain coins
        await game.actions.resolveStack(); // death on stack
        await game.actions.resolveStack(); // gain coins

        // Player should gain 6¢ (3¢ per monster) // fly = 1 coin
        expect(player1.coins).toBe(initialCoins + 6 + 1);
    });

    it("fanny_pack - loot 1 when taking damage", async () => {
        const fannyPack = game.shop.obtainCard("b2-fanny_pack") as TreasureCard;
        game.cardHandler.addInPlay(player1, fannyPack);

        const initialHandSize = player1.hand.length;

        // Take damage
        game.entityHandler.dealDamage(player2, player1, {card: fannyPack, visualEffectBox: undefined}, 1);
        await game.actions.resolveStack();
        await game.actions.resolveStack(); // resolve on damage taken

        // Player should loot 1 card
        expect(player1.hand.length).toBe(initialHandSize + 1);
    });

    it("fanny_pack - triggers on multiple damage instances", async () => {
        const fannyPack = game.shop.obtainCard("b2-fanny_pack") as TreasureCard;
        game.cardHandler.addInPlay(player1, fannyPack);
        game.entityHandler.addHealth(player1, 10); // Ensure player has enough health
        const initialHandSize = player1.hand.length;

        // Take damage twice
        game.entityHandler.dealDamage(player2, player1, {card: fannyPack, visualEffectBox: undefined}, 1);
        await game.actions.resolveStack();
        await game.actions.resolveStack(); // resolve on damage taken
        game.entityHandler.dealDamage(player2, player1, {card: fannyPack, visualEffectBox: undefined}, 1);
        await game.actions.resolveStack();
        await game.actions.resolveStack(); // resolve on damage taken

        // Player should loot 2 cards (1 per damage instance)
        expect(player1.hand.length).toBe(initialHandSize + 2);
    });

    it("curse_of_the_tower - roll 1-3: other players take 1 damage", async () => {
        const curseOfTheTower = game.shop.obtainCard("b2-curse_of_the_tower") as TreasureCard;
        game.cardHandler.addInPlay(player1, curseOfTheTower);

        const initialHP = player2.currentHealthPoints;

        // Take damage to trigger the effect
        game.entityHandler.dealDamage(player2, player1, {card: curseOfTheTower, visualEffectBox: undefined}, 1);
        await game.actions.resolveStack();
        await game.actions.resolveStack(); // resolve on damage taken

        // Get the dice roll from the stack and set it to 2
        if (game.stack.elements.length > 0) {
            const dice = game.stack.elements[0] as DiceRoll;
            if (dice) {
                dice.value = 2;
                dice.targets = [player2];
            }

        }

        await game.actions.resolveStack();
        await game.actions.resolveStack();

        // Player2 (other player) should take 1 damage
        expect(player2.currentHealthPoints).toBe(initialHP - 1);
    });

    it("curse_of_the_tower - roll 4-6: deal 1 damage to a monster", async () => {
        const curseOfTheTower = game.shop.obtainCard("b2-curse_of_the_tower") as TreasureCard;
        game.cardHandler.addInPlay(player1, curseOfTheTower);

        const monster = game.monsters[0]!;
        expect(monster).toBeDefined();
        const initialMonsterHP = monster.currentHealthPoints;


        // Take damage to trigger the effect
        game.entityHandler.dealDamage(player2, player1, {card: curseOfTheTower, visualEffectBox: undefined}, 1);
        await game.actions.resolveStack();
        await game.actions.resolveStack(); // resolve on damage taken

        // Get the dice roll and set it to 5
        if (game.stack.elements.length > 0) {
            const dice = game.stack.elements[0] as DiceRoll;
            if (dice) {
                dice.value = 5;
                dice.targets = [monster];
            }
        }

        await game.actions.resolveStack();
        await game.actions.resolveStack();

        // Monster should take 1 damage
        expect(monster.currentHealthPoints).toBe(initialMonsterHP - 1);
    });

    it("greeds_gullet - gain 8¢ when dying", async () => {
        const greedsGullet = game.shop.obtainCard("b2-greeds_gullet") as TreasureCard;
        game.cardHandler.addInPlay(player1, greedsGullet);

        const initialCoins = player1.coins;

        // Kill the player
        game.entityHandler.kill(player2, player1, {card: greedsGullet, visualEffectBox: undefined});
        await game.actions.resolveStack();
        await game.actions.resolveStack(); // Resolve any stack effects

        // Player should gain 8¢ before paying penalties
        expect(player1.coins).toBeGreaterThanOrEqual(initialCoins + 6); // +8 - 2 for death penalties
    });

    it("suicide_king - loot 3 when dying", async () => {
        const suicideKing = game.shop.obtainCard("b2-suicide_king") as TreasureCard;
        game.cardHandler.addInPlay(player1, suicideKing);

        const initialHandSize = player1.hand.length;

        // Kill the player
        game.entityHandler.kill(player2, player1, {card: suicideKing, visualEffectBox: undefined});
        await game.actions.resolveStack();
        await game.actions.resolveStack(); // Resolve any stack effects

        // Player should loot 3 cards before paying penalties
        expect(player1.hand.length).toBeGreaterThanOrEqual(initialHandSize + 2); // +3 - 1
    });
});
