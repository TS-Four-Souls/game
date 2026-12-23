import type { Card, ItemCard, LootCard } from "@/models/cards";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "../../models/entities/player";
import { Game } from "../../models/game";
import { setupTestGame } from "../testHelpers";
import { AttackRollData } from "@/models/stackElement";


describe("Requiem Loots ", () => {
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

    it("magic_marker (loot card)", async () => {
        const bs = game.obtainCard("b2-two_cents") as LootCard;
        game.cardHandler.addCardToHand(player1, bs);
        let loot = game.obtainCard("r-magic_marker") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.actions.playCard(player1, 0, []);
        game.actions.playCard(player1, 0, [game.stack.peek()!]);
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player1.coins).toBe(1);
    });

    // Prod report: Magic Marker on The Empress being played, to make "+1 to dice rolls" +2, still gave +1 to dice rolls.
    for (const [changed, occurrence, atkGain, diceGain] of [["dice rolls", 1, 1, 2], ["[ATK]", 0, 2, 1]] as const) {
        it(`magic_marker on b2-iii_the_empress being played: its ${changed} number made 2 gives +${atkGain} [ATK] and +${diceGain} to dice rolls`, async () => {
            const empress = game.obtainCard("b2-iii_the_empress") as LootCard; // "They gain +1 [ATK] and +1 to dice rolls till end of turn."
            const marker = game.obtainCard("r-magic_marker") as LootCard;
            game.cardHandler.addCardToHand(player1, empress);
            game.cardHandler.addCardToHand(player1, marker);
            player1.remainingLootPlay = 2;
            game.select = async (_p: Player, _min: number, _max: number, options: any[]) => {
                const choice = typeof options[0] === "number" ? 2 : options.find((o: any) => o.occurrenceIndex === occurrence);
                return { selected: [choice], remaining: options.filter(o => o !== choice) };
            };
            const [atk, dice] = [game.entityHandler.getAttack(player1), player1.diceModifier];
            game.actions.playCard(player1, player1.hand.cards.indexOf(empress), [player1]);
            game.actions.playCard(player1, player1.hand.cards.indexOf(marker), [game.stack.peek()!]);
            await game.resolveEntireStack();
            expect(empress.effectOutcomes[0]).toBe(occurrence === 1
                ? "Choose a player.\nThey gain +1 [ATK] and +2 to dice rolls till end of turn."
                : "Choose a player.\nThey gain +2 [ATK] and +1 to dice rolls till end of turn.");
            expect([game.entityHandler.getAttack(player1) - atk, player1.diceModifier - dice]).toEqual([atkGain, diceGain]);
        });
    }

    it("magic_marker (item card)", async () => {
        let loot = game.obtainCard("r-magic_marker") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        const bs = game.obtainCard("b2-brimstone") as ItemCard;
        game.cardHandler.addInPlay(player1, bs);
        game.actions.playCard(player1, 0, [bs]);
        await game.actions.resolveStack();
        expect(game.entityHandler.getAttack(player1)).toBe(3);
        await game.endTurn();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(game.entityHandler.getAttack(player1)).toBe(2);
    });

    it("rib_of_greed", async () => {
        let loot = game.obtainCard("r-rib_of_greed") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.actions.playCard(player1, 0, []);
        await game.actions.resolveStack();
        player1.inPlay[1]?.setEternal(true);
        game.gainCoins(player1, 5, loot);
        game.loot(player1, 2);
        game.entityHandler.kill(player1, player1, {card: loot, visualEffectBox: undefined});
        await game.actions.resolveStack();
        expect(player1.coins).toBe(5);
        expect(player1.hand.length).toBe(2);
        expect(player1.isDead).toBe(true);
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.endTurn();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        game.gainCoins(player1, 7, ("debug"));
        game.actions.declarePurchase(player1);
        game.actions.purchase(player1, "top");
        expect(player1.coins).toBe(2);
        game.loot(player1, 15);
        await game.endTurn();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player1.hand.length).toBe(10);
    });

    it("golden_trinket", async () => {
        let loot = game.obtainCard("r-golden_trinket") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.gainTreasure(player1, 1);
        const treas = player1.inPlay[1]!;
        game.actions.playCard(player1, 0, []);
        game.select = async (player: Player, min: number, max: number, Options: any[]) => { //monster 0
            if(Options.includes(treas))
                return {selected: [treas], remaining: []};
            return {selected: [Options[0]], remaining: []};
        }
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(treas.counters.value("golden")).toBe(1);
        expect((loot.tags.copiedCards as ItemCard[]).map((c) => c.slug).includes(treas.slug)).toBe(true);
        game.random = () => 0.01;
        const roll = game.rollDice(player1, new AttackRollData(0, 1, 0, 1, 1, player1));
        expect(game.actions.canActivate(loot, player1)).toBe(true);
        await game.activateItem(player1, loot, [loot.tags.copiedCards[0], roll]);
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(roll.value).toBe(2);
    });

    describe("golden trinket: items with gold counters controlled by another player", () => {
        // "This has the abilities of other items with gold counters on them": any item in play, whoever controls it.
        async function playTrinket(): Promise<LootCard> {
            const loot = game.obtainCard("r-golden_trinket") as LootCard;
            game.cardHandler.addCardToHand(player1, loot);
            game.actions.playCard(player1, player1.hand.cards.indexOf(loot), []);
            await game.resolveEntireStack();
            expect(player1.inPlay).toContain(loot);
            return loot;
        }
        function inPlay(player: Player, slug: string): ItemCard {
            const card = game.obtainCard(slug) as ItemCard;
            game.cardHandler.addInPlay(player, card);
            return card;
        }
        const copies = (loot: LootCard): string[] => ((loot.tags.copiedCards ?? []) as ItemCard[]).map(c => c.slug);

        // Found with the round-trip fuzz: "destroy this" in a copied ability destroyed the copy (an object that isn't in
        // play), so the death was prevented for free and Golden Trinket kept a copy without abilities.
        it("a copied \"destroy this\" (1-Up) destroys Golden Trinket itself", async () => {
            const oneUp = inPlay(player2, "fsp2-1_up");
            game.cardHandler.addToCounter(player2, oneUp, "golden", 1);
            const loot = await playTrinket();
            expect(copies(loot)).toContain("fsp2-1_up");
            expect(game.currentPlayer).toBe(player1);
            game.entityHandler.kill(player1, player1, { card: player1.character, visualEffectBox: undefined });
            for (let i = 0; i < 6 && !game.stack.isEmpty(); i++)
                await game.actions.resolveStack();
            expect(player1.isDead).toBe(false); // prevented by the copied 1-Up
            expect(player1.inPlay).not.toContain(loot); // ... which destroyed Golden Trinket
            expect(player2.inPlay).toContain(oneUp);
            // The copy is no card: it never goes to a discard pile.
            const discarded = [...game.decks.treasure.discard, ...game.decks.loot.discard].filter(c => c.slug === "fsp2-1_up");
            expect(discarded).toEqual([]);
        });

        it("a copied \"destroy this. If you do, ...\" (1-Up) does nothing when Golden Trinket can't be destroyed (eternal)", async () => {
            const oneUp = inPlay(player2, "fsp2-1_up");
            game.cardHandler.addToCounter(player2, oneUp, "golden", 1);
            const loot = await playTrinket();
            loot.setEternal(true); // e.g. "each item they control gains eternal till end of turn"
            game.entityHandler.kill(player1, player1, { card: player1.character, visualEffectBox: undefined });
            await game.actions.resolveStack(); // the death
            expect(player1.isDead).toBe(true); // not prevented: Golden Trinket wasn't destroyed
            expect(player1.inPlay).toContain(loot);
            expect(copies(loot)).toEqual(["fsp2-1_up"]); // the copied ability stays, still subscribed
            const wouldDeath = (game.emitter as unknown as { listeners: Map<string, unknown[]> }).listeners.get("on:death:would-death") ?? [];
            expect(wouldDeath.length).toBe(2); // 1-Up's and Golden Trinket's
        });

        // "It becomes a soul" in a copied ability is the card that has it: the copy itself has no controller.
        it("copying Ultra Flesh Kid, it becomes a soul itself with 12+ counters at the end of its controller's turn", async () => {
            const ufk = inPlay(player2, "r-ultra_flesh_kid");
            game.cardHandler.addToCounter(player2, ufk, "golden", 1);
            const loot = await playTrinket();
            expect(copies(loot)).toContain("r-ultra_flesh_kid");
            const copy = (loot.tags.copiedCards as ItemCard[]).find(c => c.slug === "r-ultra_flesh_kid")!;
            game.cardHandler.addToCounter(player1, copy, "normal", 12);
            expect(loot.counters.value("normal")).toBe(12); // the copy's counters are on Golden Trinket
            await game.endTurn();
            await game.resolveEntireStack();
            expect(player1.inPlay).not.toContain(loot);
            expect(player1.souls).toContain(loot);
            expect(player2.inPlay).toContain(ufk); // the copied card is untouched
            expect(player2.souls.length).toBe(0);
        });

        it("copying The Chest, it becomes a soul itself instead of being destroyed", async () => {
            const chest = inPlay(player2, "b2-the_chest");
            game.cardHandler.addToCounter(player2, chest, "golden", 1);
            const loot = await playTrinket();
            expect(copies(loot)).toContain("b2-the_chest");
            game.cardHandler.destroyCardsOrSouls([loot]);
            await game.resolveEntireStack();
            expect(player1.inPlay).not.toContain(loot);
            expect(player1.souls).toContain(loot);
            expect(game.decks.loot.discard).not.toContain(loot);
            expect(player2.inPlay).toContain(chest);
        });

        it("copying Smart Fly, it may be recharged itself when its controller takes damage", async () => {
            const fly = inPlay(player2, "fsp2-smart_fly");
            game.cardHandler.addToCounter(player2, fly, "golden", 1);
            const loot = await playTrinket();
            expect(copies(loot)).toContain("fsp2-smart_fly");
            loot.charged = false;
            game.select = (async (_p: Player, _min: number, _max: number, options: unknown[]) => ({ selected: options.slice(0, 1), remaining: [] })) as never;
            game.entityHandler.dealDamage(player2, player1, { card: player2.character, visualEffectBox: undefined }, 1);
            await game.resolveEntireStack();
            expect(loot.charged).toBe(true);
        });

        it("copying Sack of Pennies, it may be recharged itself when a player rolls a 1", async () => {
            const sack = inPlay(player2, "b2-sack_of_pennies");
            game.cardHandler.addToCounter(player2, sack, "golden", 1);
            const loot = await playTrinket();
            expect(copies(loot)).toContain("b2-sack_of_pennies");
            loot.charged = false;
            sack.charged = false;
            game.select = (async (_p: Player, _min: number, _max: number, options: unknown[]) => ({ selected: options.slice(0, 1), remaining: [] })) as never;
            game.random = () => 0.01;
            game.rollDice(player1, player1.character);
            await game.resolveEntireStack();
            expect(loot.charged).toBe(true);
            expect(sack.charged).toBe(true);
        });

        it("copies an opponent's item that already has a gold counter", async () => {
            const brimstone = inPlay(player2, "b2-brimstone"); // +1 [ATK]
            game.cardHandler.addToCounter(player2, brimstone, "golden", 1);
            const atk = player1.attackPoints;
            const loot = await playTrinket();
            expect(copies(loot)).toContain("b2-brimstone");
            expect(player1.attackPoints).toBe(atk + 1);
        });

        // Found with the round-trip fuzz: both leave play before either comes back, and this came back first: the item
        // wasn't in play then, and coming back didn't change its counter, so it wasn't copied any more.
        it("still copies an item with a gold counter it is swapped with (Decoy), and after swapping back", async () => {
            const brimstone = inPlay(player2, "b2-brimstone"); // +1 [ATK]
            game.cardHandler.addToCounter(player2, brimstone, "golden", 1);
            const loot = await playTrinket();
            expect(copies(loot)).toEqual(["b2-brimstone"]);
            game.cardHandler.swapItems(brimstone, loot); // this comes back first
            expect(player2.inPlay).toContain(loot);
            expect(copies(loot)).toEqual(["b2-brimstone"]);
            game.cardHandler.swapItems(brimstone, loot); // this comes back first
            expect(player1.inPlay).toContain(loot);
            expect(copies(loot)).toEqual(["b2-brimstone"]);
        });

        it("copies an opponent's item when it gets a gold counter, and stops when it loses it", async () => {
            const loot = await playTrinket();
            const brimstone = inPlay(player2, "b2-brimstone");
            const atk = player1.attackPoints;
            game.cardHandler.addToCounter(player2, brimstone, "golden", 1);
            expect(copies(loot)).toContain("b2-brimstone");
            expect(player1.attackPoints).toBe(atk + 1);
            game.cardHandler.addToCounter(player2, brimstone, "golden", -1);
            expect(copies(loot)).not.toContain("b2-brimstone");
            expect(player1.attackPoints).toBe(atk);
        });

        // Found with the round-trip fuzz: the copy was made from the printed card, so a loot card that became an item
        // ("This becomes an item with ...") gave its loot ability, not the item's.
        it("has the abilities an item has now: a pill that became an item", async () => {
            const pills = game.obtainCard("box-pills_2") as LootCard; // 5-6: an item with "Prevent the first 1 damage you would take each turn."
            game.cardHandler.addCardToHand(player1, pills);
            game.random = () => 0.9;
            game.actions.playCard(player1, player1.hand.cards.indexOf(pills), []);
            await game.resolveEntireStack();
            expect(player1.inPlay).toContain(pills);
            const loot = await playTrinket();
            game.cardHandler.addToCounter(player1, pills, "golden", 1 - pills.counters.value("golden"));
            expect(((loot.tags.copiedCards ?? []) as ItemCard[]).map(c => c.effectOutcomes[0])).toContain("Prevent the first 1 damage you would take each turn.");
            player1.heal("full");
            game.entityHandler.dealDamage(player2, player1, { card: player2.character, visualEffectBox: undefined }, 2);
            await game.resolveEntireStack();
            expect(player1.currentHealthPoints).toBe(player1.healthPoints); // 1 prevented by the pill, 1 by Golden Trinket
        });

        it("has the abilities an item has now: a [Tap Effect] number changed by Magic Marker", async () => {
            const sack = inPlay(player1, "b2-sack_of_pennies"); // "[Tap Effect] Gain 1¢."
            const marker = game.obtainCard("r-magic_marker") as LootCard;
            game.cardHandler.addCardToHand(player1, marker);
            game.select = async (_p: Player, _min: number, _max: number, options: any[]) => {
                const choice = typeof options[0] === "number" ? 2 : options[0];
                return { selected: [choice], remaining: options.filter(o => o !== choice) };
            };
            game.actions.playCard(player1, player1.hand.cards.indexOf(marker), [sack]);
            await game.resolveEntireStack();
            expect(sack.effectOutcomes[0]).toContain("Gain 2¢");
            const loot = await playTrinket();
            game.cardHandler.addToCounter(player1, sack, "golden", 1 - sack.counters.value("golden"));
            const copy = ((loot.tags.copiedCards ?? []) as ItemCard[]).find(c => c.slug === "b2-sack_of_pennies");
            expect(copy?.effectOutcomes[0]).toContain("Gain 2¢");
            const coins = player1.coins;
            await game.activateItem(player1, loot, [copy]);
            await game.resolveEntireStack();
            expect(player1.coins).toBe(coins + 2);
        });

        it("keeps copying an item with a gold counter that changes control, and stops when it leaves play", async () => {
            const loot = await playTrinket();
            const brimstone = inPlay(player1, "b2-brimstone");
            game.cardHandler.addToCounter(player1, brimstone, "golden", 1);
            expect(copies(loot)).toContain("b2-brimstone");
            game.cardHandler.stealItemAnywhere(player2, brimstone);
            expect(copies(loot)).toContain("b2-brimstone");
            game.cardHandler.destroyCardsOrSouls([brimstone]);
            expect(copies(loot)).not.toContain("b2-brimstone");
        });
    });

    it("golden trinket: a granted ability on the stack still resolves after Golden Trinket left play", async () => {
        // Rulebook (Abilities): an ability on the stack still takes effect if its source leaves play before it resolves.
        const loot = game.obtainCard("r-golden_trinket") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        const sack = game.obtainCard("b2-sack_of_pennies") as ItemCard; // "[Tap Effect] Gain 1¢."
        game.cardHandler.addInPlay(player1, sack);
        game.actions.playCard(player1, player1.hand.cards.indexOf(loot), []);
        game.select = async (player: Player, min: number, max: number, Options: any[]) => {
            if(Options.includes(sack))
                return {selected: [sack], remaining: []};
            return {selected: [Options[0]], remaining: []};
        }
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(sack.counters.value("golden")).toBe(1);
        const coins = player1.coins;

        await game.activateItem(player1, loot, [loot.tags.copiedCards[0]]);
        game.cardHandler.destroyCardsOrSouls([loot]); // in response, Golden Trinket leaves play
        expect(player1.inPlay).not.toContain(loot);
        await game.resolveEntireStack();

        expect(player1.coins).toBe(coins + 1);
    });

    it("golden trinket trigger all its tap effect at once", async () => {
        let loot = game.obtainCard("r-golden_trinket") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        let card = game.obtainCard("fsp2-rainbow_baby") as ItemCard;
        game.cardHandler.addInPlay(player1, card);
        let card2 = game.obtainCard("b2-book_of_sin") as ItemCard;
        game.cardHandler.addInPlay(player1, card2);
        const treas = player1.inPlay[1]!;
        game.actions.playCard(player1, 0, []);
        game.select = async (player: Player, min: number, max: number, Options: any[]) => { //monster 0
            if(Options.includes(treas))
                return {selected: [treas], remaining: []};
            return {selected: [Options[0]], remaining: []};
        }
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(treas.counters.value("golden")).toBe(1);
        expect((loot.tags.copiedCards as ItemCard[]).map((c) => c.slug).includes(treas.slug)).toBe(true);
        game.cardHandler.addToCounter(player1, card2, "golden", 1);
        expect(game.stack.isEmpty()).toBe(true);
        expect((loot.tags.copiedCards as ItemCard[]).map((c) => c.slug).includes(card2.slug)).toBe(true);

        game.random = () => 0.01;
        expect(game.actions.canActivate(loot, player1)).toBe(true);
        await game.activateItem(player1, loot, [loot.tags.copiedCards[0]]);
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(game.stack.isEmpty()).toBe(true);
        expect(player1.coins).toBe(1);
        expect(player1.hand.length).toBe(1);
        expect(player2.hand.length).toBe(1);
    });

    it("golden trinket instant copy passive effect, and remove it when copied card is removed", async () => {
        let loot = game.obtainCard("r-golden_trinket") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        let card = game.obtainCard("fsp2-rainbow_baby") as ItemCard;
        game.cardHandler.addInPlay(player1, card);
        let card2 = game.obtainCard("fsp2-abaddon") as ItemCard;
        game.cardHandler.addInPlay(player1, card2);
        const treas = player1.inPlay[1]!;
        game.actions.playCard(player1, 0, []);
        game.select = async (player: Player, min: number, max: number, Options: any[]) => { //monster 0
            if(Options.includes(treas))
                return {selected: [treas], remaining: []};
            return {selected: [Options[0]], remaining: []};
        }
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(treas.counters.value("golden")).toBe(1);
        expect((loot.tags.copiedCards as ItemCard[]).map((c) => c.slug).includes(treas.slug)).toBe(true);
        expect(game.entityHandler.getAttack(player1)).toBe(4);
        game.cardHandler.addToCounter(player1, card2, "golden", 1);
        expect(game.stack.isEmpty()).toBe(true);
        expect(game.entityHandler.getAttack(player1)).toBe(7);
        game.cardHandler.destroyCardsOrSouls([card2]);
        // game.cardHandler.addToCounter(player1, card2, "golden", -1);
        expect(game.stack.isEmpty()).toBe(true);
        expect(game.entityHandler.getAttack(player1)).toBe(1);
    });

    it("removing a card with golden counter remove corresponding abilities in golden trinket (passive and active)", async () => {
        let loot = game.obtainCard("r-golden_trinket") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        let card = game.obtainCard("fsp2-rainbow_baby") as ItemCard;
        game.cardHandler.addInPlay(player1, card);
        const treas = player1.inPlay[1]!;
        game.actions.playCard(player1, 0, []);
        game.select = async (player: Player, min: number, max: number, Options: any[]) => { //monster 0
            if(Options.includes(treas))
                return {selected: [treas], remaining: []};
            return {selected: [Options[0]], remaining: []};
        }
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(treas.counters.value("golden")).toBe(1);
        expect((loot.tags.copiedCards as ItemCard[]).map((c) => c.slug).includes(treas.slug)).toBe(true);
        expect(game.stack.isEmpty()).toBe(true);
        expect(treas.counters.value("golden")).toBe(1);
        game.cardHandler.destroyCardsOrSouls([treas]);
        await game.actions.resolveStack();
        expect(game.stack.isEmpty()).toBe(true);
        expect(game.actions.canActivate(loot, player1)).not.toBe(true);
    });

    it("golden_trinket: it gets last entity from copied cards", async () => {
        let loot = game.obtainCard("r-golden_trinket") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        let card = game.obtainCard("r-punching_bag") as ItemCard;
        game.cardHandler.addInPlay(player1, card);

        const treas = player1.inPlay[1]!;
        game.actions.playCard(player1, 0, []);
        game.select = async (player: Player, min: number, max: number, Options: any[]) => { //monster 0
            if(Options.includes(treas))
                return {selected: [treas], remaining: []};
            return {selected: [Options[0]], remaining: []};
        }
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(treas.counters.value("golden")).toBe(1);
        expect(loot.entity).not.toBe(undefined);
    });

    it("golden_trinket: it gets counters from copied cards", async () => {
        let loot = game.obtainCard("r-golden_trinket") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        let card = game.obtainCard("b2-the_dead_cat") as ItemCard;
        game.cardHandler.addInPlay(player1, card);

        const treas = player1.inPlay[1]!;
        game.actions.playCard(player1, 0, []);
        game.select = async (player: Player, min: number, max: number, Options: any[]) => { //monster 0
            if(Options.includes(treas))
                return {selected: [treas], remaining: []};
            return {selected: [Options[0]], remaining: []};
        }
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(treas.counters.value("golden")).toBe(1);
        expect(loot.counters.getCounter("normal").value).toBe(9);
    });
    // Found with the round-trip fuzz: it kept the abilities an item with a gold counter had as they were copied
    // (Undefined while a copy of a shop item), not those it has now.
    it("golden_trinket: follows the abilities of an item with a gold counter that becomes a copy and back (Undefined)", async () => {
        const loot = game.obtainCard("r-golden_trinket") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        const undef = game.obtainCard("r-undefined") as ItemCard;
        game.cardHandler.addInPlay(player1, undef);
        game.select = async (player: Player, min: number, max: number, Options: any[]) => {
            if(Options.includes(undef))
                return {selected: [undef], remaining: []};
            // (No option: nothing chosen, e.g. "discard any number of loot cards" with an empty hand.)
            return {selected: Options.length > 0 ? [Options[0]] : [], remaining: []};
        };
        game.actions.playCard(player1, player1.hand.cards.indexOf(loot), []);
        await game.resolveEntireStack();
        expect(undef.counters.value("golden")).toBe(1);
        const copiedSlugs = (): string[] => ((loot.tags.copiedCards as ItemCard[] | undefined) ?? []).map(c => c.slug);
        expect(copiedSlugs()).toEqual(["r-undefined"]);
        // A known shop item (a random one's abilities may need choices this test doesn't make).
        game.shop._deck.addTopPosition(game.obtainCard("b2-breakfast") as never);
        game.shop.discardTop(0);
        const shopItem = game.shop.itemsInShop[0]! as ItemCard;
        expect(shopItem.slug).toBe("b2-breakfast");
        await game.activateItem(player1, undef, [shopItem], "tap");
        await game.resolveEntireStack();
        expect(undef.slug).toBe(shopItem.slug);
        expect(copiedSlugs()).toEqual([shopItem.slug]);
        // The copy lasts till the start of player1's next turn.
        for (let i = 0; i < 4 && !(game.currentPlayer === player1 && undef.slug === "r-undefined"); i++) {
            await game.endTurn();
            await game.resolveEntireStack();
        }
        expect(undef.slug).toBe("r-undefined");
        expect(copiedSlugs()).toEqual(["r-undefined"]);
    });

    // Found with the invariant fuzz: copying an item with a gold counter that has this ability (another Golden Trinket)
    // made a copy whose ability copied that item again, endlessly (call stack exceeded).
    it("golden_trinket: copying another Golden Trinket with a gold counter doesn't copy endlessly", async () => {
        const first = game.obtainCard("r-golden_trinket") as LootCard;
        const second = game.cardHandler.copyCard(first) as LootCard; // one in the test decks
        const item = game.obtainCard("b2-the_dead_cat") as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        game.cardHandler.addCardToHand(player1, first);
        game.cardHandler.addCardToHand(player1, second);
        game.select = async (player: Player, min: number, max: number, Options: any[]) => {
            if(Options.includes(item))
                return {selected: [item], remaining: []};
            return {selected: [Options[0]], remaining: []};
        };
        game.actions.playCard(player1, player1.hand.cards.indexOf(first), []);
        await game.resolveEntireStack();
        expect(item.counters.value("golden")).toBe(1);
        game.cardHandler.addToCounter(player1, first, "golden", 1);
        await game.resolveEntireStack();
        expect(first.counters.value("golden")).toBe(1);
        game.actions.playCard(player1, player1.hand.cards.indexOf(second), []);
        await game.resolveEntireStack();
        const copiedSlugs = (c: Card): string[] => ((c.tags.copiedCards as ItemCard[] | undefined) ?? []).map(x => x.slug).sort();
        // Each has the abilities of the other items with gold counters, once.
        expect(copiedSlugs(second)).toEqual(["b2-the_dead_cat", "r-golden_trinket"]);
        expect(copiedSlugs(first)).toEqual(["b2-the_dead_cat"]);
    });

    // Found with the round-trip fuzz: its gained abilities were made again for the new controller, and the copies
    // started with their counters again (a level back to its start, The Dead Cat back to 9).
    it("golden_trinket: the copies keep their counters when it changes control", async () => {
        const loot = game.obtainCard("r-golden_trinket") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        const card = game.obtainCard("b2-the_dead_cat") as ItemCard;
        game.cardHandler.addInPlay(player1, card);
        const treas = player1.inPlay[1]!;
        game.actions.playCard(player1, 0, []);
        game.select = async (player: Player, min: number, max: number, Options: any[]) => {
            if(Options.includes(treas))
                return {selected: [treas], remaining: []};
            return {selected: [Options[0]], remaining: []};
        }
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(loot.counters.value("normal")).toBe(9);
        const copied = (loot.tags.copiedCards as ItemCard[])[0]!;
        game.cardHandler.addToCounter(player1, copied, "normal", -3);
        expect(loot.counters.value("normal")).toBe(6);
        game.cardHandler.stealItemAnywhere(player2, loot as unknown as ItemCard);
        game.cardHandler.stealItemAnywhere(player1, loot as unknown as ItemCard);
        await game.resolveEntireStack();
        expect(loot.counters.value("normal")).toBe(6);
        expect(((loot.tags.copiedCards as ItemCard[])[0]!).counters.value("normal")).toBe(6);
        // Leaving play ends the gains: entering play again, they start again.
        game.cardHandler.removeInPlay(player1, loot as unknown as ItemCard);
        game.cardHandler.addInPlay(player1, loot as unknown as ItemCard);
        await game.resolveEntireStack();
        expect(((loot.tags.copiedCards as ItemCard[])[0]!).counters.value("normal")).toBe(9);
    });
