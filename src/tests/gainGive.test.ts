import { BsoulCard, type Card, type ItemCard, type MonsterCard, type RoomCard } from "@/models/cards";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "../models/entities/player";
import { Game } from "../models/game";
import type { OnCoinGivenData } from "../models/types/eventTypes";
import { setupTestGame } from "./testHelpers";

// RULES_TODO 69/70: stealing and giving ¢ or souls is giving, not gaining (rules, Gaining and Giving).
// "Gain" abilities ignore it; "have x¢" / soul-count checks and the win condition still see it.
let game: Game;
let player1: Player;
let player2: Player;
let player3: Player;

async function newGame(rooms = false): Promise<void> {
    const s = await setupTestGame({
        characters: ["fsp2-guppy", "b2-lilith", "b2-isaac"],
        monsters: ["b2-fly", "b2-fatty"],
        monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
        treasureDeck: ["b2-boomerang", "b2-no", "b2-blank_card"],
        bonusSouls: ["b2-soul_of_greed", "b2-soul_of_gluttony", "r-soul_of_envy"],
        playerCount: 3,
        rooms,
    });
    game = s.game;
    player1 = s.player1;
    player2 = s.player2!;
    player3 = game.players[2]!;
    game.resetStack();
    game.resetCallbacks();
}

function inPlay(player: Player, slug: string): ItemCard {
    const card = game.obtainCard(slug) as ItemCard;
    game.cardHandler.addInPlay(player, card);
    return card;
}

function room(slug: string): RoomCard {
    const card = game.obtainCard(slug) as RoomCard;
    game.rooms!.forceRoomAtSlot(0, card);
    return card;
}

function setCoins(player: Player, coins: number): void {
    game.loseCoins(player, player.coins, true, "other");
    game.gainCoins(player, coins, "debug");
}

/** A soul to steal or give: a monster card worth `value` souls. */
function soul(player: Player, slug = "b2-pooter", value = 1): Card {
    const card = game.obtainCard(slug) as MonsterCard;
    card.soul = value;
    game.cardHandler.addSoul(player, card);
    return card;
}

describe("Stealing / giving ¢ isn't gaining ¢", () => {
    beforeEach(() => newGame());

    it("a steal gets no \"gain ¢\" replacement (Counterfeit Penny)", () => {
        inPlay(player1, "b2-counterfeit_penny"); // "If you would gain any amount of ¢, gain that much +1¢ instead."
        setCoins(player1, 0);
        setCoins(player2, 5);
        game.stealCoins(player1, player2, 3, game.obtainCard("b2-jawbone")!);
        expect(player1.coins).toBe(3);
        expect(player2.coins).toBe(2);
        game.gainCoins(player1, 1, "debug");
        expect(player1.coins).toBe(5); // a real gain still gets it
    });

    it("being given ¢ doesn't level up Bum-bo!", () => {
        const bumbo = inPlay(player1, "b2-bum_bo"); // "If you would gain any amount of ¢, this levels up by that much instead."
        setCoins(player1, 0);
        setCoins(player2, 5);
        game.forceGiveCoins(player2, player1, 2, game.obtainCard("b2-jawbone")!);
        expect(player1.coins).toBe(2);
        expect(bumbo.counters.value("normal")).toBe(0);
    });

    it("Magnet doesn't trigger on ¢ given to another player", () => {
        inPlay(player2, "fsp2-magnet"); // "Each time another player gains ¢, they must give you 1¢."
        setCoins(player3, 5);
        game.resetStack();
        game.forceGiveCoins(player3, player1, 2, game.obtainCard("b2-jawbone")!);
        expect(game.stack.isEmpty()).toBe(true);
        game.gainCoins(player1, 1, "debug");
        expect(game.stack.isEmpty()).toBe(false); // a real gain still triggers it
    });

    it("\"can't make you lose ¢\" doesn't stop a steal (Rib of Greed)", () => {
        inPlay(player2, "r-rib_of_greed");
        setCoins(player1, 0);
        setCoins(player2, 5);
        game.stealCoins(player1, player2, 3, game.obtainCard("b2-jawbone")!);
        expect(player2.coins).toBe(2);
        expect(player1.coins).toBe(3);
    });

    it("a steal is the target giving ¢ (on:coin:given)", () => {
        const jawbone = game.obtainCard("b2-jawbone")!;
        setCoins(player2, 2);
        const given: OnCoinGivenData[] = [];
        game.emitter.on("on:coin:given", (e) => { given.push(e); });
        game.stealCoins(player1, player2, 3, jawbone);
        expect(given).toEqual([{ eventIssuer: player2, target: player1, amount: 2, forcedBy: jawbone }]);
    });

    it("\"while you have 0¢\" sees ¢ stolen from you (Empty Vessel)", () => {
        inPlay(player2, "b2-empty_vessel"); // "While you have 0¢, you have +1 to your attack rolls."
        setCoins(player2, 3);
        const modifier = player2.attackDiceModifier;
        game.stealCoins(player1, player2, 3, game.obtainCard("b2-jawbone")!);
        expect(player2.attackDiceModifier).toBe(modifier + 1);
    });

    it("Soul of Greed: reaching 25¢ by stealing gains it", () => {
        setCoins(player1, 24);
        setCoins(player2, 3);
        game.stealCoins(player1, player2, 1, game.obtainCard("b2-jawbone")!);
        expect(player1.souls.some(s => s instanceof BsoulCard && s.slug === "b2-soul_of_greed")).toBe(true);
    });
});

