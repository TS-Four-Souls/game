import type { ItemCard, RoomCard } from "@/models/cards";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "@/models/entities/player";
import { Game } from "@/models/game";
import { setupTestGame } from "../testHelpers";

let game: Game;
let p1: Player;

beforeEach(async () => {
    const s = await setupTestGame({
        characters: ["fsp2-guppy", "b2-lilith"],
        monsters: ["b2-fly", "b2-fatty"],
        playerCount: 2,
        rooms: true,
        bonusSouls: ["r-soul_of_envy", "r-soul_of_wrath", "r-soul_of_lust"],
    });
    game = s.game;
    p1 = s.player1;
    await game.resolveEntireStack();
    game.resetStack();
});

async function drain(): Promise<void> {
    for (let i = 0; i < 40 && !game.stack.isEmpty(); i++)
        await game.actions.resolveStack();
}

function rollValue(v: number): () => number {
    return () => (v - 1) / 6 + 0.01;
}

// [roll, coins gained, loot gained, treasure gained, discarded]
const slotMachine: [number, number, number, number, boolean][] = [
    [1, 0, 0, 0, false], [2, 1, 0, 0, false], [3, 2, 0, 0, false], [4, 5, 0, 0, false], [5, 7, 0, 0, false], [6, 15, 0, 0, true],
];
const shellGame: [number, number, number, number, boolean][] = [
    [1, 0, 0, 0, false], [2, 0, 0, 0, false], [3, 1, 0, 0, false], [4, 0, 1, 0, false], [5, 5, 0, 0, false], [6, 0, 0, 1, true],
];

for (const [slug, table] of [["r-slot_machine", slotMachine], ["r-shell_game", shellGame]] as const) {
    describe(slug, () => {
        for (const [roll, coin, loot, treasure, discarded] of table) {
            it(`roll ${roll}`, async () => {
                const room = game.obtainCard(slug) as RoomCard;
                game.rooms!.forceRoomAtSlot(0, room);
                game.gainCoins(p1, 3 - p1.coins, "debug");
                // A known treasure is gained (a random one may loot or give ¢ as it enters play).
                game.decks.treasure.addTopPosition(game.obtainCard("b2-blank_card") as ItemCard);
                const hand = p1.hand.length, items = p1.inPlay.length;
                game.random = rollValue(roll);
                await game.actions.activateRoom(p1, room, [], 0);
                await drain();
                expect(p1.coins).toBe(coin);
                expect(p1.hand.length - hand).toBe(loot);
                expect(p1.inPlay.length - items).toBe(treasure);
                expect(game.decks.room.discard.includes(room)).toBe(discarded);
            });
        }
    });
}

describe("other untested rooms", () => {
    it("r-static_shock: Each time a player activates an item, they take 1 damage", async () => {
        const room = game.obtainCard("r-static_shock") as RoomCard;
        game.rooms!.forceRoomAtSlot(0, room);
        const item = game.obtainCard("b2-the_battery") as ItemCard ?? game.obtainCard("b2-boomerang") as ItemCard;
        const tapItem = game.obtainCard("b2-the_d20") as ItemCard;
        game.cardHandler.addInPlay(p1, tapItem);
        tapItem.charged = true;
        const hp = p1.currentHealthPoints;
        await game.activateItem(p1, tapItem, [], "tap");
        await drain();
        expect(p1.currentHealthPoints).toBe(hp - 1);
        void item;
    });

    it("r-white_champions: Monsters have +1 [DC]", async () => {
        const m = game.encounters.monsterIn(0)!;
        const dc = game.entityHandler.getDC(m);
        const room = game.obtainCard("r-white_champions") as RoomCard;
        game.rooms!.forceRoomAtSlot(0, room);
        expect(game.entityHandler.getDC(game.encounters.monsterIn(0)!)).toBe(dc + 1);
    });
});