// For now we assume card apply their when enter play effects when being copied.
//     it("golden_trinket: it gets counters from dead cat only when added in play", async () => {
//         let loot = game.obtainCard("r-golden_trinket") as LootCard;
//         game.cardHandler.addCardToHand(player1, loot);
//         let card2 = game.obtainCard("fsp2-abaddon") as ItemCard;
//         game.cardHandler.addInPlay(player1, card2);
//         let card = game.obtainCard("b2-the_dead_cat") as ItemCard;
//         game.cardHandler.addInPlay(player1, card);
//         const copy = game.cardHandler.copyCard(loot) as LootCard;
//         game.cardHandler.addCardToHand(player1, copy);

//         const treas = player1.inPlay[1]!;
//         game.actions.playCard(player1, 0, []);
//         game.select = async (player: Player, min: number, max: number, Options: any[]) => { //monster 0
//             if(Options.includes(treas))
//                 return {selected: [treas], remaining: []};
//             return {selected: [Options[0]], remaining: []};
//         }
//         await game.actions.resolveStack();
//         await game.actions.resolveStack();
//         expect(treas.counters.value("golden")).toBe(1);
//         expect(game.entityHandler.getAttack(player1)).toBe(7);

//         game.entityHandler.addLootPlay(player1, 1);
//         game.actions.playCard(player1, 0, []);
//         game.select = async (player: Player, min: number, max: number, Options: any[]) => { //monster 0
//             if(Options.includes(treas))
//                 return {selected: [card], remaining: []};
//             return {selected: [Options[0]], remaining: []};
//         }

