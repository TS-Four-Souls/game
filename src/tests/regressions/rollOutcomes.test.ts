import { ItemCard, LootCard } from "@/models/cards";
import { dischargeEachItemsAndRemoveCoins, emptyHands, setupTestGame } from "@/tests/testHelpers";
import { expect, it } from "bun:test";

// Found by the invariant fuzz (inv-i234-4-14, inv-i241-2-741): Magic Marker made Curse of the Tower's "1-3" a "1-4".
// On a 4 both outcomes apply ("each other player takes 1 damage. deal 1 damage to a monster"); the monster, chosen as
// that part resolves, was read after the damage amount the trigger carried: "Invalid target", after the other players
// had already taken their damage.
it("b2-curse_of_the_tower made '1-4' by r-magic_marker: on a 4, each other player takes 1 damage and a chosen monster too", async () => {
    // A fixed monster deck: the card revealed after the Fly dies could be an event ending the turn, healing everyone.
    const { game, player1, player2 } = await setupTestGame({ characters: ["b2-samson", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"],
        monsterDeck: ["b2-pooter", "b2-spider", "b2-gurdy", "b2-leech"] });
    dischargeEachItemsAndRemoveCoins(game);
    emptyHands(game);
    const tower = game.obtainCard("b2-curse_of_the_tower") as ItemCard;
    game.cardHandler.addInPlay(player1, tower);
    const mm = game.obtainCard("r-magic_marker") as LootCard;
    game.cardHandler.addCardToHand(player1, mm);
    game.select = (async (_p: unknown, _min: number, _max: number, options: any[]) => {
        const choice = typeof options[0] === "number" ? 4 : options.find(o => o.textThroughNumber?.endsWith("1-3")) ?? options[0];
        return { selected: [choice], remaining: options.filter(o => o !== choice) };
    }) as never;
    game.actions.playCard(player1, player1.hand.cards.indexOf(mm), [tower]);
    await game.resolveEntireStack();
    expect(tower.effectOutcomes[0]).toContain("1-4");

    const monster = game.monsters[0]!;
    const monsterHp = monster.currentHealthPoints;
    const p2Hp = player2!.currentHealthPoints;
    game.entityHandler.dealDamage(player2!, player1, { card: tower, visualEffectBox: undefined }, 1);
    game.random = () => 0.6; // a 4
    await game.resolveEntireStack();
    expect(player2!.currentHealthPoints).toBe(p2Hp - 1);
    expect(monster.currentHealthPoints).toBe(monsterHp - 1);
});
