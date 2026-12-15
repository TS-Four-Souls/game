import { EffectData } from "@/models/cards";
import { effectParser } from "@/models/effects/parsing/effectParser";
import { setupTestGame } from "@/tests/testHelpers";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "../models/entities/player";
import { Game } from "../models/game";

let game: Game;
let player1: Player;

beforeEach(async () => {
    const setup = await setupTestGame({
        characters: ["b2-samson", "b2-isaac"],
        monsters: ["b2-fly", "b2-fatty"],
        monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
    });
    game = setup.game;
    player1 = setup.player1;
});

describe("Effect chains", () => {
    it("a part that fails doesn't stop the next sentences (r-flip on a character with no back side)", async () => {
        const parsed = effectParser("flip your character if able. then recharge it. discard your hand and loot 3", game);
        player1.character.deactivate();
        game.loot(player1, 1);
        const discardBefore = game.decks.loot.discard.length;

        await parsed.effectFunction(new EffectData(player1.character, () => player1, []));

        expect(player1.character.flipped).toBe(false);
        expect(player1.character.charged).toBe(true);
        expect(game.decks.loot.discard.length).toBeGreaterThan(discardBefore);
        expect(player1.hand.length).toBe(3);
    });
});
