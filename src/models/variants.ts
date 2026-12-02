import type { GenericCardType } from "@/types/cardTypes";
import type { CharacterCard, TreasureCard } from "./cards";
import { Game } from "./game";
import type { GameParameters } from "./gameParameters";
import { toSerializedTranslation } from "@/utils/translation";

/**
 * At the start of the game, lay out (number of players + 1) treasure cards. Each player choose one of them and gain them, in turn order. Put the last card on the bottom of the treasure deck. Repeat this process with the order reversed.
 * @param game 
 */
export function miniDraft(game: Game): void {
    game.addPromise((async (): Promise<boolean> => {
        // Turn order from the first player (Cain may have changed it), then reversed for the second item.
        const turnOrder = game.turnHandler.turnOrderFrom(game.currentPlayer);
        for( const players of [turnOrder, turnOrder.toReversed()]) {
            const drawn: TreasureCard[] = game.decks.treasure.drawSeveral(game.players.length + 1);
            for(const player of players) {
                const card = (await game.select(player, 1, 1, drawn, toSerializedTranslation("pending.obtainItem"), "miniDraft")).selected[0]!;
                game.cardHandler.addInPlay(player, card);
                drawn.splice(drawn.indexOf(card), 1);
            }
            for(const card of drawn)
                game.decks.treasure.addBottomPosition(card); // the last card goes on the bottom of the treasure deck
        } 
        return true;
    })());
}