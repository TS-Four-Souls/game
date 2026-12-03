import type { ItemCard, LootCard } from "@/models/cards";
import { LootCardEffect } from "@/models/stackElement";
import { setupTestGame } from "@/tests/testHelpers";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "../models/entities/player";
import { Game } from "../models/game";

// Rulebook (Copying a Loot): copying a loot being played creates a copy on the stack, controlled by the player copying it.
// Targets and choices are not copied: they are decided as the copy is put on the stack. A copy only exists on the stack.
describe("Pop Pop: copying a loot being played", () => {
    let game: Game;
    let player1: Player;
    let player2: Player;
    let popPop: ItemCard;
    let bomb: LootCard;

    beforeEach(async () => {
        const setup = await setupTestGame({
            characters: ["b2-samson", "b2-isaac"],
            monsters: ["b2-fly", "b2-fatty"],
            monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
        });
        game = setup.game;
        player1 = setup.player1;
        player2 = setup.player2!;
        await game.resolveEntireStack();
        popPop = game.obtainCard("rwz-pop_pop") as ItemCard; // "Copy a non-trinket, non-ambush loot being played."
        game.cardHandler.addInPlay(player1, popPop);
        game.cardHandler.recharge(popPop);
        bomb = game.obtainCard("b2-bomb") as LootCard; // "Deal 1 damage to a Monster or Player."
        game.cardHandler.addCardToHand(player2, bomb);
        game.entityHandler.addLootPlay(player2, 1);
    });

    async function copyTheBomb(copyTarget: unknown): Promise<LootCardEffect> {
        game.actions.playCard(player2, player2.hand.cards.indexOf(bomb), [player1]); // player 2 bombs player 1
        const original = game.stack.peek() as LootCardEffect;
        const select = game.select.bind(game);
        game.select = (async (player: Player, min: number, max: number, options: unknown[], ...rest: unknown[]) => {
            if (player === player1 && options.includes(copyTarget))
                return { selected: [copyTarget], remaining: options.filter((o: unknown) => o !== copyTarget) };
            return (select as (...args: unknown[]) => unknown)(player, min, max, options, ...rest);
        }) as typeof game.select;
        await game.activateItem(player1, popPop, [original], "tap");
        await game.actions.resolveStack(); // Pop Pop resolves: the copy is put on the stack
        const copy = game.stack.peek() as LootCardEffect;
        expect(copy).toBeInstanceOf(LootCardEffect);
        expect(copy).not.toBe(original);
        return copy;
    }

    it("the copy is controlled by the player copying it, who chooses new targets", async () => {
        const monster = game.monsters[1]!;
        const copy = await copyTheBomb(monster);
        expect(copy.issuer).toBe(player1);
        expect(copy.targets).toEqual([monster]);
    });

    it("a cancelled copy doesn't go to the loot discard", async () => {
        const copy = await copyTheBomb(game.monsters[1]!);
        game.stack.cancelElement(copy);
        expect(game.decks.loot.discard).not.toContain(copy.card);
        expect(game.decks.loot.discard.filter((c) => c.slug === "b2-bomb").length).toBe(0); // the bomb itself is still on the stack
    });
});