describe("Stealing ¢ and Equality", () => {
    beforeEach(() => newGame(true));

    it("a steal isn't a gain: other players gain nothing", () => {
        setCoins(player1, 0);
        setCoins(player2, 5);
        setCoins(player3, 0);
        room("r-equality"); // "If a player would gain any amount of ¢, instead each player gains that much ¢."
        game.stealCoins(player1, player2, 3, game.obtainCard("b2-jawbone")!);
        expect(player1.coins).toBe(3);
        expect(player3.coins).toBe(0);
    });
});

describe("Stealing / giving a soul isn't gaining a soul", () => {
    beforeEach(() => newGame(true));

    it("Haunted!: stealing a soul doesn't skip your turn, gaining one does", () => {
        room("r-haunted"); // "Each time a player gains a soul, they skip their next turn."
        const s = soul(player2);
        expect(game.turnHandler.numberOfTurnSkiped(player2)).toBe(1);
        game.cardHandler.stealSoul(player1, player2, s);
        expect(player1.souls).toContain(s);
        expect(game.turnHandler.numberOfTurnSkiped(player1)).toBe(0);
    });

    it("All Hallows' Eve: a soul can still be stolen or given", () => {
        const s = soul(player2);
        room("r-all_hallows_eve"); // "Players can't gain souls."
        game.cardHandler.stealSoul(player1, player2, s);
        expect(player1.souls).toContain(s);
        game.cardHandler.give(player1, player3, s);
        expect(player3.souls).toContain(s);
        const pooter = game.obtainCard("b2-red_host") as MonsterCard;
        pooter.soul = 1;
        game.cardHandler.addSoul(player1, pooter); // gaining one is still prevented
        expect(player1.souls).not.toContain(pooter);
    });

    it("Focus levels up when you gain or are given a soul", async () => {
        const focus = inPlay(player1, "rwz-focus"); // "Each time you gain or are given a soul, this levels up."
        const s = soul(player2);
        game.cardHandler.stealSoul(player1, player2, s);
        soul(player1, "b2-gurdy");
        await game.resolveEntireStack();
        expect(focus.counters.value("normal")).toBe(2);
    });

    it("stealing your last soul wins the game", () => {
        soul(player1, "b2-gurdy", game.gameParameters.nbSoulsToWin.value - 1);
        const s = soul(player2);
        expect(game.won).toBe(false);
        game.cardHandler.stealSoul(player1, player2, s);
        expect(game.won).toBe(true);
    });
});