//         await game.actions.resolveStack();
//         await game.actions.resolveStack();
//         expect(copy.counters.getCounter("normal").value).toBe(9);
//         expect(loot.counters.getCounter("normal").value).toBe(0);
//     });

    it("golden_trinket: is destroyed when an effect destroy a copied card", async () => {
        let loot = game.obtainCard("r-golden_trinket") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        let card = game.obtainCard("b2-pandoras_box") as ItemCard;
        game.cardHandler.addInPlay(player1, card);

        const treas = player1.inPlay[1]!;
        game.actions.playCard(player1, 0, []);
        game.select = async (player: Player, min: number, max: number, Options: any[]) => { //monster 0
            if(Options.includes(treas))
                return {selected: [treas], remaining: []};
            return {selected: [Options[0]], remaining: []};
        }
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(treas.counters.value("golden")).toBe(1);
        game.random = () => 0.999;
        await game.activateItem(player1, loot, [loot.tags.copiedCards[0]]);
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(game.stack.isEmpty()).toBe(true);
        expect(player1.souls.includes(card));
        expect(player1.totalSouls).toBe(1);
        expect(player1.inPlay.includes(loot)).toBe(false);
        expect(player1.inPlay.length).toBe(2);
    });

    it("pills_2 3", async () => {
        let loot = game.obtainCard("r-pills_2") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        let idx = 0;
        const tab = [0.01, 0.5, 0.9];
        game.random = () => tab[idx++%tab.length]!;
        game.actions.playCard(player1, 0, []);
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(game.stack.isEmpty()).toBe(true);
        expect(game.entityHandler.getAttack(player1)).toBe(2);
        expect(player1.healthPoints).toBe(3);
        expect(player1.currentHealthPoints).toBe(2);
    });
    
    it("pills_2 2", async () => {
        let loot = game.obtainCard("r-pills_2") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.random = () => 0.5;
        game.actions.playCard(player1, 0, []);
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(game.stack.isEmpty()).toBe(true);
        expect(player1.currentHealthPoints).toBe(5);
    });

    it("pills_2 1", async () => {
        let loot = game.obtainCard("r-pills_2") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.random = () => 0.01;
        game.actions.playCard(player1, 0, []);
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(game.stack.isEmpty()).toBe(true);
        expect(game.entityHandler.getAttack(player1)).toBe(4);
    });

    it("tick", async () => {
        let loot = game.obtainCard("r-tick") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.actions.playCard(player1, 0, []);
        player1.receiveDamage(1);
        expect(player1.currentHealthPoints).toBe(1);
        await game.actions.resolveStack();
        game.entityHandler.kill(player1, game.monsters[0]!, {card: loot, visualEffectBox: undefined});
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(game.stack.isEmpty()).toBe(true);
        expect(player1.currentHealthPoints).toBe(2);
        expect(player1.attackThisTurn).toBe(2);
    });

    it("sticky_nickel", async () => {
        let loot = game.obtainCard("r-sticky_nickel") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.random = () => 0.01;
        game.actions.playCard(player1, 0, []);
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player2.hand.cards.includes(loot)).toBe(true);
        expect(player1.hand.length).toBe(0);
        expect(game.decks.loot.discard.length).toBe(0);
        game.entityHandler.addLootPlay(player2, 1);
        game.random = () => 0.9;
        game.actions.playCard(player2, 0, []);
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player1.hand.length).toBe(0);
        expect(player2.hand.length).toBe(0);
        expect(player2.coins).toBe(5);
        expect(game.decks.loot.discard.length).toBe(1);
    });

    it("sticky_nickel put back into its player's hand before its roll resolves (Hallowed Ground): it isn't given", async () => {
        const loot = game.obtainCard("r-sticky_nickel") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.random = () => 0.01;
        game.actions.playCard(player1, 0, []);
        await game.actions.resolveStack(); // the roll is on the stack, the card in the discard
        expect(game.decks.loot.getFromDiscard(loot)).toBe(true);
        game.cardHandler.addCardToHand(player1, loot);
        await game.actions.resolveStack();
        expect(player1.hand.cards).toEqual([loot]);
        expect(player2.hand.cards).not.toContain(loot);
    });

    it("pills 2", async () => {
        let loot = game.obtainCard("r-pills") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.random = () => 0.5;
        game.actions.playCard(player1, 0, []);
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(game.stack.isEmpty()).toBe(true);
        expect(player1.hand.length).toBe(2);
    });


    it("pills", async () => {
        let loot = game.obtainCard("r-pills") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.random = () => 0.01;
        const topLoots = game.decks.loot.cards.slice(0, 3).map(c => c.slug);
        game.actions.playCard(player1, 0, []);
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(game.stack.isEmpty()).toBe(true);
        expect(player1.hand.length).toBe(0);
        expect(game.decks.loot.cards.slice(0, 3).map(c => c.slug)).toEqual(topLoots);
    });

    it("lucky_toe", async () => {
        let loot = game.obtainCard("r-lucky_toe") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.actions.playCard(player1, 0, []);
        await game.actions.resolveStack();
        game.loot(player1, 1);
        expect(player1.hand.length).toBe(2);
        game.entityHandler.entityRewards(game.monsters[1]!);
        expect(player1.hand.length).toBe(4);
        await game.endTurn();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.endTurn();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player1.hand.length).toBe(5);
    });

    it("hagalaz", async () => {
        let loot = game.obtainCard("r-hagalaz") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.actions.playCard(player1, 0, [game.decks.room]);
        const room = game.rooms?.activeRooms[0]!;
        const mob = game.monsters[0]!.card.slug;
        // game.select = async (player: Player, min: number, max: number, Options: any[]) => { //monster 0
        //     return {selected: Options.toReversed().slice(0, max), remaining: []};
        // }
        await game.actions.resolveStack();
        expect(game.stack.isEmpty()).toBe(true);
        expect(mob).not.toBe(game.monsters[0]!.card.slug);
    });

    it("dads_note", async () => {
        game.encounters.discardTop(0);
        game.encounters.discardTop(0);
        game.encounters.discardTop(0);
        game.encounters.discardTop(0);
        let loot = game.obtainCard("r-dads_note") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        const mob1 = game.encounters._deck.discard[0]!;
        game.actions.playCard(player1, 0, [mob1]);
        await game.actions.resolveStack();
        expect(game.encounters._deck.discard.length).toBe(3);
        expect(game.encounters._deck.discard.includes(mob1)).toBe(false);
        expect(game.monsters[0]?.card.slug).toBe(mob1.slug);
    });

    it("bag_lunch", async () => {
        let loot = game.obtainCard("r-bag_lunch") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.actions.playCard(player1, 0, []);
        await game.actions.resolveStack();
        expect(loot.counters.value("normal")).toBe(0);
        game.cardHandler.destroyCardsOrSouls([player1.inPlay[1]!]);
        expect(player1.inPlay.length).toBe(2);
        expect(player1.inPlay[1]!.slug).toBe(loot.slug);
        expect(loot.counters.value("normal")).toBe(1);
        expect(player1.currentHealthPoints).toBe(3);
        expect(player1.healthPoints).toBe(3);
        game.cardHandler.addToCounter(player1, loot, "normal", -1);
        expect(player1.currentHealthPoints).toBe(2);
        expect(player1.healthPoints).toBe(2);
        game.cardHandler.addToCounter(player1, loot, "normal", 1);
        expect(player1.currentHealthPoints).toBe(3);
        expect(player1.healthPoints).toBe(3);
        game.cardHandler.destroyCardsOrSouls([player1.inPlay[1]!]);
        expect(player1.inPlay.length).toBe(1);
        expect(player1.currentHealthPoints).toBe(2);
        expect(player1.healthPoints).toBe(2);
    });

    it("emergency_contact", async () => {
        let loot = game.obtainCard("r-emergency_contact") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.actions.declareAttack(player1);
        const monster = game.monsters[0]!;
        game.actions.declareAttackOnEntity(player1, game.monsters[0]!);
        game.actions.playCard(player1, 0, [game.monsters[0]!]);
        await game.actions.resolveStack();
        expect(monster.isEngagedInCombat).toBe(false);
        expect(player1.isEngagedInCombat).toBe(false);
        expect(game.decks.monster.cards[game.decks.monster.cards.length - 1]!.slug).toBe(monster.card.slug);
        expect(game.monsters[0]!.card.slug).not.toBe(monster.card.slug);
    });

    it("broken_remote", async () => {
        let loot = game.obtainCard("r-broken_remote") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.actions.playCard(player1, 0, []);
        await game.actions.resolveStack();
        game.select = async (player: Player, min: number, max: number, Options: any[]) => { //monster 0
            await new Promise(resolve => setTimeout(resolve, 0));
            return {selected: [Options[0]], remaining: []};
        };
        await game.actions.resolveStack();
        const room = game.rooms?.activeRooms[0]!;

        game.cardHandler.recharge(player1.inPlay[0]!);
        await game.activateItem(player1, player1.inPlay[0]!as ItemCard);
        let mob = game.monsters[0]!;
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(mob.card.slug).not.toBe(game.monsters[0]!.card.slug);
        expect(game.rooms?.activeRooms[0]!.slug).toBe(room.slug);


        game.select = async (player: Player, min: number, max: number, Options: any[]) => { //monster 0
            await new Promise(resolve => setTimeout(resolve, 0));
            return {selected: [Options[Options.length - 1]], remaining: []};
        };
        game.cardHandler.recharge(player1.inPlay[0]!);
        await game.activateItem(player1, player1.inPlay[0]! as ItemCard);
        mob = game.monsters[0]!;
        await game.actions.resolveStack();
        expect(mob.card.slug).toBe(game.monsters[0]!.card.slug);
        expect(game.rooms?.activeRooms[0]!.slug).not.toBe(room.slug);
    });
    
    it("algiz", async () => {
        let loot = game.obtainCard("r-algiz") as LootCard;
        game.gainTreasure(player1, 5);
        game.cardHandler.addCardToHand(player1, loot);
        game.actions.playCard(player1, 0, [player1]);
        await game.actions.resolveStack();
        for(const item of player1.inPlay)
            expect(item.eternal).toBe(true);
        await game.endTurn();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        for(let i = 2; i < player1.inPlay.length; i++)
            expect(player1.inPlay[i]!.eternal).toBe(false);
    });
    
    // Found with the round-trip fuzz: the card leaving the discard (taken back) ran its cleaners, which ended the
    // "till end of turn": the items stayed eternal for good.
    it("algiz: the items lose eternal at the end of the turn even if the card left the discard meanwhile", async () => {
        const loot = game.obtainCard("r-algiz") as LootCard;
        game.gainTreasure(player1, 2);
        const items = player1.inPlay.filter(item => !item.eternal);
        expect(items.length).toBe(2);
        game.cardHandler.addCardToHand(player1, loot);
        game.actions.playCard(player1, 0, [player1]);
        await game.actions.resolveStack();
        for(const item of items)
            expect(item.eternal).toBe(true);
        loot.cleanup(); // as when it leaves the discard
        await game.endTurn();
        await game.resolveEntireStack();
        for(const item of items)
            expect(item.eternal).toBe(false);
    });

    // Found with the round-trip fuzz: abilities counting non-eternal items didn't check again when items gained eternal.
    it("algiz: Tony (\"while you control no other non-eternal items\") applies while the items are eternal", async () => {
        const tony = game.obtainCard("rwz-tony") as ItemCard;
        const other = game.obtainCard("b2-ipecac") as ItemCard;
        game.cardHandler.addInPlay(player1, tony);
        game.cardHandler.addInPlay(player1, other);
        await game.resolveEntireStack();
        const atk = player1.attackPoints;
        const loot = game.obtainCard("r-algiz") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.actions.playCard(player1, player1.hand.cards.indexOf(loot), [player1]);
        await game.actions.resolveStack();
        expect(other.eternal).toBe(true);
        expect(player1.attackPoints).toBe(atk + 1);
        await game.endTurn();
        await game.resolveEntireStack();
        expect(other.eternal).toBe(false);
        expect(player1.attackPoints).toBe(atk);
    });

    it("a_lucky_penny", async () => {
        let loot = game.obtainCard("r-a_lucky_penny") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.actions.playCard(player1, 0, []);
        await game.actions.resolveStack();
        expect(player1.coins).toBe(1);
        game.entityHandler.kill(player1, game.monsters[0]!, {card: loot, visualEffectBox: undefined});
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player1.coins).toBe(3);

        await game.endTurn();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack(); // resolve effect
        expect(player2.hand.length).toBe(1);
        game.entityHandler.kill(player1, game.monsters[1]!, {card: loot, visualEffectBox: undefined});
        await game.actions.resolveStack();
        expect(player2.hand.length).toBe(2);
    });
    
    it("wishbone", async () => {
        let loot = game.obtainCard("r-wishbone") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.actions.playCard(player1, 0, []);
        await game.actions.resolveStack();
        game.gainTreasure(player1, 1);
        game.cardHandler.destroyCardsOrSouls([player1.inPlay[2]!]);
        expect(player1.inPlay.length).toBe(2);
        game.cardHandler.destroyCardsOrSouls([player1.inPlay[1]!]);
        expect(player1.inPlay.length).toBe(2);
        expect(player1.inPlay[1]!.slug).not.toBe(loot.slug);
    });

    it("callus", async () => {
        let loot = game.obtainCard("r-callus") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.actions.playCard(player1, 0, []);
        await game.actions.resolveStack();
        game.entityHandler.dealDamage(player1, player1, {card: loot, visualEffectBox: undefined}, 1);
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(game.stack.isEmpty()).toBe(true);
        expect(player1.currentHealthPoints).toBe(2);

        game.actions.declareAttack(player1);
        game.actions.declareAttackOnEntity(player1, game.monsters[0]!);
        game.random = () => 0.01;
        game.actions.attackRoll(player1);
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(game.stack.isEmpty()).toBe(true);
        expect(player1.currentHealthPoints).toBe(1);
    });

    it("ace_of_diamonds", async () => {
        let loot = game.obtainCard("r-ace_of_diamonds") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.actions.playCard(player1, 0, []);
        await game.actions.resolveStack();
        expect(player1.coins).toBe(2);

        game.entityHandler.addLootPlay(player1, 1);
        // loot = game.obtainCard("r-ace_of_diamonds") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.loot(player1, 5);
        game.actions.playCard(player1, 0, []);
        await game.actions.resolveStack();
        expect(player1.coins).toBe(9);
    });

    it("two_of_spades", async () => {
        let loot = game.obtainCard("r-two_of_spades") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.loot(player1, 2);
        game.loot(player2, 3);
        game.actions.playCard(player1, 0, [player2]);
        await game.actions.resolveStack();
        expect(player1.hand.length).toBe(5);
    });
});



