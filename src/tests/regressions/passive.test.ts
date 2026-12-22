import { MonsterCard, type ItemCard, type LootCard, type TreasureCard } from "@/models/cards";
import { dischargeEachItemsAndRemoveCoins, emptyHands, setupTestGame } from "@/tests/testHelpers";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "@/models/entities/player";
import { Game } from "@/models/game";

describe("passive effects", () => {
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
        dischargeEachItemsAndRemoveCoins(game);
        emptyHands(game);
    });

    // "Each time you take damage, put counters on this equal to the amount of damage taken."
    // Two triggers on the stack share the same EffectData: the older one resolves with the newer damage amount.
    it("b2-cambion_conception: two pending triggers each use their own damage amount", async () => {
        const cambion = game.shop.obtainCard("b2-cambion_conception") as TreasureCard;
        game.cardHandler.addInPlay(player1, cambion);
        game.entityHandler.addHealth(player1, 200);

        game.entityHandler.dealDamage(player2, player1, { card: cambion, visualEffectBox: undefined }, 1);
        await game.actions.resolveStack(); // damage 1 resolves -> trigger T1 (1 counter) on stack
        const sizeAfterFirst = game.stack.size;
        game.entityHandler.dealDamage(player2, player1, { card: cambion, visualEffectBox: undefined }, 3);
        await game.actions.resolveStack(); // damage 3 resolves -> trigger T2 (3 counters) on top of T1
        expect(game.stack.size).toBe(sizeAfterFirst + 1);
        await game.actions.resolveStack(); // T2
        expect(cambion.counters.value("normal")).toBe(3);
        await game.actions.resolveStack(); // T1
        expect(cambion.counters.value("normal")).toBe(4); // 1 + 3
    });

    // g2-cancer: "You have +1 to your first dice roll each turn." -- each turn, not only your own turn.
    it("g2-cancer: +1 to your first roll on another player's turn too", async () => {
        const card1 = game.obtainCard("g2-cancer") as LootCard;
        game.cardHandler.addCardToHand(player1, card1);
        await game.actions.playCard(player1, player1.hand.length - 1, []);
        await game.actions.resolveStack();
        game.random = () => 2 / 6 - 0.01; // rolls a 2
        let dice = game.rollDice(player1, card1);
        await game.actions.resolveStack();
        expect(dice.value).toBe(3);
        dice = game.rollDice(player1, card1); // second roll this turn: no bonus
        await game.actions.resolveStack();
        expect(dice.value).toBe(2);
        await game.endTurn();
        while (game.currentPlayer !== player2 || game.stack.size > 0) {
            if (game.stack.size === 0) break;
            await game.actions.resolveStack();
        }
        expect(game.currentPlayer).toBe(player2);
        dice = game.rollDice(player1, card1);
        await game.actions.resolveStack();
        expect(dice.value).toBe(3); // first roll of player1 this turn
    });

    // Found with the round-trip fuzz: a character's "as the game starts" ability (Eden's starting item, Cain going first)
    // subscribed again after the game started (abilities lost and regained: Cow on a Trash Farm) waited for an event
    // that never comes again: a listener left for the rest of the game each time.
    it("b2-eden / b2-cain: abilities regained after the game started don't wait for its start again", async () => {
        const setup = await setupTestGame({ characters: ["b2-eden", "b2-cain"], monsters: ["b2-fly", "b2-fatty"], treasureDeck: ["b2-blank_card", "b2-no", "b2-breakfast", "b2-boomerang"] });
        const g = setup.game;
        await g.resolveEntireStack();
        const count = (event: string) => ((g.emitter as unknown as { listeners: Map<string, unknown[]> }).listeners.get(event) ?? []).length;
        const before = [count("on:game:start"), count("on:game:start:before")];
        for (const p of [setup.player1, setup.player2!])
            p.character.loseAllAbilities()();
        expect([count("on:game:start"), count("on:game:start:before")]).toEqual(before);
    });

    // Found with the round-trip fuzz: Magic Marker on a trinket being played subscribed its abilities though it wasn't
    // in play yet, and it subscribed them again as it entered play: the bonus was there twice.
    it("g2-cancer + r-magic_marker on it as it is played: the bonus once, with the new number", async () => {
        const cancer = game.obtainCard("g2-cancer") as LootCard;
        game.cardHandler.addCardToHand(player1, cancer);
        game.cardHandler.addCardToHand(player1, game.obtainCard("r-magic_marker") as LootCard);
        game.actions.playCard(player1, player1.hand.cards.indexOf(cancer), []);
        game.actions.playCard(player1, 0, [game.stack.peek()!]);
        await game.resolveEntireStack();
        expect(player1.inPlay).toContain(cancer);
        const bonus = Number(/\+(\d+)/.exec(cancer.effectOutcomes[0]!)![1]);
        expect(bonus).not.toBe(1);
        game.random = () => 2 / 6 - 0.01; // rolls a 2
        const dice = game.rollDice(player1, cancer);
        await game.actions.resolveStack();
        expect(dice.value).toBe(2 + bonus);
    });

    it("r-the_baleful: a soul gained then removed before its bonus resolves gives no bonus", async () => {
        const setup = await setupTestGame({ characters: ["r-the_baleful", "b2-samson"], monsters: ["b2-fly", "b2-fatty"], monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"], treasureDeck: ["b2-blank_card"], playerCount: 2 });
        const p1 = setup.player1;
        const g = setup.game;
        expect(p1.attackPoints).toBe(1);
        const loot = g.decks.loot.draw();
        loot.soul = 1;
        g.cardHandler.addSoul(p1, loot); // "+1 [ATK]" goes on the stack
        g.cardHandler.removeSoul(p1, loot); // gone again before it resolves
        await g.actions.resolveStack();
        await g.actions.resolveStack();
        expect(g.stack.isEmpty()).toBe(true);
        expect(p1.totalSouls).toBe(0);
        expect(p1.attackPoints).toBe(1);
    });
});
