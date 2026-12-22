import { describe, expect, it } from "bun:test";
import type { ItemCard } from "@/models/cards";
import { setupTestGame } from "../testHelpers";

async function setupBonusSoulsTestGame(soulSlug: string) {
    const setup = await setupTestGame({
        characters: ["fsp2-guppy", "b2-lilith"],
        monsters: ["b2-fly", "b2-fatty"],
        monsterDeck: ["b2-red_host", "b2-pooter", "b2-cod_worm", "b2-spider", "b2-conjoined_fatty", "b2-dip", "b2-leech", "b2-gurdy"],
        treasureDeck: ["b2-boomerang", "b2-guppys_head", "b2-no", "b2-blank_card"],
        bonusSouls: [soulSlug, "b2-soul_of_gluttony", "b2-soul_of_greed"],
        playerCount: 2,
    });
    return { game: setup.game, player1: setup.player1, player2: setup.player2! };
}

describe("conditional stat modifiers", () => {
    // b2-empty_vessel: "While you have 0¢, you have +1 to your attack rolls."
    // Listens to on:coin:given only when its controller is the giver (eventIssuer): receiving ¢ is missed.
    it("b2-empty_vessel: bonus is removed when you steal / are given ¢ while at 0¢", async () => {
        const { game, player1, player2 } = await setupBonusSoulsTestGame("r-soul_of_pride");
        const vessel = game.obtainCard("b2-empty_vessel") as ItemCard;
        game.cardHandler.addInPlay(player1, vessel);
        game.loseCoins(player1, player1.coins, true, "other");
        game.loseCoins(player2, player2.coins, true, "other");
        game.gainCoins(player2, 3, "debug");
        const base = player1.attackDiceModifier;
        expect(player1.coins).toBe(0);
        game.stealCoins(player1, player2, 3, game.obtainCard("b2-jawbone")!);
        expect(player1.coins).toBe(3);
        expect(player1.attackDiceModifier).toBe(base - 1); // no longer at 0¢
    });
});

describe("counter conditions", () => {
    // r-bag_lunch: "You have +1 [HP] while this has a counter on it."
    // The condition is only re-evaluated when the counter modifier (eventIssuer) is the controller: a counter put
    // on it by another player (e.g. r-playdough_cookie / r-marbles: "choose a non-eternal item. put a counter on that item...") is missed.
    it("r-bag_lunch: counter put on it by another player gives its controller +1 HP", async () => {
        const { game, player1, player2 } = await setupBonusSoulsTestGame("r-soul_of_pride");
        const lunch = game.obtainCard("r-bag_lunch") as ItemCard;
        game.cardHandler.addInPlay(player2, lunch);
        const hp = player2.healthPoints;
        game.cardHandler.addToCounter(player2, lunch, "normal", 1); // by its controller: works
        expect(player2.healthPoints).toBe(hp + 1);
        game.cardHandler.addToCounter(player1, lunch, "normal", -1); // removed by another player
        expect(lunch.counters.value("normal")).toBe(0);
        expect(player2.healthPoints).toBe(hp);
    });
});

describe("soul-difference modifier", () => {
    // r-handicapped_placard: "Monster have -x [DC] on your turn, where x is the number of souls the player with the most
    // souls controls minus the number of souls you control." Only on:soul:gained updates x: a soul lost is missed.
    it("r-handicapped_placard: DC updates when the leader loses a soul on your turn", async () => {
        const { game, player1, player2 } = await setupBonusSoulsTestGame("r-soul_of_pride");
        game.gameParameters.nbSoulsToWin.value = 10;
        const gurdy = game.obtainCard("b2-gurdy") as any;
        game.encounters.forceSetMonsterAtSlot(0, gurdy);
        const baseDC = game.entityHandler.getDC(game.monsters[0]!);
        const soul1 = game.decks.treasure.draw(); soul1.soul = 1;
        const soul2 = game.decks.treasure.draw(); soul2.soul = 1;
        game.cardHandler.addSoul(player2, soul1);
        game.cardHandler.addSoul(player2, soul2);
        const placard = game.obtainCard("r-handicapped_placard") as ItemCard;
        game.cardHandler.addInPlay(player1, placard);
        expect(game.currentPlayer).toBe(player1);
        expect(game.entityHandler.getDC(game.monsters[0]!)).toBe(baseDC - 2);
        game.cardHandler.destroyCardsOrSouls([soul2]); // player2 now has 1 soul: x = 1
        expect(player2.totalSouls).toBe(1);
        expect(game.entityHandler.getDC(game.monsters[0]!)).toBe(baseDC - 1);
    });

    // Found with the round-trip fuzz: a soul gained or lost during the end of your turn (an "at the end of your turn"
    // trigger), after the modifier was removed, applied it again, and it lasted through the other players' turns.
    it("r-handicapped_placard: a soul changing hands as your turn ends doesn't leave monsters' DC lowered", async () => {
        const { game, player1, player2 } = await setupBonusSoulsTestGame("r-soul_of_pride");
        game.gameParameters.nbSoulsToWin.value = 10;
        const gurdy = game.obtainCard("b2-gurdy") as any;
        game.encounters.forceSetMonsterAtSlot(0, gurdy);
        const baseDC = game.entityHandler.getDC(game.monsters[0]!);
        const soul1 = game.decks.treasure.draw(); soul1.soul = 1;
        game.cardHandler.addSoul(player2, soul1);
        const placard = game.obtainCard("r-handicapped_placard") as ItemCard;
        game.cardHandler.addInPlay(player1, placard);
        expect(game.entityHandler.getDC(game.monsters[0]!)).toBe(baseDC - 1);
        const soul2 = game.decks.treasure.draw(); soul2.soul = 1;
        const off = game.emitter.on("on:turn:end", () => { off(); game.cardHandler.addSoul(player2, soul2); });
        await game.endTurn();
        await game.resolveEntireStack();
        expect(game.currentPlayer).toBe(player2);
        expect(game.entityHandler.getDC(game.monsters[0]!)).toBe(baseDC);
    });
});

describe("bonus soul triggers", () => {
    // r-soul_of_pride: "Each time a player gains a treasure, put a counter on this."
    // Rules (Gaining and Giving): stealing / giving / swapping is giving, not gaining.
    it("r-soul_of_pride: giving an item to another player is not gaining a treasure", async () => {
        const { game, player1, player2 } = await setupBonusSoulsTestGame("r-soul_of_pride");
        const pride = game.bonusSouls!.find(c => c.slug === "r-soul_of_pride")!;
        game.gainTreasure(player1, 1);
        expect(pride.counters.value("normal")).toBe(1);
        const item = player1.inPlay[player1.inPlay.length - 1]! as ItemCard;
        game.cardHandler.give(player1, player2, item);
        game.cardHandler.give(player2, player1, item);
        game.cardHandler.give(player1, player2, item);
        expect(pride.counters.value("normal")).toBe(1); // only the real gain counts
    });
});