describe("Requiem Loots (3p games) ", () => {
    let game: Game;
    let player1: Player;
    let player2: Player;
    let player3: Player;
    
    beforeEach(async () => {
        const setup = await setupTestGame({
                        characters: ["fsp2-guppy", "b2-lilith", "b2-isaac"],
                        monsters: ["b2-fly", "b2-fatty"],
                        monsterDeck: ["b2-red_host", "b2-pooter","b2-cod_worm","b2-spider","b2-conjoined_fatty", "b2-dip","b2-leech","b2-gurdy"],
                        treasureDeck: ["b2-boomerang", "b2-guppys_head", "b2-blank_card", "b2-tech_x", "b2-the_battery", "b2-lucky_foot", "b2-mini_mush", "b2-spoon_bender"],
                        bonusSouls: [],
                        playerCount: 3,
                        rooms: true,
                    });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        player3 = setup.player3!;
        game.resetStack();
        game.resetCallbacks();
    });
    it("black_heart", async () => {
        let loot = game.obtainCard("r-black_heart") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.actions.playCard(player1, 0, [player2]);
        await game.actions.resolveStack();
        game.entityHandler.dealDamage(player1, player2, {card: loot, visualEffectBox: undefined}, 1);
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player2.currentHealthPoints).toBe(2);
        game.entityHandler.dealDamage(player1, player2, {card: loot, visualEffectBox: undefined}, 2);
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player2.currentHealthPoints).toBe(0);
        expect(player3.currentHealthPoints).toBe(0);
        expect(player1.currentHealthPoints).toBe(2);
    });

    // Rule 351: the "till end of turn" trigger of a resolved loot doesn't end when the card leaves the discard.
    it("black_heart: the death trigger still applies after the card left the discard", async () => {
        const loot = game.obtainCard("r-black_heart") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.actions.playCard(player1, 0, [player2]);
        await game.actions.resolveStack();
        loot.cleanup(); // as when it leaves the discard
        game.entityHandler.dealDamage(player1, player2, {card: loot, visualEffectBox: undefined}, 1);
        await game.resolveEntireStack();
        expect(player2.currentHealthPoints).toBe(2);
        game.entityHandler.dealDamage(player1, player2, {card: loot, visualEffectBox: undefined}, 2);
        await game.resolveEntireStack();
        expect(player2.currentHealthPoints).toBe(0);
        expect(player3.currentHealthPoints).toBe(0);
        expect(player1.currentHealthPoints).toBe(2);
    });

    it("black_heart 2", async () => {
        let loot = game.obtainCard("r-black_heart") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        game.actions.playCard(player1, 0, [player1]);
        await game.actions.resolveStack();
        game.entityHandler.dealDamage(player1, player1, {card: loot, visualEffectBox: undefined}, 3);
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        await game.actions.resolveStack();
        expect(player1.currentHealthPoints).toBe(0);
        expect(player2.currentHealthPoints).toBe(0);
        expect(player3.currentHealthPoints).toBe(0);
    });
});