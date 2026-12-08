import { EffectData, type ItemCard, type RoomCard } from "@/models/cards";
import * as room from "@/models/effects/roomEffects";
import { beforeEach, describe, expect, it } from "bun:test";
import { Player } from "../models/entities/player";
import { Game } from "../models/game";
import { setupTestGame } from "./testHelpers";

let game: Game;
let p1: Player;

beforeEach(async () => {
    const s = await setupTestGame({
        characters: ["fsp2-guppy", "b2-lilith"],
        monsters: ["b2-fly", "b2-fatty"],
        monsterDeck: ["b2-red_host", "b2-pooter", "b2-gurdy"],
        playerCount: 2,
    });
    game = s.game;
    p1 = s.player1;
    game.resetStack();
    game.resetCallbacks();
});

async function drain(): Promise<void> {
    for (let i = 0; i < 30 && !game.stack.isEmpty(); i++)
        await game.actions.resolveStack();
}

describe("Activation restrictions are enforced on the action (11)", () => {
    it("Shadow of Famine: a second activation in the turn is refused", async () => {
        // "Players can't activate more than one ability each turn."
        room.playersCanOnlyActivateOnceATurn(game)(new EffectData(game.obtainCard("r-shadow_of_famine") as RoomCard, () => p1, []));
        const sack = game.obtainCard("b2-sack_of_pennies") as ItemCard;
        game.cardHandler.addInPlay(p1, sack);
        game.cardHandler.recharge(sack);
        game.cardHandler.recharge(p1.character);

        await game.actions.useCard("inPlay", p1, p1.inPlay.indexOf(sack), []);
        await drain();
        await expect(game.actions.useCard("character", p1, 0, [])).rejects.toThrow();
        expect(p1.character.charged).toBe(true);
    });
});
