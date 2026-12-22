import type { ItemCard } from "@/models/cards";
import { describe, expect, it } from "bun:test";
import { setupTestGame } from "../testHelpers";

// Rules (Gaining and Giving): "if an ability checks for each time you gain an item ... it will only trigger when you
// gain that item, not if you are given it. Stealing and swapping both fall under the umbrella of giving".
describe("Soul of Pride: Each time a player gains a treasure, put a counter on this.", () => {
    it("giving / stealing an item back and forth does not put counters on Soul of Pride", async () => {
        const { game, player1, player2 } = await setupTestGame({
            characters: ["fsp2-guppy", "b2-lilith"],
            monsters: ["b2-fly", "b2-fatty"],
            bonusSouls: ["r-soul_of_pride", "b2-soul_of_gluttony", "b2-soul_of_greed"],
        });
        const pride = game.cardHandler.bonusSouls!.find(c => c.slug === "r-soul_of_pride")!;
        const item = game.obtainCard("b2-boomerang") as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        expect(pride.counters.value("normal")).toBe(1); // control: a real gain counts
        for (let i = 0; i < 6; i++) {
            const [from, to] = i % 2 === 0 ? [player1, player2!] : [player2!, player1];
            game.cardHandler.give(from, to, item);
        }
        expect(pride.counters.value("normal")).toBe(1);
        expect(pride.granted).toBe(false);
    });
});
