import type { MonsterCard, RoomCard } from "@/models/cards";
import { Game } from "@/models/game";
import { GameParameters } from "@/models/gameParameters";
import { type DeckConfigPatch, Team } from "@/shared/api";
import { describe, expect, it } from "bun:test";
import { mockGameSelections } from "./testHelpers";

// Rulebook (Setup): the starting room is placed, the start-of-game abilities resolve (no one has priority),
// and only then are 3 loot cards and 3¢ dealt to each player. Dealing is not looting.
describe("Setup order: room, start-of-game abilities, then dealing", () => {
    async function startWith(room: string | null, characters: [string, string] = ["b2-isaac", "b2-cain"]): Promise<Game> {
        const params = new GameParameters(() => {});
        params.setParameterByKey("decksConfig", { useRooms: { text: "", value: room !== null } } as DeckConfigPatch);
        const game = new Game("setup-order-test", params);
        mockGameSelections(game);
        game.waitForNextTick = async () => {};
        game.cardHandler.setupDecks();
        if (room !== null)
            game.decks.room.addTopPosition(game.obtainCard(room) as RoomCard);
        await game.start([
            { issuer: "P1", character: characters[0], team: Team.Team1 },
            { issuer: "P2", character: characters[1], team: Team.Team2 },
        ], false);
        return game;
    }
    const otherPlayer = (game: Game) => game.players.find((p) => p !== game.currentPlayer)!;

    it("Dice Room 2 as the starting room: loot 3 from an empty hand, then be dealt 3", async () => {
        // "When this enters play, each player discards their hands and loots 3."
        const game = await startWith("r-dice_room_2");
        expect(otherPlayer(game).hand.length).toBe(6);
    });

    it("Laser Eye as the starting room: dealing the starting loot is not looting, no damage", async () => {
        // "Each time a player loots, they take 1 damage."
        const game = await startWith("r-laser_eye");
        const player = otherPlayer(game);
        expect(player.hand.length).toBe(3);
        expect(player.currentHealthPoints).toBe(player.healthPoints);
    });

    it("Dice Room 5 as the starting room: the refilled monster slots follow the setup rule (events go to the bottom)", async () => {
        // "When this enters play, put each monster into discard." The refill reveals a curse: during setup it is put on the
        // bottom of the deck and replaced (rulebook, Setup), instead of being given to a player before the game starts.
        const params = new GameParameters(() => {});
        params.setParameterByKey("decksConfig", { useRooms: { text: "", value: true } } as DeckConfigPatch);
        const game = new Game("setup-order-dice-room-5", params);
        mockGameSelections(game);
        game.waitForNextTick = async () => {};
        game.cardHandler.setupDecks();
        game.decks.room.addTopPosition(game.obtainCard("r-dice_room_5") as RoomCard);
        for (const slug of ["b2-curse_of_greed", "b2-fatty", "b2-fly"]) // top of the deck: Fly, Fatty, then the curse
            game.decks.monster.addTopPosition(game.obtainCard(slug) as MonsterCard);

        await game.start([
            { issuer: "P1", character: "b2-isaac", team: Team.Team1 },
            { issuer: "P2", character: "b2-cain", team: Team.Team2 },
        ], false);

        expect(game.decks.monster.discard.map((c) => c.slug)).toEqual(expect.arrayContaining(["b2-fly", "b2-fatty"]));
        expect(game.players.every((p) => p.curses.length === 0)).toBe(true);
        expect(game.encounters.cardsOnTop.every((c) => c !== undefined && !c.isEvent && !c.isCurse)).toBe(true);
    });

    it("Eden chooses a starting item before the loot cards are dealt", async () => {
        const params = new GameParameters(() => {});
        const game = new Game("setup-order-eden", params);
        mockGameSelections(game);
        game.waitForNextTick = async () => {};
        const handsAtChoice: number[][] = [];
        const select = game.select.bind(game);
        game.select = (async (player, min, max, options, description, ...rest) => {
            if ((description as { key?: string }).key === "pending.startingEternalTreasure")
                handsAtChoice.push(game.players.map((p) => p.hand.length));
            return select(player, min, max, options, description, ...rest);
        }) as typeof game.select;

        await game.start([
            { issuer: "P1", character: "b2-eden", team: Team.Team1 },
            { issuer: "P2", character: "b2-cain", team: Team.Team2 },
        ], false);

        expect(handsAtChoice).toEqual([[0, 0]]);
        expect(otherPlayer(game).hand.length).toBe(3);
    });

    it("requests other than answering a prompt are refused until the start-of-game decisions are done", async () => {
        // Players enter the game while atGameStartDecisions runs. A request accepted then acted on a half set-up game
        // (no character, no ¢ yet), while a replay (rollback) applies it after the whole setup: the rollback then failed.
        const helper = await import("@/utils/gameRequestHelpers");
        const game = new Game("setup-order-requests", new GameParameters(() => {}));
        mockGameSelections(game);
        game.cardHandler.setupDecks();
        const started = game.start([
            { issuer: "P1", character: "b2-isaac", team: Team.Team1 },
            { issuer: "P2", character: "b2-cain", team: Team.Team2 },
        ], false);
        const [p1, p2] = [game.entityHandler.getPlayerById("P1"), game.entityHandler.getPlayerById("P2")];
        expect(game.isResolvingStartOfGame).toBe(true);
        await expect(helper.executeGiveCoinsRequest(game, { target: "P2", coins: 1 }, p1)).rejects.toThrow("still being set up");
        expect(() => helper.executeDeclarePurchaseRequest(game, game.currentPlayer)).toThrow("still being set up");
        await expect(helper.executeEndTurnRequest(game, p2)).rejects.toThrow("still being set up");
        await started;
        expect(game.isResolvingStartOfGame).toBe(false);
        expect(game.assert.startOfGameResolved(false)).toBe(true);
        expect(game.players.every((p) => p.coins === 3)).toBe(true);
    });
});
