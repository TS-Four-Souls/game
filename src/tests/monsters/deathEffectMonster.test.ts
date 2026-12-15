import type { LootCard } from "@/models/cards";
import { MonsterCard, MonsterType } from "@/models/cards";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "../../models/entities/player";
import { Game } from "../../models/game";
import { DiceRoll } from "../../models/stackElement";
import { mockGameSelections, setupTestGame } from "../testHelpers";

describe("Monsters - On death effects", () => {
    let game: Game;
    let player1: Player;
    let player2: Player;

    beforeEach(async () => {
        const setup = await setupTestGame({
            characters: ["b2-samson", "b2-isaac"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter"],
            treasureDeck: ["b2-blank_card"],
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        mockGameSelections(game);
    });

    // b2-big_spider: When this dies, the active player may attack the monster deck an additional time.
    describe("b2-big_spider", () => {
        it("active player can choose to attack the monster deck when Big Spider dies", async () => {
            const bigSpider = game.obtainCard("b2-big_spider") as MonsterCard;
            expect(bigSpider).toBeInstanceOf(MonsterCard);
            
            game.encounters.forceSetMonsterAtSlot(0, bigSpider);
            const spiderMonster = game.monsters[0]!;
            
            // Mock selection to choose "Yes" for attacking monster deck
            game.select = async (_p, _min, _max, opts) => {
                    return { selected: [opts[0]], remaining: opts.slice(1) } as any;
            };
            game.actions.declareAttack(player1);
            await game.actions.declareAttackOnEntity(player1, spiderMonster);
            // Kill the Big Spider by dealing lethal damage
            game.entityHandler.kill(spiderMonster, spiderMonster, {card: bigSpider, visualEffectBox: undefined});
            
            const newmonster = game.encounters.monsterIn(0);
            await game.actions.resolveStack(); // resolve death
            await game.actions.resolveStack(); // resolve death effect - selection
            // Check that player attack the top deck and the monster has changed.
            expect(game.encounters.monsterIn(0)).not.toBe(newmonster);
            expect(game.encounters.monsterIn(0)).toBeDefined();
            expect(game.encounters.monsterIn(0)?.card.slug).toBe("b2-pooter");
            // Check that the player has declared an attack
            game.actions.declareAttack(player1); // declare attack to engage in combat
            expect(game.actions.canDeclareAttackOnEntity(player1, game.monsters[0]!, false)).not.toBe(true);
            expect(game.actions.canDeclareAttackOnEntity(player1, game.monsters[0]!, false)).not.toBe(true);
            expect(game.actions.canDeclareAttackOnEntity(player1, "topDeck", false)).toBe(true);
        });

        it("active player can choose not to attack the monster deck when Big Spider dies", async () => {
            const bigSpider = game.obtainCard("b2-big_spider") as MonsterCard;
            expect(bigSpider).toBeInstanceOf(MonsterCard);
            
            game.encounters.forceSetMonsterAtSlot(0, bigSpider);
            const spiderMonster = game.monsters[0]!;
            
            
            // Mock selection to choose "No" for attacking monster deck
            game.select = async (_p, _min, _max, opts) => {
                return { selected: [], remaining: opts.slice(_max) };
            };
            
            // Kill the Big Spider by dealing lethal damage
            game.entityHandler.kill(player1, spiderMonster, {card: bigSpider, visualEffectBox: undefined});
            
            await game.actions.resolveStack(); // resolve death
            await game.actions.resolveStack(); // resolve death effect - selection
            await game.actions.resolveStack(); // resolve death effect - selection
            
            // Check that the player did NOT declare an attack
            expect(player1.isEngagedInCombat).toBe(false);
        });

        it("effect only triggers for the active player when Big Spider dies", async () => {
            const bigSpider = game.obtainCard("b2-big_spider") as MonsterCard;
            expect(bigSpider).toBeInstanceOf(MonsterCard);
            
            game.encounters.forceSetMonsterAtSlot(0, bigSpider);
            const spiderMonster = game.monsters[0]!;
            
            
            let selectionCount = 0;
            game.actions.declareAttack(player1);
            await game.actions.declareAttackOnEntity(player1, spiderMonster);
            game.entityHandler.dealDamage(player1, spiderMonster, {card: bigSpider, visualEffectBox: undefined}, 1);
            await game.actions.resolveStack();

            // Kill the Big Spider (player1 is active, effect should trigger)
            game.entityHandler.kill(player1, spiderMonster, {card: bigSpider, visualEffectBox: undefined});
            
            await game.actions.resolveStack(); // resolve death
            await game.actions.resolveStack(); // resolve death effect - should ask player1
            
            // Verify that the selection was made (effect triggered)
            game.actions.declareAttack(player1); // declare attack to engage in combat
            expect(game.actions.canDeclareAttackOnEntity(player1, game.monsters[0]!, false)).not.toBe(true);
            expect(game.actions.canDeclareAttackOnEntity(player1, game.monsters[0]!, false)).not.toBe(true);
            expect(game.actions.canDeclareAttackOnEntity(player1, "topDeck", false)).toBe(true);

        });
    });

    it("active player declare an attack when conquest dies.", async () => {
            const conquestCard = game.obtainCard("b2-conquest") as MonsterCard;
            expect(conquestCard).toBeInstanceOf(MonsterCard);
            
            game.encounters.forceSetMonsterAtSlot(0, conquestCard);
            const conquestMonster = game.monsters[0]!;
            
            const initialAttacks = player1.attackThisTurn;
            
            // Mock selection to choose "Yes" for attacking monster deck
            game.select = async (_p, _min, _max, opts) => {
                    return { selected: [opts[0]], remaining: opts.slice(1) } as any;
            };
            
                game.entityHandler.kill(conquestMonster, conquestMonster, {card: conquestCard, visualEffectBox: undefined});
            
            await game.actions.resolveStack(); // resolve death
            await game.actions.resolveStack(); // resolve death effect - selection
            // Check that the player has declared an attack
            expect(game.actions.canEndTurn(player1, false)).not.toBe(true);
        });

    it("active player choose a player that discard 2 loot cards when dank_globin dies.", async () => {
            const card = game.obtainCard("b2-dank_globin") as MonsterCard;
            expect(card).toBeInstanceOf(MonsterCard);
            
            game.encounters.forceSetMonsterAtSlot(0, card);
            const monster = game.monsters[0]!;
            
            game.loot( player1, 4); // give some loot cards to player1
                game.entityHandler.kill(monster, monster, {card: card, visualEffectBox: undefined});
            
            await game.actions.resolveStack(); // resolve death
            const initialLength = player1.hand.length;
            const discarded = game.decks.loot.discard.length;
            await game.actions.resolveStack(); // resolve death effect - selection
            // "When this dies" resolves before the rewards (rules, Monster Death): 2 cards discarded, then loot 2.
            expect(game.decks.loot.discard.length).toBe(discarded + 2);
            expect(player1.hand.length).toBe(initialLength - 2 + 2);
        });
    
    it("active player choose another player that discard 2 loot cards when dank_globin dies.", async () => {
        const card = game.obtainCard("b2-dank_globin") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        
        game.encounters.forceSetMonsterAtSlot(0, card);
        const monster = game.monsters[0]!;
        
        game.loot( player2, 4); // give some loot cards to player2
        game.select = async (p, _min, _max, opts) => {
            if (p.id === player1.id)
                return { selected: [player2], remaining: opts.filter(o => o !== player2) } as any;
            return { selected: opts.slice(0, _max), remaining: opts.slice(_max) } as any;
        };
        game.entityHandler.kill(monster, monster, {card: card, visualEffectBox: undefined});
        
        await game.actions.resolveStack(); // resolve death
        const initialLength = player2.hand.length;
        await game.actions.resolveStack(); // resolve death effect - selection
        // Check that the player has declared an attack
        expect(player2.hand.length).toBe(initialLength - 2);
    });

    it("active player kill a player when death dies.", async () => {
        const card = game.obtainCard("b2-death") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        
        game.encounters.forceSetMonsterAtSlot(0, card);
        const monster = game.monsters[0]!;
        
        game.select = async (p, _min, _max, opts) => {
            if (p.id === player1.id)
                return { selected: [player2], remaining: opts.filter(o => o !== player2) } as any;
            return { selected: opts.slice(0, _max), remaining: opts.slice(_max) } as any;
        };
        game.entityHandler.kill(monster, monster, {card: card, visualEffectBox: undefined});
        
        await game.actions.resolveStack(); // resolve death
        expect(player2.isDead).toBe(false);

        await game.actions.resolveStack(); // resolve death effect - selection
        await game.actions.resolveStack(); // resolve death effect - selection
        
        expect(player2.isDead).toBe(true);
    });

    it("active player skip next turn when famine dies.", async () => {
        const card = game.obtainCard("b2-famine") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        
        game.encounters.forceSetMonsterAtSlot(0, card);
        const monster = game.monsters[0]!;
        
        game.entityHandler.kill(monster, monster, {card: card, visualEffectBox: undefined});
        
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve death effect - selection
        

        // Check that the player has declared an attack
        expect(game.turnHandler.numberOfTurnSkiped(player1)).toBe(1);
        expect(game.turnHandler.numberOfTurnSkiped(player2)).toBe(0);

        await game.endTurn();
        await game.actions.resolveStack();
        await game.actions.resolveStack(); // end player1 turn
        await game.actions.resolveStack();
        expect(game.stack.size).toBe(0);
        expect(game.currentPlayer.id).toBe(player2.id);

        await game.endTurn();
        await game.actions.resolveStack();
        await game.actions.resolveStack(); // end player2 turn, player 1 should be skipped
        await game.actions.resolveStack();
        expect(game.stack.size).toBe(0);
        expect(game.currentPlayer.id).toBe(player2.id);
    });

    it("active player choose a player that lose 7 coins when greedling dies.", async () => {
        const card = game.obtainCard("b2-greedling") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        
        game.encounters.forceSetMonsterAtSlot(0, card);
        const monster = game.monsters[0]!;
        game.gainCoins(player2, 10, ("debug"));
        const coins = player2.coins;

        game.select = async (p, _min, _max, opts) => {
            if (p.id === player1.id)
                return { selected: [player2], remaining: opts.filter(o => o !== player2) } as any;
            return { selected: opts.slice(0, _max), remaining: opts.slice(_max) } as any;
        };
        game.entityHandler.kill(monster, monster, {card: card, visualEffectBox: undefined});
        
        await game.actions.resolveStack(); // resolve death
        expect(player2.isDead).toBe(false);

        await game.actions.resolveStack(); // resolve death effect - selection
        
        expect(player2.coins).toBe(coins - 7);
    });

    it("active player deal 3 damage to a player when mulliboom dies.", async () => {
        const card = game.obtainCard("b2-mulliboom") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        
        game.encounters.forceSetMonsterAtSlot(0, card);
        const monster = game.monsters[0]!;
        game.entityHandler.addHealth(player2, 10);
        const health = player2.currentHealthPoints;

        game.select = async (p, _min, _max, opts) => {
            if (p.id === player1.id)
                return { selected: [player2], remaining: opts.filter(o => o !== player2) } as any;
            return { selected: opts.slice(0, _max), remaining: opts.slice(_max) };
        };
        game.entityHandler.kill(monster, monster, {card: card, visualEffectBox: undefined});
        
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve death effect - selection
        await game.actions.resolveStack(); // resolve damage from death effect
        
        expect(player2.currentHealthPoints).toBe(health - 3);
    });

    it("active player recharge each item when psy_horf dies.", async () => {
        const card = game.obtainCard("b2-psy_horf") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        
        game.encounters.forceSetMonsterAtSlot(0, card);
        const monster = game.monsters[0]!;
        const item1 = game.obtainCard("b2-tech_x") as LootCard;
        game.cardHandler.addInPlay(player1, item1);
        for(const item of player1.inPlay){
            item.charged = false;
        }
        for(const item of player1.inPlay){
            expect(item.charged).toBe(false);
        }
        game.entityHandler.kill(monster, monster, {card: card, visualEffectBox: undefined});
        
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve death effect - selection
        await game.actions.resolveStack(); // resolve damage from death effect
        
        for(const item of player1.inPlay){
            expect(item.charged).toBe(true);
        }
    });
    

    it("active player steal an item when moms_dead_hand dies.", async () => {
        const card = game.obtainCard("b2-moms_dead_hand") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        
        game.encounters.forceSetMonsterAtSlot(0, card);
        const monster = game.monsters[0]!;
        const item1 = game.obtainCard("b2-tech_x") as LootCard;
        game.cardHandler.addInPlay(player2, item1);
        
        game.entityHandler.kill(monster, monster, {card: card, visualEffectBox: undefined});
        game.select = async (p, _min, _max, opts) => {
            if (p.id === player1.id)
                return { selected: [item1], remaining: opts.filter(o => o !== player2) } as any;
            return { selected: opts.slice(0, _max), remaining: opts.slice(_max) } as any;
        };
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve death effect - selection
        await game.actions.resolveStack(); // resolve damage from death effect
        
        expect(player1.inPlay.map(card => card.slug)).toContain(item1.slug);
        expect(player2.inPlay.map(card => card.slug)).not.toContain(item1.slug);
    });

    it("active player choose not to steal an item when moms_dead_hand dies.", async () => {
        const card = game.obtainCard("b2-moms_dead_hand") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        
        game.encounters.forceSetMonsterAtSlot(0, card);
        const monster = game.monsters[0]!;
        const item1 = game.obtainCard("b2-tech_x") as LootCard;
        game.cardHandler.addInPlay(player2, item1);
        
        game.entityHandler.kill(monster, monster, {card: card, visualEffectBox: undefined});
        game.select = async (p, _min, _max, opts) => {
            if (p.id === player1.id)
                return { selected: [], remaining: opts.filter(o => o !== player2) };
            return { selected: opts.slice(0, _max), remaining: opts.slice(_max) };
        };
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve death effect - selection
        await game.actions.resolveStack(); // resolve damage from death effect
        
        expect(player1.inPlay.map(card => card.slug)).not.toContain(item1.slug);
        expect(player2.inPlay.map(card => card.slug)).toContain(item1.slug);
    });

    it("active player look at a player's hand when moms_eye dies.", async () => {
        const card = game.obtainCard("b2-moms_eye") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        
        game.encounters.forceSetMonsterAtSlot(0, card);
        const monster = game.monsters[0]!;
        game.loot( player2, 4); // give some loot cards to player2
        const handSlugs = player2.hand.cards.map(card => card.slug);
        
        game.entityHandler.kill(monster, monster, {card: card, visualEffectBox: undefined});
        let count = 0;
        game.select = async (p, _min, _max, opts) => {
            count += 1;
            if(count === 1)
                return { selected: [player2], remaining: opts.filter(o => o !== player2) } as any;
            if(count === 2){
                const selectedPlayer = opts[0] as Player;
                for(const slug of handSlugs){
                    expect(selectedPlayer.hand.cards.map(card => card.slug)).toContain(slug);
                }
                expect(selectedPlayer.hand.cards.length).toBe(handSlugs.length);
                return { selected: [], remaining: opts.filter(o => o !== player2) } as any;
            }
            return { selected: opts.slice(0, _max), remaining: opts.slice(_max) } as any;
        };
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve death effect - selection
        await game.actions.resolveStack(); // resolve damage from death effect
        expect(count).toBe(2);
    });

    it("active player choose not to look at a player's hand when moms_eye dies.", async () => {
        const card = game.obtainCard("b2-moms_eye") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        
        game.encounters.forceSetMonsterAtSlot(0, card);
        const monster = game.monsters[0]!;
        game.loot( player2, 4); // give some loot cards to player2
        const handSlugs = player2.hand.cards.map(card => card.slug);
        
        game.entityHandler.kill(monster, monster, {card: card, visualEffectBox: undefined});
        let count = 0;
        game.select = async (p, _min, _max, opts) => {
            count += 1;
            if(count === 1)
                return { selected: [], remaining: opts.filter(o => o !== player2) } as any;
            return { selected: opts.slice(0, _max), remaining: opts.slice(_max) } as any;
        };
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve death effect - selection
        await game.actions.resolveStack(); // resolve damage from death effect
        expect(count).toBe(1);
    });

    it("active player deals 2 damage to single target when pestilence dies.", async () => {
        const card = game.obtainCard("b2-pestilence") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        game.entityHandler.addHealth(player2, 10);
        const health = player2.currentHealthPoints;
        game.encounters.forceSetMonsterAtSlot(0, card);
        const monster = game.monsters[0]!;
        
        game.entityHandler.kill(monster, monster, {card: card, visualEffectBox: undefined});
        game.select = async (p, _min, _max, opts) => {
            return { selected: [player2], remaining: opts.filter(o => o !== player2) } as any;
        };
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve death effect - selection
        await game.actions.resolveStack(); // resolve damage from death effect
        expect(player2.currentHealthPoints).toBe(health - 2);
    });

    it("active player deals 2 damage to different targets when pestilence dies.", async () => {
        const card = game.obtainCard("b2-pestilence") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        game.entityHandler.addHealth(player2, 10);
        const health = player2.currentHealthPoints;
        const healthmonster = game.encounters.monsterIn(1)!.currentHealthPoints;
        game.encounters.forceSetMonsterAtSlot(0, card);
        const monster = game.monsters[0]!;
        
        game.entityHandler.kill(monster, monster, {card: card, visualEffectBox: undefined});
        game.select = async (p, _min, _max, opts) => {
            return { selected: [player2, game.encounters.monsterIn(1)], remaining: opts.filter(o => o !== player2) } as any;
        };
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve death effect - selection
        await game.actions.resolveStack(); // resolve damage from death effect
        await game.actions.resolveStack(); // resolve second damage from death effect
        expect(game.encounters.monsterIn(1)!.currentHealthPoints).toBe(healthmonster - 1);
        expect(player2.currentHealthPoints).toBe(health - 1);
    });

    it("active player steal a soul when the_lamb dies.", async () => {
        const soul = game.obtainCard("b2-lost_soul") as LootCard;
        game.cardHandler.addCardToHand(player2, soul);
        expect(player2.hand.length).toBe(1);
        game.entityHandler.addLootPlay(player2, 1);
        game.actions.playCard(player2, 0);
        await game.actions.resolveStack(); // resolve playing lost soul
        await game.actions.resolveStack(); // resolve playing lost soul

        const card = game.obtainCard("b2-the_lamb") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        game.encounters.forceSetMonsterAtSlot(0, card);
        const monster = game.monsters[0]!;
        
        game.entityHandler.kill(monster, monster, {card: card, visualEffectBox: undefined});
        game.select = async (p, _min, _max, opts) => {
            if( p.id === player1.id)
                return { selected: [player2], remaining: opts.filter(o => o !== player2) } as any;
            return { selected: opts.slice(0, _max), remaining: opts.slice(_max)};
        };
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve death effect - selection
        await game.actions.resolveStack(); // resolve damage from death effect
        expect(player1.targetableSouls.map(s => s.id)).toContain(soul.id);
        expect(player2.targetableSouls.map(s => s.id)).not.toContain(soul.id);
    });

    it("active player make a player destroy a soul they control when wizoob dies.", async () => {
        const soul = game.obtainCard("b2-lost_soul") as LootCard;
        game.cardHandler.addCardToHand(player2, soul);
        expect(player2.hand.length).toBe(1);
        game.entityHandler.addLootPlay(player2, 1);
        game.actions.playCard(player2, 0);
        await game.actions.resolveStack(); // resolve playing lost soul
        await game.actions.resolveStack(); // resolve playing lost soul

        const card = game.obtainCard("b2-wizoob") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        game.encounters.forceSetMonsterAtSlot(0, card);
        const monster = game.monsters[0]!;
        
        game.entityHandler.kill(monster, monster, {card: card, visualEffectBox: undefined});
        game.select = async (p, _min, _max, opts) => {
            if( p.id === player1.id)
                return { selected: [player2], remaining: opts.filter(o => o !== player2) } as any;
            return { selected: opts.slice(0, _max), remaining: opts.slice(_max) } as any;
        };
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve death effect - selection
        await game.actions.resolveStack(); // resolve damage from death effect
        expect(game.stack.isEmpty()).toBe(true);
        expect(player1.targetableSouls.map(s => s.id)).not.toContain(soul.id);
        expect(player2.targetableSouls.map(s => s.id)).not.toContain(soul.id);
    });

    // the active player rolls-\n1-3: Each player takes 1 damage.\n4-6: Each player takes 2 damage.
    it("active player has a roll dice effect when wrath dies (1 damage).", async () => {
        const card = game.obtainCard("b2-wrath") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        game.encounters.forceSetMonsterAtSlot(0, card);
        const monster = game.monsters[0]!;
        
        game.entityHandler.kill(monster, monster, {card: card, visualEffectBox: undefined});
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve death effect - selection
        const dice = game.stack._stack[0] as DiceRoll;
        expect(dice).toBeInstanceOf(DiceRoll);
        dice.value = 2; // mock a dice roll of 5
        await game.actions.resolveStack(); // resolve dice roll effect
        await game.actions.resolveStack(); // resolve damage from dice roll effect
        await game.actions.resolveStack(); // resolve damage from dice roll effect
        expect(player1.currentHealthPoints).toBe(player1.healthPoints - 1);
        expect(player2.currentHealthPoints).toBe(player2.healthPoints - 1);
    });

    
    // the active player rolls-\n1-3: Each player takes 1 damage.\n4-6: Each player takes 2 damage.
    it("active player has a roll dice effect when wrath dies (2 damage).", async () => {
        const card = game.obtainCard("b2-wrath") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        game.encounters.forceSetMonsterAtSlot(0, card);
        const monster = game.monsters[0]!;
        
        game.entityHandler.kill(monster, monster, {card: card, visualEffectBox: undefined});
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve death effect - selection
        const dice = game.stack._stack[0] as DiceRoll;
        expect(dice).toBeInstanceOf(DiceRoll);
        dice.value = 5; // mock a dice roll of 5
        await game.actions.resolveStack(); // resolve dice roll effect
        await game.actions.resolveStack(); // resolve damage from dice roll effect
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve damage from dice roll effect
        await game.actions.resolveStack(); // resolve death
        expect(player1.currentHealthPoints).toBe(player1.healthPoints - 2);
        expect(player2.currentHealthPoints).toBe(player2.healthPoints - 2);
        expect(player1.isDead).toBe(true);
        expect(player2.isDead).toBe(true);
    });

    it("deal 1 damage to killer (p1) when black bony dies.", async () => {
        const card = game.obtainCard("b2-black_bony") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        game.encounters.forceSetMonsterAtSlot(0, card);
        const monster = game.monsters[0]!;
        
        game.entityHandler.kill(player1, monster, {card: card, visualEffectBox: undefined});
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve dice
        await game.actions.resolveStack(); // resolve death effect 
        await game.actions.resolveStack(); // resolve damage 

        expect(player1.currentHealthPoints).toBe(player1.healthPoints - 1);
        expect(player2.currentHealthPoints).toBe(player2.healthPoints);
    });

    it("deal 1 damage to killer (p2) when black bony dies.", async () => {
        const card = game.obtainCard("b2-black_bony") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        game.encounters.forceSetMonsterAtSlot(0, card);
        const monster = game.monsters[0]!;
        
        game.entityHandler.kill(player2, monster, {card: card, visualEffectBox: undefined});
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve dice

        await game.actions.resolveStack(); // resolve death effect 
        await game.actions.resolveStack(); // resolve damage 

        expect(player1.currentHealthPoints).toBe(player1.healthPoints);
        expect(player2.currentHealthPoints).toBe(player2.healthPoints - 1);
    });

    it("deal 1 damage to killer (monster2, should not take damage) when black bony dies.", async () => {
        const card = game.obtainCard("b2-black_bony") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        game.encounters.forceSetMonsterAtSlot(0, card);
        const monster = game.monsters[0]!;
        const monster2 = game.monsters[1]!;
        
        game.entityHandler.kill(monster, monster, {card: card, visualEffectBox: undefined});
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve death effect 
        await game.actions.resolveStack(); // resolve damage 

        expect(game.stack.size).toBe(0);
        expect(player1.currentHealthPoints).toBe(player1.healthPoints);
        expect(player2.currentHealthPoints).toBe(player2.healthPoints);
        expect(monster2.currentHealthPoints).toBe(monster2.healthPoints);
    });

    it("deal 1 damage to each players when boom_fly dies.", async () => {
        const card = game.obtainCard("b2-boom_fly") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        game.encounters.forceSetMonsterAtSlot(0, card);
        const monster = game.monsters[0]!;
        
        game.entityHandler.kill(monster, monster, {card: card, visualEffectBox: undefined});
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve death effect 
        await game.actions.resolveStack(); // resolve damage 
        await game.actions.resolveStack(); // resolve damage 

        expect(player1.currentHealthPoints).toBe(player1.healthPoints-1);
        expect(player2.currentHealthPoints).toBe(player2.healthPoints-1);
    });

    it("deal 1 damage to each players when boom_fly dies.", async () => {
        const card = game.obtainCard("b2-boom_fly") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        game.encounters.forceSetMonsterAtSlot(0, card);
        const monster = game.monsters[0]!;
        
        game.entityHandler.kill(monster, monster, {card: card, visualEffectBox: undefined});
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve death effect 
        await game.actions.resolveStack(); // resolve damage 
        await game.actions.resolveStack(); // resolve damage 

        expect(player1.currentHealthPoints).toBe(player1.healthPoints-1);
        expect(player2.currentHealthPoints).toBe(player2.healthPoints-1);
    });

    it("put delirium 6 cards from the top of the monster deck when delirium dies.", async () => {
        const card = game.obtainCard("b2-delirium") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        game.decks.monster.addTopPosition(card);
        game.actions.declareAttack(player1);
        game.actions.declareAttackOnEntity(player1, "topDeck", 0);
        const monster = game.monsters[0]!;
        
        game.entityHandler.kill(monster, monster, {card: card, visualEffectBox: undefined});
        await game.resolveEntireStack(); 
        expect(game.stack.size).toBe(0);

        expect(game.decks.monster.cards[5]!.slug).toBe(card.slug);
    });

    it("put the bloat in a slot when peep dies.", async () => {
        const card = game.obtainCard("b2-peep") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        game.encounters.forceSetMonsterAtSlot(0, card);
        const monster = game.monsters[0]!;
        // Peep shuffles the monster deck before its slot is refilled: keep events (TV Static discards the Bloat, TNT Barrel rolls...)
        // and indomitable monsters out of the deck so the refill can't interfere.
        while (game.decks.monster.getCard(c => c.encounterType === MonsterType.EVENT || c.indomitable)) ;
        
        game.entityHandler.kill(monster, monster, {card: card, visualEffectBox: undefined});
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve death effect 
        await game.actions.resolveStack(); // resolve death effect 
        await game.actions.resolveStack(); // resolve death effect 
        await game.actions.resolveStack(); // resolve death effect 
        await game.actions.resolveStack(); // resolve death effect 
        expect(game.stack.size).toBe(0);
        
        expect(game.encounters.visible.map(m => m.slug)).toContain("b2-the_bloat");
    });

    it("roll when rag_man dies. (1)", async () => {
        const card = game.obtainCard("b2-rag_man") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        game.decks.monster.addTopPosition(card);
        game.actions.declareAttack(player1);
        game.actions.declareAttackOnEntity(player1, "topDeck", 0);
        const monster = game.monsters[0]!;
        
        game.entityHandler.kill(monster, monster, {card: card, visualEffectBox: undefined});
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve death effect 
        expect(game.stack.size).toBe(1);
        const dice = game.stack._stack[0] as DiceRoll;
        expect(dice).toBeInstanceOf(DiceRoll);
        dice.value = 1;
        await game.actions.resolveStack(); // resolve dice roll
        expect(game.stack.size).toBe(0);
        expect(game.decks["monster"]!.cards[0]!.slug).toBe("b2-rag_man");
        expect(game.currentPlayer.targetableSouls.length).toBe(0);
    });

    it("roll when rag_man dies. (6)", async () => {
        const card = game.obtainCard("b2-rag_man") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        game.decks.monster.addTopPosition(card);
        game.actions.declareAttack(player1);
        game.actions.declareAttackOnEntity(player1, "topDeck", 0);
        const monster = game.monsters[0]!;
        
        game.entityHandler.kill(monster, monster, {card: card, visualEffectBox: undefined});
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve death effect 
        expect(game.stack.size).toBe(1);
        const dice = game.stack._stack[0] as DiceRoll;
        expect(dice).toBeInstanceOf(DiceRoll);
        dice.value = 6;
        await game.actions.resolveStack(); // resolve dice roll
        expect(game.stack.size).toBe(0);
        expect(game.decks["monster"]!.cards[0]!.slug).toBe("b2-rag_man");
        expect(game.currentPlayer.targetableSouls.length).toBe(0);
    });

    it("roll when rag_man dies. (4)", async () => {
        const card = game.obtainCard("b2-rag_man") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        game.encounters.forceSetMonsterAtSlot(0, card);
        const monster = game.monsters[0]!;
        
        game.entityHandler.kill(monster, monster, {card: card, visualEffectBox: undefined});
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve death effect 
        expect(game.stack.size).toBe(1);
        const dice = game.stack._stack[0] as DiceRoll;
        expect(dice).toBeInstanceOf(DiceRoll);
        dice.value = 4;
        await game.actions.resolveStack(); // resolve dice roll
        expect(game.stack.size).toBe(0);
        expect(game.decks["monster"]!.cards[0]!.slug).not.toBe("b2-rag_man");
        expect(game.currentPlayer.targetableSouls.length).toBe(1);
        expect(game.decks.monster.discard.includes(card)).toBe(false);
    });

    it("rag_man's roll cancelled by cursed_moms_hand: it is gained as a soul", async () => {
        const card = game.obtainCard("b2-rag_man") as MonsterCard;
        game.encounters.forceSetMonsterAtSlot(0, card);
        game.encounters.forceSetMonsterAtSlot(1, game.obtainCard("b2-cursed_moms_hand") as MonsterCard);
        const monster = game.monsters[0]!;

        game.entityHandler.kill(monster, monster, {card: card, visualEffectBox: undefined});
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve death effect
        expect(game.stack._stack[0]).toBeInstanceOf(DiceRoll);
        game.rollDice(player1, player1.character!).value = 6; // the active player rolls a 6, above it
        await game.actions.resolveStack();
        for (let i = 0; i < 6 && game.stack.size > 0; i++)
            await game.actions.resolveStack(); // Cursed Mom's Hand cancels Rag Man's roll and ends the turn
        expect(player1.souls).toContain(card);
    });

    it("discard killer hand when sloth dies. (p1)", async () => {
        const card = game.obtainCard("b2-sloth") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        game.encounters.forceSetMonsterAtSlot(0, card);
        game.loot( player1, 4); // give some loot cards to player1
        game.loot( player2, 4); // give some loot cards to player2
        const monster = game.monsters[0]!;
        
        game.entityHandler.kill(player1, monster, {card: card, visualEffectBox: undefined});
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve death effect 
        
        expect(game.stack.size).toBe(0);
        expect(player1.hand.length).toBe(0);
        expect(player2.hand.length).toBeGreaterThanOrEqual(4);
    });

    it("discard killer hand when sloth dies. (p2)", async () => {
        const card = game.obtainCard("b2-sloth") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        game.encounters.forceSetMonsterAtSlot(0, card);
        game.loot( player1, 4); // give some loot cards to player1
        game.loot( player2, 4); // give some loot cards to player2
        const monster = game.monsters[0]!;
        
        game.entityHandler.kill(player2, monster, {card: card, visualEffectBox: undefined});
        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve death effect 
        
        expect(game.stack.size).toBe(0);
        expect(player2.hand.length).toBe(0);
        expect(player1.hand.length).toBeGreaterThanOrEqual(4);
    });

    it("double rewards when dinga dies on attack roll of 6. (p2)", async () => {
        const card = game.obtainCard("b2-dinga") as MonsterCard;
        expect(card).toBeInstanceOf(MonsterCard);
        game.encounters.forceSetMonsterAtSlot(0, card);
        const monster = game.monsters[0]!;
        
        let currentcoins = player1.coins;
        game.entityHandler.addAttack(player1, 100); // ensure kill
        game.actions.declareAttack(player1);
        await game.actions.declareAttackOnEntity(player1, monster);
        game.actions.attackRoll(player1); // ensure hit
        expect(game.stack._stack.length).toBe(1);
        const roll = game.stack._stack[0] as DiceRoll;
        roll.value = 6;
        await game.actions.resolveStack(); // resolve dice
        await game.actions.resolveStack(); // resolve damage

        await game.actions.resolveStack(); // resolve death
        await game.actions.resolveStack(); // resolve effect
        await game.actions.resolveStack(); // resolve coin gain
        expect(player1.coins).toBeGreaterThan(currentcoins);
        currentcoins = player1.coins;
        await game.actions.resolveStack(); // resolve coin gain
        
        expect(game.stack.size).toBe(0);
        expect(player1.coins).toBeGreaterThan(currentcoins);
    });
});