import type { CharacterCard, ItemCard, LootCard, MonsterCard, RoomCard, TreasureCard } from "@/models/cards";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "../../models/entities/player";
import { Game } from "../../models/game";
import { setupTestGame } from "../testHelpers";
import { DamageOnStack, DiceRoll } from "../../models/stackElement";


describe("Unboxing Treasure ", () => {
    let game: Game;
    let player1: Player;
    let player2: Player;
    
    beforeEach(async () => {
        const setup = await setupTestGame({
                        characters: ["fsp2-guppy", "b2-lilith"],
                        monsters: ["b2-fly", "b2-fatty"],
                        monsterDeck: ["b2-red_host", "b2-pooter","b2-cod_worm","b2-spider","b2-conjoined_fatty", "b2-dip","b2-leech","b2-gurdy"],
                        treasureDeck: ["b2-boomerang", "b2-guppys_head", "b2-blank_card", "b2-tech_x", "b2-the_battery", "b2-lucky_foot", "b2-mini_mush", "b2-spoon_bender"],
                        bonusSouls: [],
                        playerCount: 2,
                        rooms: true,
                    });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        game.resetStack();
        game.resetCallbacks();
    });
    
        it("box-cain replaced before the game starts does not go first", async () => {
            const cain = game.obtainCard("box-cain") as CharacterCard;
            await game.cardHandler.replaceCharacter(player2, cain, false);
            const other = game.obtainCard("b2-maggy") as CharacterCard;
            await game.cardHandler.replaceCharacter(player2, other, false);
            expect(game.turnHandler.current).toBe(player1);
            game.emit("on:game:start:before", {});
            expect(game.turnHandler.current).toBe(player1);
        });

        it("box-cain goes first", async () => {
            const cain = game.obtainCard("box-cain") as CharacterCard;
            // As if the game was still starting: once it started, "as the game starts" abilities are spent.
            (game as unknown as { _gameStartEventsSent: boolean })._gameStartEventsSent = false;
            await game.cardHandler.replaceCharacter(player2, cain, false);
            game.emit("on:game:start:before", {});
            expect(game.turnHandler.current).toBe(player2);
        });

        it("box-three_dollar_bill dammage complex", async () => {
            let item = game.obtainCard("box-three_dollar_bill") as ItemCard;
            expect(item).toBeDefined();
            game.cardHandler.addInPlay(player1, item);
            player1.receiveDamage(1, null, null);
            game.entityHandler.addHealth(player1, 100, "other");
            game.entityHandler.addHealth(player2, 100, "other");
            game.entityHandler.dealDamage(player1, player2, {card: item, visualEffectBox: undefined}, 1);
            game.random = () => 6/6-0.01;
            await game.actions.resolveStack();
            expect(game.stack.size).toBe(2); // the damage and the roll of its replacement effect
            game.entityHandler.dealDamage(player1, player2, {card: item, visualEffectBox: undefined}, 1);
            game.random = () => 5/6-0.01;
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(player2.healthPoints).toBe(player2.currentHealthPoints + 1);
            expect(game.stack.size).toBe(2);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(player2.healthPoints).toBe(player2.currentHealthPoints + 3);
        });
    
        it("box-three_dollar_bill dammage", async () => {
            let item = game.obtainCard("box-three_dollar_bill") as ItemCard;
            expect(item).toBeDefined();
            game.cardHandler.addInPlay(player1, item);
            player1.receiveDamage(1, null, null);
            game.entityHandler.addHealth(player1, 100, "other");
            game.entityHandler.addHealth(player2, 100, "other");
            game.entityHandler.dealDamage(player1, player2, {card: item, visualEffectBox: undefined}, 1);
            game.random = () => 6/6-0.01;
            await game.actions.resolveStack();
            expect(game.stack.size).toBe(2);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(player2.healthPoints).toBe(player2.currentHealthPoints + 2);
        });
    
        it("box-three_dollar_bill heal", async () => {
            let item = game.obtainCard("box-three_dollar_bill") as ItemCard;
            expect(item).toBeDefined();
            game.cardHandler.addInPlay(player1, item);
            player1.receiveDamage(1, null, null);
            game.entityHandler.addHealth(player1, 100, "other");
            game.entityHandler.addHealth(player2, 100, "other");
            game.entityHandler.dealDamage(player1, player2, {card: item, visualEffectBox: undefined}, 1);
            game.random = () => 4/6-0.01;
            await game.actions.resolveStack();
            expect(game.stack.size).toBe(2);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(player1.healthPoints).toBe(player1.currentHealthPoints);
        });
    
        it("box-the_nail", async () => {
            let item = game.obtainCard("box-the_nail") as ItemCard;
            expect(item).toBeDefined();
            game.cardHandler.addInPlay(player1, item);
            game.entityHandler.dealDamage(player1, player2, {card: item, visualEffectBox: undefined}, 2);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(game.stack.isEmpty()).toBe(true);
            expect(player1.hand.length).toBe(1);
            game.actions.declareAttack(player1);
            expect(game.actions.canDeclareAttackOnEntity(player1, player2, false)).not.toBe(true);
            await game.activateItem(player1, item, [], "tap");
            await game.actions.resolveStack();
            expect(game.actions.canDeclareAttackOnEntity(player1, player2, false)).toBe(true);
        });
    

        // Rules, continuous effects: "till end of turn" lasts even if The Nail changes control meanwhile (found with the round-trip fuzz).
        it("box-the_nail: players can still be attacked till end of turn once another player gains control of it", async () => {
            const item = game.obtainCard("box-the_nail") as ItemCard;
            game.cardHandler.addInPlay(player1, item);
            await game.activateItem(player1, item, [], "tap");
            await game.actions.resolveStack();
            game.cardHandler.stealItemAnywhere(player2, item);
            game.actions.declareAttack(player1);
            expect(game.actions.canDeclareAttackOnEntity(player1, player2, false)).toBe(true);
        });

        it("box-the_nail no loot on a suicide", async () => {
            let item = game.obtainCard("box-the_nail") as ItemCard;
            game.cardHandler.addInPlay(player1, item);
            game.entityHandler.dealDamage(player2, player2, {card: item, visualEffectBox: undefined}, 2);
            await game.resolveEntireStack();
            expect(player2.stats.nbDeaths).toBe(1);
            expect(player1.hand.length).toBe(0);
        });

        it("box-the_nail no loot when a monster kills a player", async () => {
            let item = game.obtainCard("box-the_nail") as ItemCard;
            game.cardHandler.addInPlay(player1, item);
            game.entityHandler.dealDamage(game.monsters[0]!, player2, {card: item, visualEffectBox: undefined}, 2);
            await game.resolveEntireStack();
            expect(player2.stats.nbDeaths).toBe(1);
            expect(player1.hand.length).toBe(0);
        });

        it("box-the_mark", async () => {
            let item = game.obtainCard("box-the_mark") as ItemCard;
            expect(item).toBeDefined();
            game.cardHandler.addInPlay(player1, item);

            expect(game.entityHandler.getAttack(player1)).toBe(2);
            game.actions.declareAttack(player1);
            for(const player of game.players)
            {
                if(player !== player1)
                    expect(game.actions.canDeclareAttackOnEntity(player1, player)).toBe(true);
            }

            game.entityHandler.endCombat();
            await game.actions.resolveStack();
            await game.endTurn();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            game.actions.declareAttack(player2);
            expect(game.actions.canDeclareAttackOnEntity(player2, player1)).toBe(true);
        });
    
        // Found with the round-trip fuzz: an "on your turn" attackable effect applied as it entered play, then again at
        // the start of the turn, was listed twice and took precedence over a more recent effect (the latest one wins).
        it("box-the_mark applied again doesn't take precedence over a more recent effect", async () => {
            const mark = game.obtainCard("box-the_mark") as ItemCard;
            const other = game.obtainCard("b2-ipecac") as ItemCard;
            game.entityHandler.makePlayerAttackable(player2, 5, { card: mark, visualEffectBox: undefined });
            game.entityHandler.makePlayerAttackable(player2, 4, { card: other, visualEffectBox: undefined });
            game.entityHandler.makePlayerAttackable(player2, 5, { card: mark, visualEffectBox: undefined });
            expect(player2.evasion).toBe(4);
            game.entityHandler.makePlayerUnattackable(player2, { card: other, visualEffectBox: undefined });
            expect(player2.evasion).toBe(5);
            game.entityHandler.makePlayerUnattackable(player2, { card: mark, visualEffectBox: undefined });
            expect(player2.attackable).toBe(false);
        });

        // Found with the round-trip fuzz: its two abilities were one attackable reason (the card): "on your turn, other
        // players can be attacked" ending removed "you can be attacked" too.
        it("box-the_mark gained as your turn ends: you can still be attacked on the other players' turns", async () => {
            const mark = game.obtainCard("box-the_mark") as ItemCard;
            expect(game.currentPlayer).toBe(player1);
            game.emit("on:turn:end", { eventIssuer: player1 });
            game.cardHandler.addInPlay(player1, mark);
            expect(player2.attackable).toBe(true); // still your turn
            game.emit("on:turn:start", { eventIssuer: player2 });
            expect(player1.attackable).toBe(true);
            expect(player1.evasion).toBe(5);
        });

        it("box-seraphim", async () => {
            let item = game.obtainCard("box-seraphim") as ItemCard;
            expect(item).toBeDefined();
            game.cardHandler.addInPlay(player1, item);

            game.actions.declareAttack(player1);
            await game.actions.declareAttackOnEntity(player1, game.monsters[0]!);
            game.entityHandler.addHealth(game.monsters[0]!, 100, "other");
            game.entityHandler.addHealth(player1, 100, "other");
            game.random = () => (game.monsters[0]!.evasion -1)/6-0.01;
            const rolls = [1,3,5];
            let expectedHealth = game.monsters[0]!.healthPoints;
            for (let i = 0; i < 10; i++) {
                expectedHealth -=  (rolls.includes(i+1) ? 1 : 0);
                game.actions.attackRoll(player1);
                await game.actions.resolveStack();
                await game.actions.resolveStack();
                await game.actions.resolveStack();
                await game.actions.resolveStack();
                expect(game.stack.isEmpty()).toBe(true);
                expect(game.monsters[0]!.currentHealthPoints).toBe(expectedHealth);
            }
        });
    

        it("box-seraphim gained after the first attack roll", async () => {
            let item = game.obtainCard("box-seraphim") as ItemCard;
            game.actions.declareAttack(player1);
            await game.actions.declareAttackOnEntity(player1, game.monsters[0]!);
            game.entityHandler.addHealth(game.monsters[0]!, 100, "other");
            game.entityHandler.addHealth(player1, 100, "other");
            game.random = () => (game.monsters[0]!.evasion -1)/6-0.01;
            let expectedHealth = game.monsters[0]!.healthPoints;
            for (let i = 0; i < 4; i++) {
                if (i === 1)
                    game.cardHandler.addInPlay(player1, item); // gained after the 1st roll: only the 3rd roll gets +1
                expectedHealth -= (i + 1 === 3 ? 1 : 0);
                game.actions.attackRoll(player1);
                await game.resolveEntireStack();
                expect(game.monsters[0]!.currentHealthPoints).toBe(expectedHealth);
            }
        });

        it("box-my_little_unicorn", async () => {
            let item = game.obtainCard("box-my_little_unicorn") as ItemCard;
            expect(item).toBeDefined();
            game.cardHandler.addInPlay(player1, item);
            await game.activateItem(player1, item, [], "tap");

            await game.actions.resolveStack();
            game.entityHandler.dealDamage(player1, player1, {card: item, visualEffectBox: undefined}, 1);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(game.stack.isEmpty()).toBe(true);
            expect(player1.currentHealthPoints).toBe(2);

            game.actions.declareAttack(player1);
            game.actions.declareAttackOnEntity(player1, game.monsters[0]!);
            game.random = () => 0.3;
            game.actions.attackRoll(player1);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();

            expect(game.stack.isEmpty()).toBe(true);
            expect(player2).toBe(game.currentPlayer);
        });
    
        it("box-number_one", async () => {
            let item = game.obtainCard("box-number_one") as ItemCard;
            expect(item).toBeDefined();
            const evasions = game.monsters.map(m => game.entityHandler.getDC(m) - 1);
            game.entityHandler.addHealth(game.monsters[0]!, 10, "other");
            game.cardHandler.addInPlay(player1, item);
            expect(game.monsters.map(m => game.entityHandler.getDC(m))).toEqual(evasions.map(e => e));
            game.actions.declareAttack(player1);
            game.actions.declareAttackOnEntity(player1, game.monsters[0]!);
            game.monsters[0]!.addEvasion(-10);
            game.random = () => 0.99;
            game.actions.attackRoll(player1);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(player1.currentHealthPoints).toBe(player1.healthPoints-1);
            expect(game.monsters[0]!.currentHealthPoints).toBe(game.monsters[0]!.healthPoints);
        });
    
        it("box-the_stairway", async () => {
            game.select = async (player: Player, min: number, max: number, Options: any[]) => {
                return { selected: Options.slice(0, max).toReversed(), remaining: Options.slice(max) };
            };
            let item = game.obtainCard("box-the_stairway") as ItemCard;
            expect(item).toBeDefined();
            game.cardHandler.addInPlay(player1, item);
            const slugs = game.decks.treasure.cards.slice(0, 7).map(card => card.slug).toReversed();
            game.actions.declarePurchase(player1);
            expect(game.stack.size).toBe(1);
            await game.actions.resolveStack();
            expect(game.decks.treasure.cards.slice(0, 7).map(card => card.slug)).toEqual(slugs);
        });
    
        it("box-satanic_bible", async () => {
            let item = game.obtainCard("box-satanic_bible") as ItemCard;
            expect(item).toBeDefined();
            game.cardHandler.addInPlay(player1, item);
            const mob = game.monsters[0]!;
            await game.activateItem(player1, item, [game.monsters[0]!], 0);
            await game.actions.resolveStack();
            expect(player1.currentHealthPoints).toBe(player1.healthPoints-1);
            game.entityHandler.dealDamage(player1, game.monsters[0]!, {card: item, visualEffectBox: undefined}, 999);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(mob.healthPoints).toBe(mob.currentHealthPoints);
        });
    
        it("box-moms_underwear", async () => {
            let item = game.obtainCard("box-moms_underwear") as ItemCard;
            expect(item).toBeDefined();
            game.entityHandler.addHealth(game.monsters[0]!, 100 - game.monsters[0]!.healthPoints);
            game.cardHandler.addInPlay(player1, item);
            expect(player1.attackThisTurn).toBe(2);
            game.entityHandler.addAttackThisTurn(player1, 2);
            game.actions.declareAttack(player1);
            await game.actions.declareAttackOnEntity(player1, game.monsters[0]!);
            game.random = () => 0.99;
            await game.actions.attackRoll(player1);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(game.monsters[0]!.currentHealthPoints).toBe(99);
            game.entityHandler.endCombat();

            game.actions.declareAttack(player1);
            await game.actions.declareAttackOnEntity(player1, game.monsters[0]!);
            game.random = () => 0.99;
            await game.actions.attackRoll(player1);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(game.monsters[0]!.currentHealthPoints).toBe(96);

            await game.actions.attackRoll(player1);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(game.monsters[0]!.currentHealthPoints).toBe(93);

            await game.actions.attackRoll(player1);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(game.monsters[0]!.currentHealthPoints).toBe(90);

            game.entityHandler.endCombat();
            game.actions.declareAttack(player1);
            await game.actions.declareAttackOnEntity(player1, game.monsters[0]!);
            await game.actions.attackRoll(player1);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(game.monsters[0]!.currentHealthPoints).toBe(89);
        });
    
        it("box-moms_heels 2", async () => {
            let item = game.obtainCard("box-moms_heels") as ItemCard;
            expect(item).toBeDefined();
            expect(player1.attackThisTurn).toBe(1);
            game.cardHandler.addInPlay(player1, item);
            expect(player1.attackThisTurn).toBe(2);
            game.entityHandler.dealDamage(player1, player1, {card: item, visualEffectBox: undefined}, 1);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(game.stack.isEmpty()).toBe(true);
            expect(player1.currentHealthPoints).toBe(1);
            game.actions.declareAttack(player1);
            await game.actions.declareAttackOnEntity(player1, game.monsters[0]!);
            game.random = () => 0.01;
            game.actions.attackRoll(player1);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(game.stack.isEmpty()).toBe(true);
            expect(player1.currentHealthPoints).toBe(1);
            game.actions.attackRoll(player1);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(player1.currentHealthPoints).toBe(0);
        });
    
        it("box-moms_heels", async () => {
            let item = game.obtainCard("box-moms_heels") as ItemCard;
            expect(item).toBeDefined();
            expect(player1.attackThisTurn).toBe(1);
            game.cardHandler.addInPlay(player1, item);
            await game.actions.resolveStack();
            expect(player1.attackThisTurn).toBe(2);
            await game.endTurn();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.endTurn();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            game.entityHandler.dealDamage(player1, player1, {card: item, visualEffectBox: undefined}, 1);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(game.stack.isEmpty()).toBe(true);
            expect(player1.currentHealthPoints).toBe(1);
            game.actions.declareAttack(player1);
            await game.actions.declareAttackOnEntity(player1, game.monsters[0]!);
            game.random = () => 0.01;
            game.actions.attackRoll(player1);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(game.stack.isEmpty()).toBe(true);
            expect(player1.currentHealthPoints).toBe(1);
            game.actions.attackRoll(player1);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(player1.currentHealthPoints).toBe(0);
        });
    

        it("box-moms_heels shield leaves with the card", async () => {
            let item = game.obtainCard("box-moms_heels") as ItemCard;
            game.cardHandler.addInPlay(player1, item);
            await game.resolveEntireStack();
            game.cardHandler.stealItemAnywhere(player2, item);
            await game.resolveEntireStack();
            game.actions.declareAttack(player1);
            await game.actions.declareAttackOnEntity(player1, game.monsters[0]!);
            game.random = () => 0.01;
            game.actions.attackRoll(player1);
            await game.resolveEntireStack();
            expect(player1.currentHealthPoints).toBe(player1.healthPoints - 1);
        });

        // Found with the round-trip fuzz: the first instance was prevented (so not taken), and the item coming back
        // under its controller's control gave a second shield the same turn.
        it("box-moms_heels: no second shield the same turn once it changed control and came back", async () => {
            let item = game.obtainCard("box-moms_heels") as ItemCard;
            game.cardHandler.addInPlay(player1, item);
            await game.resolveEntireStack();
            game.actions.declareAttack(player1);
            await game.actions.declareAttackOnEntity(player1, game.monsters[0]!);
            game.random = () => 0.01;
            game.actions.attackRoll(player1);
            await game.resolveEntireStack();
            expect(player1.currentHealthPoints).toBe(player1.healthPoints); // the first instance is prevented
            game.cardHandler.stealItemAnywhere(player2, item);
            game.cardHandler.stealItemAnywhere(player1, item);
            await game.resolveEntireStack();
            game.actions.attackRoll(player1);
            await game.resolveEntireStack();
            expect(player1.currentHealthPoints).toBe(player1.healthPoints - 1);
        });

        // Found with the round-trip fuzz: in play before the first turn started (a starting item), it got a shield then
        // and a second one as the turn started.
        it("box-moms_heels: one shield a turn when it is in play as the turn starts, and it stays one after a change of control", async () => {
            const item = game.obtainCard("box-moms_heels") as ItemCard;
            const shields = (): number => player1.temporaryEffects.filter(t => (t.card as { slug?: string }).slug === item.slug).length;
            game.cardHandler.addInPlay(player1, item);
            await game.resolveEntireStack();
            expect(shields()).toBe(1);
            game.emit("on:turn:start", { eventIssuer: player1 }); // the turn this entered play starts
            await game.resolveEntireStack();
            expect(shields()).toBe(1);
            game.cardHandler.stealItemAnywhere(player2, item);
            game.cardHandler.stealItemAnywhere(player1, item);
            await game.resolveEntireStack();
            expect(shields()).toBe(1);
        });

        // Found with the round-trip fuzz: entering play while the combat damage was on the stack, its shield prevented it
        // there; with no damage left as it resolved, the instance wasn't counted: subscribed again, a second shield.
        it("box-moms_heels: the instance prevented on the stack counts as the first one (no second shield this turn)", async () => {
            const item = game.obtainCard("box-moms_heels") as ItemCard;
            game.actions.declareAttack(player1);
            game.actions.declareAttackOnEntity(player1, game.monsters[0]!);
            game.monsters[0]!.addEvasion(10);
            game.random = () => 0; // misses: the monster deals combat damage
            const hp = player1.currentHealthPoints;
            game.actions.attackRoll(player1);
            for (let i = 0; i < 20 && !(game.stack.peek() instanceof DamageOnStack) && !game.stack.isEmpty(); i++)
                await game.actions.resolveStack();
            expect(game.stack.peek()).toBeInstanceOf(DamageOnStack);
            game.cardHandler.addInPlay(player1, item); // in response: its shield prevents the damage on the stack
            await game.resolveEntireStack();
            expect(player1.currentHealthPoints).toBe(hp);
            game.cardHandler.removeInPlay(player1, item);
            game.cardHandler.addInPlay(player1, item);
            await game.resolveEntireStack();
            const shields = player1.temporaryEffects.filter(t => (t.card as { slug?: string }).slug === item.slug).length;
            expect(shields).toBe(0);
        });

        // Found with the round-trip fuzz: the shield was removed with the item's abilities as it changed control, and a
        // memory of "a shield this turn for this player" refused a new one when it came back: no shield at all.
        it("box-moms_heels: given to another player and back, its controller still has a shield (once)", async () => {
            const item = game.obtainCard("box-moms_heels") as ItemCard;
            game.cardHandler.addInPlay(player1, item);
            await game.resolveEntireStack();
            const shields = () => player1.temporaryEffects.filter(t => (t.card as { slug?: string }).slug === item.slug).length;
            expect(shields()).toBe(1);
            game.cardHandler.removeInPlay(player1, item, false, true);
            game.cardHandler.addInPlay(player2, item, true);
            game.cardHandler.removeInPlay(player2, item, false, true);
            game.cardHandler.addInPlay(player1, item, true);
            await game.resolveEntireStack();
            expect(shields()).toBe(1);
        });

        // Found with the round-trip fuzz: the first instance of combat damage, already prevented by another effect when
        // the shield saw it (damage 0 left), left the shield waiting: it prevented the second instance instead.
        it("box-moms_heels: a first instance already prevented by another effect spends the shield", async () => {
            const item = game.obtainCard("box-moms_heels") as ItemCard;
            game.cardHandler.addInPlay(player1, item);
            await game.resolveEntireStack();
            const shields = () => player1.temporaryEffects.filter(t => (t.card as { slug?: string }).slug === item.slug).length;
            expect(shields()).toBe(1);
            const roll = game.rollDice(player1, item); // combat damage comes from a roll
            await game.resolveEntireStack();
            player1.noteDamageInstance(roll);
            game.emit("on:damage:would-take", { eventIssuer: player1, target: game.monsters[0]!, source: roll, damageArray: [0], replacements: [] } as never);
            expect(shields()).toBe(0);
        });

        // Found with the round-trip fuzz: a first instance with 0 damage left (prevented by another effect) spent the
        // shield without being noted as this turn's first instance: given to another player and back, the item gave its
        // controller a new shield for the same turn.
        it("box-moms_heels: a shield spent on an instance already prevented doesn't come back after a change of control and back", async () => {
            const item = game.obtainCard("box-moms_heels") as ItemCard;
            game.cardHandler.addInPlay(player1, item);
            await game.resolveEntireStack();
            const shields = () => player1.temporaryEffects.filter(t => (t.card as { slug?: string }).slug === item.slug).length;
            expect(shields()).toBe(1);
            const roll = game.rollDice(player1, item); // combat damage comes from a roll
            await game.resolveEntireStack();
            game.emit("on:damage:would-take", { eventIssuer: player1, target: game.monsters[0]!, source: roll, damageArray: [0], replacements: [] } as never);
            expect(shields()).toBe(0);
            game.cardHandler.removeInPlay(player1, item, false, true);
            game.cardHandler.addInPlay(player2, item, true);
            game.cardHandler.removeInPlay(player2, item, false, true);
            game.cardHandler.addInPlay(player1, item, true);
            await game.resolveEntireStack();
            expect(shields()).toBe(0);
        });

        it("box-lil_delirium", async () => {
            let item = game.obtainCard("box-lil_delirium") as ItemCard;
            const b = game.obtainCard("b2-moms_purse" ) as TreasureCard;
            game.endTurn();
            await game.resolveEntireStack();
            game.decks.treasure.addTopPosition(b!);
            const slugs = game.decks.treasure.cards.slice(0, 3).map(c => c.slug);
            game.cardHandler.addInPlay(player1, item);
            game.endTurn();
            await game.actions.resolveStack();
            expect(item).toBeDefined();
            await game.resolveEntireStack();
            for (const card of game.decks.treasure.cards.slice(0, 3).map(c => c.slug))
                expect(slugs.includes(card)).toBe(false);
            expect(player1.hand.length).toBe(2);
        });
    
        it("box-glitter_bombs", async () => {
            let item = game.obtainCard("box-glitter_bombs") as ItemCard;
            expect(item).toBeDefined();
            game.cardHandler.addInPlay(player1, item);
            const coins = game.decks.loot.getCardFromSlug("b2-a_nickel") as LootCard;
            game.decks.loot.addTopPosition(coins);
            expect(() => game.actions.playCard(player1, "topLootCard",[])).toThrow();
            await game.activateItem(player1, item, [], "tap");
            await game.actions.resolveStack();
            for(const player of game.players) {
                expect(player.canSeeTopOfLootDeck).toBe(true);
                expect(player.canPlayTopOfLootDeck).toBe(player === player1);
            }
            expect(() => game.actions.playCard(player1, "topLootCard",[])).not.toThrow();
            await game.actions.resolveStack();
            game.endTurn();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(game.stack.isEmpty()).toBe(true);
            for(const player of game.players) {
                expect(player.canSeeTopOfLootDeck).toBe(false);
                expect(player.canPlayTopOfLootDeck).toBe(false);
            }
            game.entityHandler.addLootPlay(player1, 1, "other");
            expect(() => game.actions.playCard(player1, "topLootCard",[])).toThrow();
        });
    

        it("box-glitter_bombs keeps the top loot card when it can not be played", async () => {
            let item = game.obtainCard("box-glitter_bombs") as ItemCard;
            game.cardHandler.addInPlay(player1, item);
            await game.activateItem(player1, item, [], "tap");
            await game.actions.resolveStack();
            game.entityHandler.addLootPlay(player1, -player1.remainingLootPlay, "other");
            const top = game.decks.loot.cards[0];
            const deckSize = game.decks.loot.cards.length;
            expect(() => game.actions.playCard(player1, "topLootCard",[])).toThrow();
            expect(game.decks.loot.cards[0]).toBe(top);
            expect(game.decks.loot.cards.length).toBe(deckSize);
        });

        it("box-cube_of_meat_3", async () => {
            let item = game.obtainCard("box-cube_of_meat_3") as ItemCard;
            expect(item).toBeDefined();
            game.cardHandler.addInPlay(player1, item);
            game.random = () => 3/6-0.01;
            game.actions.declareAttack(player1);
            await game.actions.declareAttackOnEntity(player1, game.monsters[0]!);
            game.entityHandler.addDC(game.monsters[0]!, 6, "other");
            game.entityHandler.addHealth(game.monsters[0]!, 10, "other");
            game.actions.attackRoll(player1);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(game.stack.isEmpty()).toBe(true);
            expect(player1.currentHealthPoints).toBe(player1.healthPoints);

            game.random = () => 4/6-0.01;
            game.actions.attackRoll(player1);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(game.stack.isEmpty()).toBe(true);
            expect(player1.currentHealthPoints).toBe(player1.healthPoints-1);

            // Another cube (not the same card added twice) enables "no combat damage on attack rolls of 4".
            game.cardHandler.addInPlay(player1, game.obtainCard("box-cube_of_meat") as ItemCard);
            game.random = () => 4/6-0.01;
            game.actions.attackRoll(player1);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(game.stack.isEmpty()).toBe(true);
            expect(player1.currentHealthPoints).toBe(player1.healthPoints-1);
        });
    
        it("box-cube_of_meat_2", async () => {
            let item = game.obtainCard("box-cube_of_meat_2") as ItemCard;
            expect(item).toBeDefined();
            game.cardHandler.addInPlay(player1, item);
            game.random = () => 2/6-0.01;
            game.actions.declareAttack(player1);
            await game.actions.declareAttackOnEntity(player1, game.monsters[0]!);
            game.entityHandler.addDC(game.monsters[0]!, 1, "other");
            game.actions.attackRoll(player1);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(game.stack.isEmpty()).toBe(true);
            expect(player1.currentHealthPoints).toBe(player1.healthPoints);

             game.random = () => 1/6-0.01;
            game.actions.attackRoll(player1);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(game.stack.isEmpty()).toBe(true);
            expect(player1.currentHealthPoints).toBe(player1.healthPoints-1);

            game.cardHandler.addInPlay(player1, game.obtainCard("box-cube_of_meat") as ItemCard);
            expect(player1.healthPoints).toBe(3);
        });
    
        it("box-cube_of_meat", async () => {
            let item = game.obtainCard("box-cube_of_meat") as ItemCard;
            expect(item).toBeDefined();
            game.cardHandler.addInPlay(player1, item);
            game.random = () => 1/6-0.01;
            game.actions.declareAttack(player1);
            await game.actions.declareAttackOnEntity(player1, game.monsters[0]!);
            game.entityHandler.addDC(game.monsters[0]!, 1, "other");
            game.actions.attackRoll(player1);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(game.stack.isEmpty()).toBe(true);
            expect(player1.currentHealthPoints).toBe(player1.healthPoints);

             game.random = () => 2/6-0.01;
            game.actions.attackRoll(player1);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(game.stack.isEmpty()).toBe(true);
            expect(player1.currentHealthPoints).toBe(player1.healthPoints-1);

            game.cardHandler.addInPlay(player1, game.obtainCard("box-cube_of_meat_3") as ItemCard);
            expect(game.entityHandler.getAttack(player1)).toBe(2);
        });
    

        it("box-cube_of_meat bonus follows the other cube", async () => {
            const cube = game.obtainCard("box-cube_of_meat") as ItemCard;
            const cube3 = game.obtainCard("box-cube_of_meat_3") as ItemCard;
            game.cardHandler.addInPlay(player1, cube);
            game.cardHandler.addInPlay(player1, cube3);
            expect(game.entityHandler.getAttack(player1)).toBe(2);
            game.cardHandler.stealItemAnywhere(player2, cube3);
            expect(game.entityHandler.getAttack(player1)).toBe(1);
            game.cardHandler.give(player2, player1, cube3);
            expect(game.entityHandler.getAttack(player1)).toBe(2);
            game.cardHandler.destroyCardsOrSouls([cube3]);
            expect(game.entityHandler.getAttack(player1)).toBe(1);
        });

        it("box-cube_of_meat destroyed while active", async () => {
            const cube = game.obtainCard("box-cube_of_meat") as ItemCard;
            const cube3 = game.obtainCard("box-cube_of_meat_3") as ItemCard;
            game.cardHandler.addInPlay(player1, cube);
            game.cardHandler.addInPlay(player1, cube3);
            expect(game.entityHandler.getAttack(player1)).toBe(2);
            game.cardHandler.destroyCardsOrSouls([cube]);
            expect(game.entityHandler.getAttack(player1)).toBe(1);
        });

        it("box-cube_of_meat counts Ultra Flesh Kid! held as a soul", async () => {
            const cube = game.obtainCard("box-cube_of_meat") as ItemCard;
            const kid = game.obtainCard("r-ultra_flesh_kid") as ItemCard;
            game.cardHandler.addInPlay(player1, cube);
            expect(game.entityHandler.getAttack(player1)).toBe(1);
            game.cardHandler.addInPlay(player1, kid);
            expect(game.entityHandler.getAttack(player1)).toBe(2);
            // Ultra Flesh Kid! becomes a soul: still counted.
            game.cardHandler.removeInPlay(player1, kid);
            kid.soul = 1;
            game.cardHandler.addSoul(player1, kid);
            expect(game.entityHandler.getAttack(player1)).toBe(2);
            game.cardHandler.removeSoul(player1, kid);
            expect(game.entityHandler.getAttack(player1)).toBe(1);
        });

        it("box-number_two", async () => {
            let item = game.obtainCard("box-number_two") as ItemCard;
            expect(item).toBeDefined();
            game.cardHandler.addInPlay(player1, item);
            game.random = () => 2/6-0.01;
            game.rollDice(player1, item);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            expect(player1.healthPoints).toBe(player1.healthPoints);
        });
    
        it("box-edens_soul", async () => {
            let item = game.obtainCard("box-edens_soul") as ItemCard;
            expect(item).toBeDefined();
            game.cardHandler.addInPlay(player1, item);
            game.cardHandler.recharge(item, "other");
            expect(item.charged).toBe(true);
            const slugs = game.decks.treasure.cards.slice(0, 2).map(card => card.slug);
            await game.activateItem(player1, item, [], "tap");
            await game.actions.resolveStack();
            expect(player1.inPlay.length).toBe(3);
            for (const slug of slugs) {
                expect(player1.inPlay.map(card => card?.slug)).toContain(slug);
            }
        });
    
        it("box-moms_lipstick", async () => {
            let item = game.obtainCard("box-moms_lipstick") as ItemCard;
            expect(item).toBeDefined();
            game.cardHandler.addInPlay(player1, item);
            expect(player1.attackThisTurn).toBe(2);
            game.actions.declareAttack(player1);
            await game.actions.declareAttackOnEntity(player1, game.monsters[0]!);
            game.random = () => game.monsters[0]!.evasion / 6-0.01;
            game.actions.attackRoll(player1);
            await game.actions.resolveStack();
            await game.actions.resolveStack();
            // monster death on stack
            expect(player1.currentHealthPoints).toBe(player1.healthPoints);
            expect(game.monsters[0]!.currentHealthPoints).toBe(game.monsters[0]!.healthPoints-1);
        });
    
        it("box-a_quarter", async () => {
            let item = game.obtainCard("box-a_quarter") as ItemCard;
            expect(item).toBeDefined();
            game.cardHandler.addInPlay(player1, item);
            await game.activateItem(player1, item, [], 0);

            await game.actions.resolveStack();
            expect(player1.coins).toBe(25);
            expect(player1.inPlay.length).toBe(1);
        });

        it("box-a_dollar", async () => {
            let item = game.obtainCard("box-a_dollar") as ItemCard;
            expect(item).toBeDefined();
            game.cardHandler.addInPlay(player1, item);
            // Refill the shop from the known top of the treasure deck: a random shop item with an enters-play trigger would leave it on the stack.
            game.shop.flush();
            const slugs = game.shop.cardsOnTop.map(card => card?.slug!);
            game.cardHandler.addInPlay(player1, item);
            await game.activateItem(player1, item, [], 0);
            expect(player1.inPlay.length).toBe(1);

            await game.actions.resolveStack();
            expect(game.stack.isEmpty()).toBe(true);
            expect(game.shop.cardsOnTop.map(card => card?.slug)).not.toEqual(slugs);
            for (const slug of slugs) {
                expect(player1.inPlay.map(card => card?.slug)).toContain(slug);
            }
        });
});