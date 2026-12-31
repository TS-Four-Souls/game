import type { ItemCard, TreasureCard } from "@/models/cards";
import type { Game } from "@/models/game";
import { ReplacementOnStack } from "@/models/stackElement";
import { EffectData } from "@/models/types/cardTypes";
import { playUntilTurnOf, setupTestGame } from "@/tests/testHelpers";
import { describe, expect, it } from "bun:test";

/** Slugs of the effects on the stack. */
const stackedEffects = (game: Game): string[] =>
    game.stack.elements.flatMap((e) => e.json.type === "effect" ? [e.json.card.slug] : []);

// Rules, Replacement Effects: replacement effects do not use the stack (two or more on one event are ordered on it, see below).
describe("A replacement effect doesn't use the stack", () => {
    it("damage prevention applies as the damage resolves (Dry Baby: damage you would take is reduced to 1)", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-samson", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"] });
        const dryBaby = game.obtainCard("b2-dry_baby") as ItemCard;
        game.cardHandler.addInPlay(player1, dryBaby);
        game.entityHandler.addHealth(player1, 5, "other");
        game.entityHandler.heal(player1);
        const hp = player1.currentHealthPoints;

        game.entityHandler.dealDamage(player1, player1, { card: dryBaby, visualEffectBox: undefined }, 3);
        await game.actions.resolveStack();

        expect(stackedEffects(game)).not.toContain("b2-dry_baby");
        expect(player1.currentHealthPoints).toBe(hp - 1);
    });

    it("death prevention applies as the death would resolve (Holy Mantle: the next time that player would die this turn, prevent it)", async () => {
        const { game, player1, player2 } = await setupTestGame({ characters: ["b2-samson", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"] });
        const mantle = game.obtainCard("g2-holy_mantle") as ItemCard;
        game.cardHandler.addInPlay(player1, mantle);
        game.cardHandler.recharge(mantle);
        await game.activateItem(player1, mantle, [player2!], "tap");
        await game.resolveEntireStack();

        game.entityHandler.kill(player1, player2!, { card: mantle, visualEffectBox: undefined });
        expect(stackedEffects(game)).toEqual([]); // only the death
        await game.actions.resolveStack();

        expect(game.stack.isEmpty()).toBe(true);
        expect(player2!.isDead).toBe(false);
        expect(player2!.currentHealthPoints).toBeGreaterThan(0);
    });

    it("\"As your turn starts\" is done as the turn starts (Glitch copies a shop item)", async () => {
        const { game, player1, player2 } = await setupTestGame({ characters: ["r-the_capricious", "b2-samson"], monsters: ["b2-fly", "b2-fatty"], randomSeed: "as-your-turn-starts" });
        const glitch = player1.inPlay[0]! as ItemCard;
        const flush = game.obtainCard("b2-flush") as TreasureCard;
        await playUntilTurnOf(game, player2!);
        game.shop.setSlots([[flush]]);
        const stacked: string[] = [];
        await game.endTurn();
        for (let i = 0; i < 30 && (game.currentPlayer !== player1 || !game.stack.isEmpty()); i++) {
            stacked.push(...stackedEffects(game));
            await game.actions.resolveStack();
        }

        expect(stacked).not.toContain("r-glitch");
        expect((glitch.tags.copiedCards as ItemCard[]).map((c) => c.slug)).toEqual(["b2-flush"]);
    });
});

// Rules, Replacement Effects: if two replacement effects replace the same event, the affected player chooses their order.
describe("The affected player orders replacement effects", () => {
    const replacementsOnStack = (game: Game): ReplacementOnStack[] =>
        game.stack.elements.filter((e): e is ReplacementOnStack => e instanceof ReplacementOnStack);

    it("on damage: they go on the stack as a group, nothing above it, and the order is remembered", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-samson", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"] });
        const dryBaby = game.obtainCard("b2-dry_baby") as ItemCard; // damage you would take is reduced to 1
        const daddyHaunt = game.obtainCard("b2-daddy_haunt") as ItemCard; // take that much +1 damage instead
        game.cardHandler.addInPlay(player1, dryBaby);
        game.cardHandler.addInPlay(player1, daddyHaunt);
        game.entityHandler.addHealth(player1, 10, "other");
        game.entityHandler.heal(player1);

        game.entityHandler.dealDamage(player1, player1, { card: dryBaby, visualEffectBox: undefined }, 3);
        await game.actions.resolveStack();
        const group = replacementsOnStack(game);
        expect(group.map((e) => e.data.it)).toEqual([dryBaby, daddyHaunt]); // the top one applies first
        expect(group.every((e) => e.reordering?.ownerId === player1.id)).toBe(true);
        expect(game.actions.canActivate(player1.character, player1)).toMatchObject({ key: "error.replacementEffectsToOrder" });

        // Dry Baby first: 3 -> 1, then Daddy Haunt: 2.
        game.insertStackElementBefore(player1, group[0]!.stackId, "start");
        let hp = player1.currentHealthPoints;
        await game.actions.resolveStack();
        expect(game.stack.isEmpty()).toBe(true);
        expect(player1.currentHealthPoints).toBe(hp - 2);

        // Next time, that order is the default.
        game.entityHandler.dealDamage(player1, player1, { card: dryBaby, visualEffectBox: undefined }, 3);
        await game.actions.resolveStack();
        expect(replacementsOnStack(game).map((e) => e.data.it)).toEqual([daddyHaunt, dryBaby]);
        hp = player1.currentHealthPoints;
        await game.actions.resolveStack();
        expect(player1.currentHealthPoints).toBe(hp - 2);
    });

    it("on ¢: the player orders them when they come under the second one, and the gain applies them in that order", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-samson", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"] });
        const penny = game.obtainCard("b2-counterfeit_penny") as ItemCard; // gain that much +1¢ instead
        const bumBo = game.obtainCard("b2-bum_bo") as ItemCard; // this levels up by that much instead
        game.cardHandler.addInPlay(player1, penny);
        expect(replacementsOnStack(game)).toEqual([]);
        game.cardHandler.addInPlay(player1, bumBo);
        const group = replacementsOnStack(game);
        expect(group.map((e) => e.data.it)).toEqual([penny, bumBo]);

        // Counterfeit Penny first: 1 -> 2¢, then Bum-bo levels up by 2.
        game.insertStackElementBefore(player1, group[0]!.stackId, "start");
        await game.actions.resolveStack();
        expect(game.stack.isEmpty()).toBe(true);
        const coins = player1.coins;
        game.gainCoins(player1, 1, player1.character);
        expect(player1.coins).toBe(coins);
        expect(bumBo.counters.value("normal")).toBe(2);
        expect(game.stack.isEmpty()).toBe(true); // already ordered: not asked again
    });

    it("what is put on the stack while they wait for their order goes under them", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-samson", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"] });
        const penny = game.obtainCard("b2-counterfeit_penny") as ItemCard;
        const bumBo = game.obtainCard("b2-bum_bo") as ItemCard;
        game.cardHandler.addInPlay(player1, penny);
        game.cardHandler.addInPlay(player1, bumBo);
        const group = replacementsOnStack(game);
        expect(group.length).toBe(2);

        game.entityHandler.dealDamage(player1, player1, { card: penny, visualEffectBox: undefined }, 1);
        expect(game.stack.elements.slice(-2)).toEqual(group);
        expect(game.stack.peek()).toBeInstanceOf(ReplacementOnStack);
    });

    it("cleared from the stack, they don't apply and their event card stays where it is", async () => {
        const { game, player1 } = await setupTestGame({ characters: ["b2-samson", "b2-isaac"], monsters: ["b2-fly", "b2-fatty"] });
        const event = game.obtainCard("fsp2-holy_chest")!;
        let applied = 0;
        for (let i = 0; i < 2; i++) {
            const element = new ReplacementOnStack(game, { data: new EffectData(event, () => player1, []), apply: async () => { applied++; }, listener: null }, () => true);
            element.reordering = { groupId: "group", ownerId: player1.id };
            game.stack.push(element);
        }
        const discarded: unknown[] = [];
        const discard = game.cardHandler.discard.bind(game.cardHandler);
        game.cardHandler.discard = ((card: any, ...rest: any[]) => { discarded.push(card); return (discard as any)(card, ...rest); }) as any;
        game.stack.clear();
        expect(applied).toBe(0);
        expect(discarded).toEqual([]);
    });
});
