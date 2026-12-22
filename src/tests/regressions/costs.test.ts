import type { ItemCard } from "@/models/cards";
import { beforeEach, describe, expect, it } from "bun:test";
import type { Game } from "../../models/game";
import type { Player } from "../../models/entities/player";
import { setupTestGame } from "../testHelpers";

// Costs ("[Paid Effect] cost: effect") are paid in full or the ability isn't activated (rules, Costs). The target check
// accepts some targets a modified client could send (the same item twice, a missing player): the cost itself refuses them.
describe("costs sent with malformed targets", () => {
    let game: Game;
    let player1: Player;
    let player2: Player;

    beforeEach(async () => {
        const s = await setupTestGame({ characters: ["fsp2-guppy", "b2-lilith"], monsters: ["b2-fly", "b2-fatty"], playerCount: 2 });
        game = s.game;
        player1 = s.player1;
        player2 = s.player2!;
        game.resetStack();
        game.resetCallbacks();
    });

    function inPlay(player: Player, slug: string): ItemCard {
        const card = game.obtainCard(slug) as ItemCard;
        game.cardHandler.addInPlay(player, card);
        return card;
    }

    it("b2-contract_from_below: the same item twice doesn't pay \"destroy 2 items you control\"", async () => {
        const contract = inPlay(player1, "b2-contract_from_below");
        const a = inPlay(player1, "b2-boomerang");
        inPlay(player1, "b2-spoon_bender");
        const theirs = inPlay(player2, "b2-lucky_foot");
        await expect(game.activateItem(player1, contract, [a, a, theirs], 0)).rejects.toThrow();
        expect(player1.inPlay.includes(a)).toBe(true);
        expect(game.stack.isEmpty()).toBe(true);
    });

    it("b2-contract_from_below: two different items pay it", async () => {
        const contract = inPlay(player1, "b2-contract_from_below");
        const a = inPlay(player1, "b2-boomerang");
        const b = inPlay(player1, "b2-spoon_bender");
        const theirs = inPlay(player2, "b2-lucky_foot");
        await game.activateItem(player1, contract, [a, b, theirs], 0);
        expect(player1.inPlay.includes(a)).toBe(false);
        expect(player1.inPlay.includes(b)).toBe(false);
        expect(game.stack.isEmpty()).toBe(false);
    });

    it("b2-donation_machine: without a player to give it to, the item stays and nothing is paid", async () => {
        const machine = inPlay(player1, "b2-donation_machine");
        const a = inPlay(player1, "b2-boomerang");
        await expect(game.activateItem(player1, machine, [a], 0)).rejects.toThrow("Payment denied");
        expect(player1.inPlay.includes(a)).toBe(true);
        expect(game.stack.isEmpty()).toBe(true);
    });

    it("b2-donation_machine: given to another player, it pays", async () => {
        const machine = inPlay(player1, "b2-donation_machine");
        const a = inPlay(player1, "b2-boomerang");
        await game.activateItem(player1, machine, [a, player2], 0);
        expect(player2.inPlay.includes(a)).toBe(true);
        expect(game.stack.isEmpty()).toBe(false);
    });
});
