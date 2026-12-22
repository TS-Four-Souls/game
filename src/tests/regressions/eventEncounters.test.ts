import { MonsterCard } from "@/models/cards";
import { Player } from "@/models/entities/player";
import { dischargeEachItemsAndRemoveCoins, emptyHands, setupTestGame } from "@/tests/testHelpers";
import { expect, it } from "bun:test";
import { duplicates } from "./zones";

// Found by the invariant fuzz (inv-i249-2-158): Curse of Impulse in the monster discard and in a player's curses.
// A player died with the curse: its "when you die, put this into discard" trigger waited on the stack while the curse,
// back on the monster deck, was revealed again (a new object) as "cancel everything" (Cursed Mom's Hand) discarded the
// event above it. Cancelling that old trigger discarded the new curse from its slot; its encounter, still on the stack,
// then gave it to a player from the discard.
it("cancelling an old ability of a card revealed again since doesn't discard it; an event that left play gives nothing", async () => {
    // A fixed monster deck: a random card revealed from it could be an event that changes the outcome.
    const { game, player1, player2 } = await setupTestGame({ characters: ["b2-samson", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"],
        monsterDeck: ["b2-pooter", "b2-spider", "b2-gurdy", "b2-leech"] });
    dischargeEachItemsAndRemoveCoins(game);
    emptyHands(game);
    const p2 = player2!;
    const curse = game.obtainCard("fsp2-curse_of_impulse") as MonsterCard;
    const chest = game.obtainCard("b2-chest") as MonsterCard;
    let receiver: Player = p2;
    game.select = (async (_p: unknown, _min: number, _max: number, options: unknown[]) => {
        const choice = options.includes(receiver) ? receiver : options[0];
        return { selected: [choice], remaining: options.filter(o => o !== choice) };
    }) as never;

    // Revealed in a slot, given to player 2.
    game.decks.monster.addTopPosition(curse);
    game.encounters.discardTop(0);
    await game.resolveEntireStack();
    expect(p2.curses).toContain(curse);

    // Player 2 dies: the curse's "when you die" trigger waits on the stack; meanwhile the curse goes back on the monster
    // deck, under an event.
    game.emit("on:death:before-penalty", { eventIssuer: p2, target: player1, source: { card: curse, visualEffectBox: undefined } } as never);
    expect(game.stack.isEmpty()).toBe(false);
    game.cardHandler.removeCurse(p2, curse);
    game.decks.monster.addTopPosition(curse);
    game.decks.monster.addTopPosition(chest);
    game.encounters.discardTop(1); // the event is revealed: its encounter goes on the stack

    // Cancelling everything discards the event; its slot reveals the curse again, whose encounter comes after.
    receiver = player1;
    game.cancelEverything();
    await game.resolveEntireStack();
    expect(duplicates(game)).toEqual([]);
    expect(player1.curses).toContain(curse);
    expect(game.decks.monster.discard).not.toContain(curse);
});
