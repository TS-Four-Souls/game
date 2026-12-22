import type { ItemCard, LootCard, MonsterCard } from "@/models/cards";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "@/models/entities/player";
import { Game } from "@/models/game";
import { setupTestGame } from "../testHelpers";

describe("active effects", () => {
    let game: Game;
    let player1: Player;
    let player2: Player;
    let player3: Player;

    beforeEach(async () => {
        const setup = await setupTestGame({
            characters: ["b2-isaac", "b2-cain", "b2-maggy"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-cod_worm", "b2-spider", "b2-gurdy"],
            treasureDeck: ["b2-boomerang", "b2-guppys_head", "b2-blank_card", "b2-tech_x", "b2-the_battery"],
            playerCount: 3,
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        player3 = setup.player3!;
        game.resetStack();
        game.resetCallbacks();
    });

    it("b2-xx_judgement: a player tied for most souls by value (one 2-soul card) is a legal target", async () => {
        const judgement = game.obtainCard("b2-xx_judgement") as LootCard;
        // player1: a single soul card worth 2 -> 2 souls. player2: two soul cards worth 1 -> 2 souls. Tied for most.
        const s1 = game.decks.loot.draw()!; s1.soul = 2; game.cardHandler.addSoul(player1, s1);
        const s2 = game.decks.loot.draw()!; s2.soul = 1; game.cardHandler.addSoul(player2, s2);
        const s3 = game.decks.loot.draw()!; s3.soul = 1; game.cardHandler.addSoul(player2, s3);
        expect(player1.totalSouls).toBe(2);
        expect(player2.totalSouls).toBe(2);
        expect(game.playersWithMostSouls.map(p => p.id)).toContain(player1.id);

        expect(judgement.getTargetSelectors()[0]!.selector(player2, judgement).map((p: Player) => p.id)).toContain(player1.id);
        game.cardHandler.addCardToHand(player2, judgement);
        // Player2 chooses player1 (tied for the most souls).
        let error: unknown = undefined;
        try {
            await game.actions.playCard(player2, player2.hand.length - 1, [player1]);
            await game.actions.resolveStack();
        } catch (e) { error = e; }
        expect(error).toBeUndefined();
        expect(player1.totalSouls).toBe(0);
    });

    it("b2-xx_judgement: a player with fewer souls by value but as many soul cards is not a legal target", async () => {
        const judgement = game.obtainCard("b2-xx_judgement") as LootCard;
        // player1: one soul card worth 2 -> 2 souls (most). player2: one soul card worth 1 -> 1 soul.
        const s1 = game.decks.loot.draw()!; s1.soul = 2; game.cardHandler.addSoul(player1, s1);
        const s2 = game.decks.loot.draw()!; s2.soul = 1; game.cardHandler.addSoul(player2, s2);
        expect(game.playersWithMostSouls.map(p => p.id)).toEqual([player1.id]);
        const options = judgement.getTargetSelectors()[0]!.selector(player3, judgement);
        // Player2 isn't tied for the most souls: they shouldn't be offered as a target.
        expect(options.map((p: Player) => p.id)).not.toContain(player2.id);
    });

    it("r-birthright: 'This becomes a copy of an eternal item you control. This loses eternal.'", async () => {
        const item = game.obtainCard("r-birthright") as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        game.cardHandler.recharge(item);
        const eternal = player1.inPlay.find(c => c.eternal && c !== item) as ItemCard;
        expect(eternal).toBeDefined();
        await game.activateItem(player1, item, [eternal], "tap");
        await game.actions.resolveStack();
        expect(item.name).toBe(eternal.name);
        expect(item.eternal).toBe(false);
    });

    it("b2-chaos: hands go to the player to the left (same direction as getPlayerTo 'left')", async () => {
        const item = game.obtainCard("b2-chaos") as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        game.cardHandler.recharge(item);
        const hands = new Map(game.players.map(p => [p.id, p.hand.cards.map(c => c.id)]));
        await game.activateItem(player1, item, [], "tap");
        await game.actions.resolveStack();
        for (const p of game.players) {
            const left = game.turnHandler.getPlayerTo(p, "left");
            expect(left.hand.cards.map(c => c.id)).toEqual(hands.get(p.id)!);
        }
    });

    // Found with the round-trip fuzz: the hands moved without the hand events (nor their cards' owner).
    it("b2-chaos: abilities depending on the hand see the new hands (Empty Vessel)", async () => {
        for (const card of [...player1.hand.cards]) game.cardHandler.removeCardFromHand(player1, card);
        while (player3.hand.length < 2) game.cardHandler.addCardToHand(player3, game.decks.loot.draw()!);
        const vessel = game.obtainCard("b2-empty_vessel") as ItemCard;
        const atk = player1.attackPoints;
        game.cardHandler.addInPlay(player1, vessel);
        await game.resolveEntireStack();
        expect(player1.attackPoints).toBe(atk + 1); // 0 loot cards
        const item = game.obtainCard("b2-chaos") as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        game.cardHandler.recharge(item);
        await game.activateItem(player1, item, [], "tap");
        await game.resolveEntireStack();
        // player1 gets the hand of the player to their right (player3 here).
        expect(player1.hand.length).toBeGreaterThan(0);
        expect(player1.attackPoints).toBe(atk);
        for (const p of game.players)
            for (const card of p.hand.cards)
                expect(card.owner).toBe(p);
    });

    it("r-emergency_contact: fizzles (no throw) when the attack ended before it resolves", async () => {
        const loot = game.obtainCard("r-emergency_contact") as LootCard;
        const cp = game.currentPlayer;
        game.cardHandler.addCardToHand(cp, loot);
        game.actions.declareAttack(cp);
        const monster = game.monsters[0]!;
        game.actions.declareAttackOnEntity(cp, monster);
        await game.actions.playCard(cp, cp.hand.length - 1, [monster]);
        // In response, the attack ends (e.g. Lord of the Pit / Ibs cancel the attack) before this resolves.
        game.entityHandler.endCombat();
        let error: unknown = undefined;
        try {
            await game.actions.resolveStack();
        } catch (e) { error = e; }
        expect((error as any)?.message).toBeUndefined();
        // The monster stays in its slot: the ability fizzled.
        expect(game.monsters.map(m => m.card.slug)).toContain(monster.card.slug);
    });

    it("r-auction_gavel:'starting at 1 or more ¢' - a player with 1¢ can bid 1¢", async () => {
        const item = game.obtainCard("r-auction_gavel") as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        game.cardHandler.recharge(item);
        const treas = game.shop.cardsOnTop[0]!;
        player2.loseCoins(player2.coins, true);
        player3.loseCoins(player3.coins, true);
        game.gainCoins(player2, 1, "debug");
        const offered: any[][] = [];
        game.select = async (player: Player, min: number, max: number, options: any[]) => {
            if (player === player2) offered.push([...options]);
            // Bid the highest offered amount (or pass when only 0 is offered).
            return { selected: [options[options.length - 1]], remaining: options };
        };
        await game.activateItem(player1, item, [treas], "tap");
        await game.actions.resolveStack();
        expect(offered[0]).toContain(1);
        expect(player2.inPlay.map(c => c.slug)).toContain(treas.slug);
    });

    it("r-red_key:'You may put one of those in a slot' - choosing a card must be optional", async () => {
        const item = game.obtainCard("r-red_key") as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        game.cardHandler.recharge(item);
        const mins: number[] = [];
        const original = game.select.bind(game);
        game.select = async (player: Player, min: number, max: number, options: any[], ...rest: any[]) => {
            mins.push(min);
            if (min === 0) return { selected: [], remaining: options };
            return (original as any)(player, min, max, options, ...rest);
        };
        const monstersBefore = game.monsters.map(m => m.card.slug);
        await game.activateItem(player1, item, [game.decks.monster], "tap");
        await game.actions.resolveStack();
        // The first selection (which of the top 3 cards) should allow choosing none.
        expect(mins[0]).toBe(0);
        expect(game.monsters.map(m => m.card.slug)).toEqual(monstersBefore);
    });
});

describe("Gello with no other monster", () => {
    it("still cancels the attack on another player's turn when there is no other monster to damage", async () => {
        const s = await setupTestGame({ characters: ["b2-isaac", "r-the_harlot"], monsters: ["b2-fly", "b2-fatty"], playerCount: 2 });
        const game = s.game, p1 = s.player1, p2 = s.player2!;
        const gello = p2.inPlay.find(c => c.slug === "r-gello")!;
        const fly = game.monsters.find(m => m.card.slug === "b2-fly")!;
        game.actions.declareAttack(p1);
        game.actions.declareAttackOnEntity(p1, fly);
        const attacks = p1.attackThisTurn;
        Object.defineProperty(game, "monsters", { get: () => [fly], configurable: true }); // the only monster in play
        game.cardHandler.recharge(gello);
        await game.activateItem(p2, gello, [fly], "tap");
        await game.resolveEntireStack();
        expect(p1.isEngagedInCombat).toBe(false);
        expect(p1.attackThisTurn).toBe(attacks + 1);
    });
});
