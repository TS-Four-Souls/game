import { describe, expect, it } from "bun:test";
import { Game } from "@/models/game";
import { GameParameters } from "@/models/gameParameters";
import { Team } from "@/shared/api";
import type { DeckConfigPatch } from "@/shared/api";
import { mockGameSelections } from "./testHelpers";

describe("Game variants", () => {
    // Rulebook (Two-Player Mini-Draft): the first player picks first, then each other player in turn order;
    // for the second item, the player who picked last picks first, then the others in reverse turn order.
    it("mini-draft follows the turn order, also when Cain makes the second seat go first", async () => {
        const parameters = new GameParameters(() => {});
        parameters.setParameterByKey("miniDraft", true);
        const game = new Game("mini-draft-turn-order", parameters);
        mockGameSelections(game);
        const pickOrder: string[] = [];
        const select = game.select.bind(game);
        game.select = (async (player, min, max, options, description, reason, ...rest) => {
            if (reason === "miniDraft") pickOrder.push(player.id);
            return select(player, min, max, options, description, reason, ...rest);
        }) as typeof game.select;

        await game.start([
            { issuer: "P1", character: "b2-isaac", team: Team.Team1 },
            { issuer: "P2", character: "b2-cain", team: Team.Team2 }, // Cain: "If you control this as the game starts, you go first."
        ], false);

        expect(game.currentPlayer.id).toBe("P2");
        expect(pickOrder).toEqual(["P2", "P1", "P1", "P2"]);
    });

    it("does not put the random-character placeholder into the character deck", () => {
        const game = new Game("mulligan-placeholder-not-in-deck");
        mockGameSelections(game);

        game.startOfGameSetup([
            { issuer: "Random", character: "random", team: Team.Team1 },
            { issuer: "Explicit", character: "b2-samson", team: Team.Team2 },
        ], false);

        const randomCharacter = game.players[0]!.character;
        expect(game.decks.character.cards).not.toContain(randomCharacter);
    });

    it("does not mulligan explicitly assigned characters", async () => {
        const game = new Game("mulligan-explicit-character");
        mockGameSelections(game);

        await game.start([
            { issuer: "Random", character: "random", team: Team.Team1 },
            { issuer: "Explicit", character: "b2-samson", team: Team.Team2 },
        ], false);

        expect(game.players[0]!.character.slug).not.toBe("b2-samson");
        expect(game.players[1]!.character.slug).toBe("b2-samson");
    });

    it("keeps the game playable when the character deck is smaller than the player count", async () => {
        const parameters = new GameParameters(() => {});
        parameters.setParameterByKey("decksConfig", {
            character: [{ slug: "b2-isaac", count: 1 }],
        } as DeckConfigPatch);
        parameters.setParameterByKey("mulliganCharacterNbOptions", 2);

        const game = new Game("mulligan-small-character-deck", parameters);
        mockGameSelections(game);

        await game.start([
            { issuer: "Random 1", character: "random", team: Team.Team1 },
            { issuer: "Random 2", character: "random", team: Team.Team2 },
        ], false);

        expect(game.players).toHaveLength(2);
        expect(game.players.every((player) => player.character !== undefined)).toBe(true);
    });

    it("does not require Isaac when B2 characters are disabled", async () => {
        const parameters = new GameParameters(() => {});
        parameters.setParameterByKey("decksConfig", {
            useB2Cards: { text: "", value: false },
        } as DeckConfigPatch);

        const game = new Game("mulligan-without-b2", parameters);
        mockGameSelections(game);

        await game.start([
            { issuer: "Random", character: "random", team: Team.Team1 },
            { issuer: "Explicit", character: "r-the_capricious", team: Team.Team2 },
        ], false);

        expect(game.players[0]!.character.slug).not.toBe("b2-isaac");
        expect(game.players[1]!.character.slug).toBe("r-the_capricious");
    });

    it("does not throw when options exceed the remaining character pool", async () => {
        const parameters = new GameParameters(() => {});
        parameters.setParameterByKey("mulliganCharacterNbOptions", 5);
        parameters.setParameterByKey("decksConfig", {
            character: [{ slug: "b2-isaac", count: 1 }],
        } as DeckConfigPatch);

        const game = new Game("mulligan-options-exceed-pool", parameters);
        mockGameSelections(game);

        await expect(game.start([
            { issuer: "Random 1", character: "random", team: Team.Team1 },
            { issuer: "Random 2", character: "random", team: Team.Team2 },
        ], false)).resolves.toBeUndefined();
    });
});
