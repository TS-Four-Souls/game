import { describe, expect, it } from "bun:test";
import { ActionType, Bot, type UseItemAction } from "@/models/bots";
import type { ItemCard } from "@/models/cards";
import { customCardToEngineJson } from "@/models/customSets";
import type { CustomCard } from "@/shared/customCards";
import { mockGameSelections, playUntilTurnOf, setupTestGame } from "./testHelpers";

// The fuzz bots used a cheap ability over and over in a turn (fuzz set 900004: "[Paid Effect] Put a counter on this:
// At the end of the turn, this becomes a copy of …" 11 times, 11 delayed effects): long turns, and big stacks, that
// test nothing more. A bot uses one ability of one item Bot.MAX_SAME_ABILITY_USES_PER_TURN times a turn at most.
describe("a bot's uses of the same ability in a turn", () => {
    const item = (id: string, text: string[]) => customCardToEngineJson("bl", { id, type: "treasure", subtype: "ptreasure", effectOutcome: text,
        boxes: {}, i18n: { en: { name: id } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard);

    const setUp = async () => {
        const { game, player1, player2 } = await setupTestGame({ characters: ["b2-isaac", "b2-lilith"], customCards: [
            item("one", ["[Paid Effect] Put a counter on this: Gain 1¢."]),
            item("same", ["[Paid Effect] Put a counter on this: Gain 1¢."]),
            item("two", ["[Paid Effect] Put a counter on this: Gain 1¢.", "[Paid Effect] Put a counter on this: Loot 1."]),
        ] });
        await game.resolveEntireStack();
        mockGameSelections(game);
        const bot = new Bot(game, player1);
        const inPlay = (slug: string) => {
            const card = game.obtainCard(slug) as ItemCard;
            game.cardHandler.addInPlay(player1, card);
            return card;
        };
        /** The bot uses the item, if it may: the ability it chose, or null. */
        const use = async (card: ItemCard): Promise<number | "tap" | null> => {
            const action = bot.allActions.find(a => a.type === ActionType.USE_ITEM && (a as UseItemAction).item === card) as UseItemAction;
            if (!Bot.feasible(action, game) || !bot.chooseUse(action)) return null;
            const index = action.index;
            await action.execute(game);
            await game.resolveEntireStack();
            return index;
        };
        return { game, player1, player2: player2!, bot, inPlay, use };
    };

    it("is at most 3 for an ability, each item's apart, and 3 again the next turn", async () => {
        const { game, player1, player2, inPlay, use } = await setUp();
        expect(Bot.MAX_SAME_ABILITY_USES_PER_TURN).toBe(3);
        const one = inPlay("custom-bl-one");
        const other = inPlay("custom-bl-same"); // the same text
        await game.resolveEntireStack();
        for (let i = 0; i < 3; i++) expect(await use(one)).not.toBeNull();
        expect(await use(one)).toBeNull();
        expect(one.counters.value("normal")).toBe(3);
        expect(await use(other)).not.toBeNull(); // another item: its own uses
        await playUntilTurnOf(game, player2);
        await playUntilTurnOf(game, player1);
        expect(await use(one)).not.toBeNull();
        expect(one.counters.value("normal")).toBe(4);
    });

    it("counts each ability of an item apart: the other one is used once the first is at its limit", async () => {
        const { game, inPlay, use } = await setUp();
        const two = inPlay("custom-bl-two");
        await game.resolveEntireStack();
        const used: (number | "tap" | null)[] = [];
        for (let i = 0; i < 7; i++) used.push(await use(two));
        expect(used.at(-1)).toBeNull();
        const counts = new Map<unknown, number>();
        for (const index of used.slice(0, 6)) counts.set(index, (counts.get(index) ?? 0) + 1);
        expect([...counts.values()]).toEqual([3, 3]);
        expect(two.counters.value("normal")).toBe(6);
    });

    it("lets the bot choose another action once every ability of an item is at its limit", async () => {
        const { game, bot, inPlay, use } = await setUp();
        const one = inPlay("custom-bl-one");
        await game.resolveEntireStack();
        for (let i = 0; i < 3; i++) await use(one);
        for (let i = 0; i < 30; i++) {
            const action = bot.randomFeasibleAction;
            expect(action?.type === ActionType.USE_ITEM && (action as UseItemAction).item === one).toBe(false);
        }
    });
});
