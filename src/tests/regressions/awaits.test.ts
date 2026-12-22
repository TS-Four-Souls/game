import { MonsterCard } from "@/models/cards";
import { setupTestGame } from "@/tests/testHelpers";
import { expect, it } from "bun:test";

// Async work started by an event listener and not awaited (the emitter drops a listener's promise) went on while the
// game moved on. Found by an audit with @typescript-eslint/no-floating-promises and no-misused-promises.

// Hubert Cumberdale: "When this dies, if it dealt combat damage to a player this turn, put it in a monster slot at the
// end of the turn." Choosing the slot waits for the active player; the turn ended without waiting for it.
it("rwz-hubert_cumberdale comes back in a slot before the next turn starts, even when the slot choice takes time", async () => {
    const { game, player1 } = await setupTestGame({ characters: ["b2-isaac", "b2-samson"], monsters: ["b2-fly", "b2-fatty"],
        monsterDeck: ["b2-pooter", "b2-spider", "b2-gurdy", "b2-leech"] });
    const hubert = game.obtainCard("rwz-hubert_cumberdale") as MonsterCard;
    game.encounters.forceSetMonsterAtSlot(0, hubert);
    const mob = game.monsters.find(m => m.card === hubert)!;
    game.entityHandler.dealCombatDamage(mob, player1, { card: hubert, visualEffectBox: undefined }, 1);
    await game.resolveEntireStack();
    game.entityHandler.kill(mob, mob, { card: hubert, visualEffectBox: undefined });
    await game.resolveEntireStack();
    expect(game.decks.monster.discard).toContain(hubert);

    // From now on each choice arrives a little later, as from a real player.
    const select = game.select.bind(game);
    game.select = (async (...args: Parameters<typeof game.select>) => {
        await new Promise(resolve => setTimeout(resolve, 5));
        return select(...args);
    }) as typeof game.select;
    let inSlotAtNextTurn: boolean | undefined;
    game.emitter.on("on:turn:start", () => {
        inSlotAtNextTurn ??= game.monsters.some(m => m.card === hubert);
    });
    await game.endTurn();
    await game.resolveEntireStack();
    await new Promise(resolve => setTimeout(resolve, 50));
    await game.resolveEntireStack();
    expect(game.monsters.map(m => m.card)).toContain(hubert);
    expect(inSlotAtNextTurn).toBe(true);
});
