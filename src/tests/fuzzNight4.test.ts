import { describe, expect, it } from "bun:test";
import type { Card, ItemCard, LootCard, MonsterCard, RoomCard, TreasureCard } from "@/models/cards";
import type { Game } from "@/models/game";
import type { Player } from "@/models/entities/player";
import { DiceRoll } from "@/models/stackElement";
import { effectParser } from "@/models/effects/parsing/effectParser";
import { EffectData, END_OF_TARGETS } from "@/models/types/cardTypes";
import { customCardToEngineJson } from "@/models/customSets";
import { TargetBuilder } from "@/models/targetBuilder";
import type { CustomCard } from "@/shared/customCards";
import { addAttackToYourNextAttackRollEffect, Lasting, lootDoubleThisTurnEffect, rollAndMayChangeNextRollForThis } from "@/models/effects/passiveEffect";
import { normalizeState } from "@/utils/loadGameFromLogs";
import { executeDebugPutRoomRequest } from "@/utils/gameRequestHelpers";
import { type GameSetupConfig, mockGameSelections, setupTestGame } from "./testHelpers";
import { alwaysChecks, listenerCallbacks, quiescentChecks } from "./regressions/fuzzChecks";

// Bugs found by the continuous fuzz nights of 2027-01-02, each reduced to the ability at fault.

const SETUP_SEED = "fuzz-night-2027-01-02";

function custom(id: string, type: string, subtype: string | undefined, effectOutcome: string[]): CustomCard {
    return { id, type, ...(subtype ? { subtype } : {}), effectOutcome, boxes: {}, i18n: { en: { name: id } }, count: 1, minimumPlayers: 1 } as unknown as CustomCard;
}

async function twoPlayers(customCards: GameSetupConfig["customCards"] = []) {
    const { game, player1, player2 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards });
    await game.resolveEntireStack();
    return { game, player1, player2: player2! };
}

/** Resolves the stack, what it logs as errors returned. */
async function resolveQuietly(game: Game): Promise<string[]> {
    const logged: string[] = [];
    const error = console.error;
    console.error = (...a: unknown[]) => { logged.push(a.map(String).join(" ")); };
    try { for (let i = 0; i < 60 && !game.stack.isEmpty(); i++) await game.actions.resolveStack(); } finally { console.error = error; }
    return logged;
}

describe("fuzz nights 2027-01-02", () => {
    // Set 914034: "At the end of the turn, …, then reroll each item you control. Ambush." on a loot card: once it ambushed,
    // "you" is the monster, which controls no item ("player.inPlay is undefined").
    it("\"reroll each item you control\" by a monster does nothing", async () => {
        const { game } = await twoPlayers();
        const monster = game.monsters[0]!;
        const data = new EffectData(monster.card, () => monster, []);
        expect(await effectParser("reroll each item you control", game).effectFunction(data)).toBe(true);
    });

    // Sets 945109 and 938284: "? Card" ("This copies one of that item's ↷ abilities") copying "[Tap Effect] Destroy a soul
    // you control: Choose another player. Roll- 1-3: Steal 4¢ from them." chose the cost's soul too, which the copy doesn't
    // pay: the roll read it as "them" ("from.loseCoins is not a function"). A copy pays no cost (rules, Copying an Ability).
    const THIEF = ["[Tap Effect] Destroy a soul you control:\nChoose another player. Roll-\n1-6: Steal 4¢ from them."];
    async function thiefGame(withSoul: boolean) {
        const { game, player1, player2 } = await twoPlayers([customCardToEngineJson("night4", custom("thief", "treasure", "atreasure", THIEF))]);
        const item = game.obtainCard("custom-night4-thief") as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        const soul = game.decks.monster.cards.find(c => c.soul > 0) as MonsterCard;
        if (withSoul) {
            game.cardHandler.takeFromZone(soul);
            game.cardHandler.addSoul(player1, soul);
        }
        (player2 as unknown as { _coin: number })._coin = 6;
        return { game, player1, player2, item, soul };
    }

    it("the ability itself pays its cost, then reads the player chosen", async () => {
        const { game, player1, player2, item, soul } = await thiefGame(true);
        const coins = player1.coins;
        const built = TargetBuilder.buildRandomValidTargets(game, player1, item, "inPlay") as { index: number | "tap"; targets: unknown[] };
        expect(built.targets).toEqual([soul, player2]);
        await game.actions.useCard("inPlay", player1, player1.inPlay.indexOf(item), built.targets as never[], built.index);
        expect(await resolveQuietly(game)).toEqual([]);
        expect(player1.souls).not.toContain(soul);
        expect(player1.coins).toBe(coins + 4);
        expect(player2.coins).toBe(2);
    });

    for (const withSoul of [true, false])
        it(`"? Card" copying it pays no cost and reads the player chosen (${withSoul ? "a soul to pay with" : "no soul"})`, async () => {
            const { game, player1, player2, item, soul } = await thiefGame(withSoul);
            mockGameSelections(game);
            const coins = player1.coins;
            const questionMark = game.obtainCard("fsp2-questionmark_card") as LootCard;
            game.cardHandler.addCardToHand(player1, questionMark);
            await game.actions.playCard(player1, player1.hand.playableCards.indexOf(questionMark), [item]);
            expect(await resolveQuietly(game)).toEqual([]);
            expect(player1.souls.includes(soul)).toBe(withSoul);
            expect(player1.coins).toBe(coins + 4);
            expect(player2.coins).toBe(2);
        });

    // Set 1048532: "Each time a player would roll a 2, choose one- … / Force that player to reroll it, then each other
    // player loots 2 and steal 4¢ from a player." — the option's targets were chosen all at once and read first: "it" was
    // the player chosen to steal from ("Expected a DiceRoll instance").
    it("an option chosen as it resolves reads the trigger's roll, then chooses its own player", async () => {
        const { game, player1, player2 } = await twoPlayers();
        const item = player1.inPlay[0]!;
        const two = new DiceRoll(game.random, player2, item);
        (player2 as unknown as { _coin: number })._coin = 6;
        const coins = player1.coins;
        game.select = async (_player: Player, _min: number, max: number, options: any[]) => {
            const option = options.find(o => typeof o?.description === "string" && o.description.toLowerCase().startsWith("force"));
            const chosen = option !== undefined ? [option] : options.filter(o => o === player2).slice(0, max);
            return { selected: chosen, remaining: options.filter(o => !chosen.includes(o)) };
        };
        const text = "choose one-\nloot 1.\nForce that player to reroll it, then steal 4¢ from a player.";
        let rerolled = 0;
        two.roll = () => { rerolled++; return two.value; };
        const logged: string[] = [];
        const error = console.error;
        console.error = (...a: unknown[]) => { logged.push(a.map(String).join(" ")); };
        try {
            expect(await effectParser(text, game, true).effectFunction(new EffectData(item, () => player1, [two]))).toBe(true);
        } finally { console.error = error; }
        expect(logged).toEqual([]);
        expect(rerolled).toBe(1);
        expect(player1.coins).toBe(coins + 4);
        expect(player2.coins).toBe(2);
    });
});

describe("fuzz nights 2027-01-02: targets after a paid loot card's cost", () => {
    // Set 1150322: "[Paid Effect] Give another non-eternal item you control to another player: Deal 1 damage to up to 4
    // monsters or players and recharge each item a player controls.", played with nobody to damage: the sentinel closing
    // the damage's targets (none) was taken for the cost's, and the damage took the player whose items were to be recharged
    // ("Target of rechargeEachItemsOfTargetEffect must be a Player").
    it("a first \"up to\" that took none keeps its sentinel: what follows reads its own target", async () => {
        const text = "[Paid Effect] Give another non-eternal item you control to another player:\nDeal 1 damage to up to 4 monsters or players and recharge each item a player controls.";
        const { game, player1, player2 } = await twoPlayers([customCardToEngineJson("night4", custom("upto", "loot", undefined, [text]))]);
        const given = game.obtainCard("b2-spoon_bender") as ItemCard;
        game.cardHandler.addInPlay(player1, given);
        const d6 = player1.inPlay.find(c => c.slug.endsWith("the_d6")) as ItemCard;
        d6.charged = false;
        const loot = game.obtainCard("custom-night4-upto") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        const hp = [player1.currentHealthPoints, player2.currentHealthPoints];
        await game.actions.playCard(player1, player1.hand.playableCards.indexOf(loot), [given, player2, END_OF_TARGETS, player1]);
        expect(await resolveQuietly(game)).toEqual([]);
        expect(player2.inPlay).toContain(given);
        expect(d6.charged).toBe(true);
        expect([player1.currentHealthPoints, player2.currentHealthPoints]).toEqual(hp);
    });
});

describe("fuzz nights 2027-01-02: a game loaded from its logs", () => {
    // Sets 956575, 1040930 and 1068865: a stack element targeting another ("Cancel the effect of a loot card being played")
    // shows that element's replacement group, numbered as the game goes: loading the game from its logs found the states
    // different ("stack[1].targets[0].payload.reordering.groupId").
    it("the replacement groups of the stack elements an element targets don't count", async () => {
        const { game, player1 } = await twoPlayers();
        const state = game.detailedStateJSON(player1);
        const withGroup = (groupId: string) => ({
            ...structuredClone(state),
            stack: [{ reordering: { groupId, ownerId: "p" }, targets: [{ type: "stackElement", payload: { reordering: { groupId, ownerId: "p" } } }] }],
        }) as unknown as typeof state;
        expect(normalizeState(withGroup("batch-1:B"))).toEqual(normalizeState(withGroup("batch-7:B")));
    });
});

describe("fuzz nights 2027-01-02: cheats", () => {
    // Set 961545: covering a room by cheat (debugPutRoom) during the end of a turn took its pending "apply conditional stat
    // modifier" elements off the stack, which emptied it: the rest of the end of the turn waited for a resolution that
    // never came, and the active player could attack meanwhile (a combat the turn's end then left half reset).
    it("covering a room whose pending elements were the whole stack lets what waited for an empty stack go on", async () => {
        const room = custom("souls", "room", undefined, ["When you control 1 or 2 souls, you have +3 [atk]."]);
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["b2-isaac", "b2-lilith"], customCards: [customCardToEngineJson("night4", room)], rooms: true });
        await game.resolveEntireStack();
        const mine = game.obtainCard("custom-night4-souls") as RoomCard;
        game.rooms!.forceRoomAtSlot(0, mine);
        await game.resolveEntireStack();
        const soul = game.decks.monster.cards.find(c => c.soul > 0) as MonsterCard;
        game.cardHandler.takeFromZone(soul);
        game.cardHandler.addSoul(player1, soul);
        expect(game.stack.elements.map(e => e.debugLogs).join()).toContain("Apply conditional stat modifier");
        let ran = false;
        void game.executeWhenStackSubset([], () => { ran = true; });
        expect(ran).toBe(false);
        const other = game.decks.room!.cards[0]!;
        await executeDebugPutRoomRequest(game, { card: other.jsonAPI, toCover: mine.jsonAPI } as never, player1);
        expect(game.stack.isEmpty()).toBe(true);
        expect(ran).toBe(true);
    });
});

describe("fuzz nights 2027-01-02: what an ability sets up for a while", () => {
    // Set 1135298: "… choose a player. Till end of turn, if they would loot any number of loot cards, loot double that
    // number instead." resolved, then its card changed control: as the turn ended, its badge was taken off the new
    // controller, who never had it, and stayed on the player it was shown on ("STALE TEMPORARY EFFECT").
    it("a badge comes off the player it was shown on, whoever controls the card as it ends", async () => {
        const { game, player1, player2 } = await twoPlayers();
        const item = player1.inPlay[0]!;
        const shown = [player1.temporaryEffects.length, player2.temporaryEffects.length];
        let controller: Player = player1;
        expect(lootDoubleThisTurnEffect(game)(new EffectData(item, () => controller, [player1]))).toBe(true);
        expect(player1.temporaryEffects).toHaveLength(shown[0]! + 1);
        controller = player2;
        game.emitter.emit("till:turn:end", { eventIssuer: player1 });
        expect([player1.temporaryEffects.length, player2.temporaryEffects.length]).toEqual(shown);
    });

    // Seen with it: "+N to your next attack roll this turn" kept its badge once used, and after its card changed control
    // added to the new controller's roll instead. What resolved is done: "you" is who it resolved for.
    it("\"+N to your next attack roll\" is used once, by who it resolved for, its badge going with it", async () => {
        const { game, player1, player2 } = await twoPlayers();
        const item = player1.inPlay[0]!;
        const shown = player1.temporaryEffects.length;
        let controller: Player = player1;
        expect(addAttackToYourNextAttackRollEffect(game, 2)(new EffectData(item, () => controller, []))).toBe(true);
        expect(player1.temporaryEffects).toHaveLength(shown + 1);
        controller = player2;
        const attackRoll = (issuer: Player): number => {
            const dice = { additionalDamageDealt: 0 };
            game.emitter.emit("on:attack:roll:modifier", { eventIssuer: issuer, dice } as never);
            return dice.additionalDamageDealt;
        };
        expect(attackRoll(player2)).toBe(0);
        expect(attackRoll(player1)).toBe(2);
        expect(player1.temporaryEffects).toHaveLength(shown);
        expect(attackRoll(player1)).toBe(0);
    });

    // Rewritten with it: "Roll: you may change your next roll this turn to this result" stopped listening as the turn
    // ended, by hand; a saved roll resolving after that (no turn ends with it on the stack, a guard) would have listened
    // for good, and the player's next roll thrown (its end-of-turn listener already gone).
    it("a roll saved for the next roll this turn, resolving once the turn ended, changes no roll", async () => {
        const { game, player1 } = await twoPlayers();
        const [item, other] = [player1.inPlay[0]!, player1.character!];
        expect(rollAndMayChangeNextRollForThis(game).effectFunction(new EffectData(item, () => player1, []))).toBe(true);
        game.emitter.emit("till:turn:end", { eventIssuer: player1 });
        expect(await resolveQuietly(game)).toEqual([]);
        expect(() => game.rollDice(player1, other)).not.toThrow();
        expect(game.stack.elements.map(e => e.debugLogs).join()).not.toContain("Choose the result");
    });

    it("once it ended, nothing more is listened to, and what it would undo is undone at once", async () => {
        const { game, player1 } = await twoPlayers();
        const lasting = new Lasting(game);
        lasting.end();
        let heard = 0, undone = 0;
        lasting.on("till:turn:end", () => { heard++; }).atEnd(() => { undone++; });
        expect(undone).toBe(1);
        game.emitter.emit("till:turn:end", { eventIssuer: player1 });
        lasting.end();
        expect([heard, undone]).toEqual([0, 1]);
    });
});

describe("fuzz nights 2027-01-02: an HP stat under 0", () => {
    // Sets 1046204 and 1203379: "-N [hp]" taking a player's HP stat under 0 took their HP there too ("HP out of range
    // Player 1: -1/-1"), and healing in full put them back there.
    it("leaves no HP, healed or not", async () => {
        const { player1 } = await twoPlayers();
        player1.addHealthPoints(-(player1.healthPoints + 1));
        expect([player1.currentHealthPoints, player1.healthPoints]).toEqual([0, -1]);
        player1.heal("full");
        expect(player1.currentHealthPoints).toBe(0);
        player1.heal(3);
        expect(player1.currentHealthPoints).toBe(0);
    });
});

describe("fuzz nights 2027-01-02: a loot card's effect chosen twice", () => {
    // Set 1224730: "[Paid Effect] Destroy an item you control: Cancel the effect of an active item or loot card being
    // played, then change a number in the effect text of a card in play or loot being played by 2 …" with X. Wheel Of
    // Fortune's effect chosen for both: cancelled, it was rebuilt "in its place" on the stack (at index -1), and its card
    // lost ("ZONE MARKER b2-x_wheel_of_fortune marked stack:139 but its effect is no longer on the stack").
    it("cancelled by the first part, it is no longer a loot being played: the second changes nothing", async () => {
        const text = "[Paid Effect] Destroy an item you control:\nCancel the effect of an active item or loot card being played, then change a number in the effect text of a card in play or loot being played by 2 till end of turn. The number can't go below 2 or above 2.";
        const { game, player1 } = await twoPlayers([customCardToEngineJson("night4", custom("renumber", "loot", undefined, [text]))]);
        mockGameSelections(game);
        const spoon = game.obtainCard("b2-spoon_bender") as ItemCard;
        game.cardHandler.addInPlay(player1, spoon);
        const wheel = game.obtainCard("b2-x_wheel_of_fortune") as LootCard;
        const renumber = game.obtainCard("custom-night4-renumber") as LootCard;
        game.cardHandler.addCardToHand(player1, wheel);
        game.cardHandler.addCardToHand(player1, renumber);
        const text0 = [...wheel.effectOutcomes];
        player1.addLootPlay(1);
        await game.actions.playCard(player1, player1.hand.playableCards.indexOf(wheel), []);
        const played = game.stack.elements.at(-1)!;
        expect((played as unknown as { card: unknown }).card).toBe(wheel);
        await game.actions.playCard(player1, player1.hand.playableCards.indexOf(renumber), [spoon, played, played]);
        expect(await resolveQuietly(game)).toEqual([]);
        expect(Object.keys(game.stack.elements)).toEqual([]);
        expect(wheel.effectOutcomes).toEqual(text0);
        expect([...quiescentChecks(game, new Set([spoon, wheel, renumber])), ...alwaysChecks(game)]).toEqual([]);
    });
});

describe("fuzz nights 2027-01-02: Golden Trinket copying an item that became a copy of a loot card's item", () => {
    // Set 1119776: an item that became a copy of "This becomes an item with "Each time you lose a soul, …"" had a gold
    // counter. Golden Trinket's copy of it was made as that loot card, not as its item: the triggered ability was
    // activated as the trinket's ↷ ability ("Choose a card to use its effect."), one more listener at each use, and none
    // once the trinket came back from a change of control ("ROUNDTRIP control r-golden_trinket").
    const SOUL_ITEM = "This becomes an item with \"Each time you lose a soul, till end of turn, each player has 4+ [dc] and can be attacked.\"\nGain it.";
    it("has its triggered ability, once, whoever controls it", async () => {
        const { game, player1, player2 } = await twoPlayers([customCardToEngineJson("night4", custom("soulitem", "loot", undefined, [SOUL_ITEM]))]);
        mockGameSelections(game);
        const soulListeners = () => (listenerCallbacks(game).get("on:soul:removed") ?? []).length;
        const trinket = game.obtainCard("r-golden_trinket") as ItemCard;
        game.cardHandler.addInPlay(player1, trinket); // before the others: its gold counter goes nowhere
        await game.resolveEntireStack();
        const loot = game.obtainCard("custom-night4-soulitem") as LootCard;
        game.cardHandler.addCardToHand(player1, loot);
        await game.actions.playCard(player1, player1.hand.playableCards.indexOf(loot), []);
        await game.resolveEntireStack();
        expect(player1.inPlay).toContain(loot);
        const copy = game.obtainCard("b2-spoon_bender") as ItemCard;
        game.cardHandler.addInPlay(player1, copy);
        copy.becomesCopyOf(loot, card => game.cardHandler.attachEffectsToCard(card, true), undefined, true);
        copy.resubscribe(() => player1);
        expect(soulListeners()).toBe(2);
        game.cardHandler.addToCounter(player1, copy, "golden", 1);
        const gained = () => (trinket.tags.copiedCards ?? []) as ItemCard[];
        expect(gained().map(c => c.tags.copiedFrom)).toEqual([copy]);
        expect(gained()[0]!.activeEffectList).toEqual([]);
        expect(soulListeners()).toBe(3);
        for (const [from, to] of [[player1, player2], [player2, player1]] as const) {
            game.cardHandler.removeInPlay(from, trinket, false, true);
            game.cardHandler.addInPlay(to, trinket, true);
            expect(soulListeners()).toBe(3);
        }
    });
});

describe("fuzz nights 2027-01-02: a card that became a copy twice", () => {
    // Set 845641: an eternal item ("Each time another player loots, … reveal one. This becomes a copy of the revealed
    // card till end of turn.") became a copy of a treasure, then of another as the players looted their starting hands:
    // the card it really is (its "parent", shown to the players) was the first treasure's ("COPIES extra c9").
    it("still is the card it was first, till its copies end", async () => {
        const { game, player1 } = await twoPlayers();
        const card = game.obtainCard("b2-spoon_bender") as ItemCard;
        game.cardHandler.addInPlay(player1, card);
        const attach = (c: Card) => game.cardHandler.attachEffectsToCard(c, true);
        const first = card.becomesCopyOf(game.obtainCard("b2-lucky_foot")!, attach);
        expect([card.slug, card.parentCard]).toEqual(["b2-lucky_foot", "b2-spoon_bender"]);
        const second = card.becomesCopyOf(game.obtainCard("fsp2-1_up")!, attach);
        expect([card.slug, card.parentCard]).toEqual(["fsp2-1_up", "b2-spoon_bender"]);
        second.restore();
        expect([card.slug, card.parentCard]).toEqual(["b2-lucky_foot", "b2-spoon_bender"]);
        first.restore();
        expect([card.slug, card.parentCard ?? null]).toEqual(["b2-spoon_bender", null]);
    });
});

describe("fuzz nights 2027-01-01 and 02: a card flipped as the game is set up", () => {
    // Sets 880825, 1090867 and 1174508: an eternal card "If this has 3+ counters, flip it." and "This starts with 3
    // counters." entered play with its counters as the game was set up: flipping it was refused ("Game not started"), and
    // the game never started.
    it("an eternal item starting with the counters that flip it: the game starts", async () => {
        const hero = { ...custom("hero", "character", undefined, ["[Tap Effect] Gain 1¢."]), stats: { healthPoints: 2, attackPoints: 1 }, eternalCard: "relic" } as unknown as CustomCard;
        const relic = custom("relic", "eternal", undefined, ["If this has 3+ counters, flip it.", "This starts with 3 counters."]);
        const { game, player1 } = await setupTestGame({ randomSeed: SETUP_SEED, characters: ["custom-night4-hero", "b2-isaac"], customCards: [customCardToEngineJson("night4", hero), customCardToEngineJson("night4", relic)] });
        await game.resolveEntireStack();
        const mine = player1.inPlay.find(c => c.slug === "custom-night4-relic");
        expect(mine?.counters.value("normal")).toBe(3);
        expect(game.turnHandler.isInitialized).toBe(true);
    });
});

describe("fuzz nights 2027-01-02: an item gaining the abilities of a shop item", () => {
    // Set 1248545: "[Paid Effect] Pay 1 [hp]: Choose another player. They choose a shop item. This gains the abilities of
    // that item till end of turn." gave the abilities to the player who chose the item, till the end of their own turn:
    // they had Belly Button's extra loot play on their turn (a change of control and back gave it to the controller).
    const GAIN = "this gains the abilities of that item ";
    const belly = "b2-belly_button"; // "You may play an additional loot card on your turn."

    /** Player 1 controls the custom item with the ability, a Belly Button is the shop item. */
    async function gainer(ability: string) {
        const { game, player1, player2 } = await twoPlayers([customCardToEngineJson("night4", custom("gainer", "eternal", undefined, [ability]))]);
        mockGameSelections(game);
        const item = game.obtainCard("custom-night4-gainer") as ItemCard;
        game.cardHandler.addInPlay(player1, item);
        game.shop.setSlots([[game.obtainCard(belly) as TreasureCard]]);
        const gained = () => ((item.tags.copiedCards ?? []) as ItemCard[]).map(c => (c.tags.copiedFrom as ItemCard).slug);
        const activate = async () => {
            const built = TargetBuilder.buildRandomValidTargets(game, player1, item, "inPlay") as { index: number | "tap"; targets: unknown[] };
            await game.actions.useCard("inPlay", player1, player1.inPlay.indexOf(item), built.targets as never[], built.index);
            expect(await resolveQuietly(game)).toEqual([]);
            expect(gained()).toEqual([belly]);
        };
        /** Ends the turn, everything resolved, till the next player's turn started. */
        const nextTurn = async () => {
            await game.endTurn();
            for (let i = 0; i < 60 && !game.stack.isEmpty(); i++) await game.actions.resolveStack();
        };
        return { game, player1, player2, gained, activate, nextTurn };
    }

    it("chosen by another player, the abilities are still its controller's, till the end of this turn", async () => {
        const { game, player1, player2, gained, activate, nextTurn } = await gainer(`[Paid Effect] Pay 1 [hp]:\nChoose another player. They choose a shop item. ${GAIN}till end of turn.`);
        const plays = [player1.remainingLootPlay, player2.remainingLootPlay];
        await activate();
        expect([player1.remainingLootPlay, player2.remainingLootPlay]).toEqual([plays[0]! + 1, plays[1]!]);
        await nextTurn();
        expect(game.currentPlayer).toBe(player2);
        expect(gained()).toEqual([]);
    });

    it("gained on another player's turn, \"till end of turn\" ends with that turn", async () => {
        const { game, player1, player2, gained, activate, nextTurn } = await gainer(`[Paid Effect] Pay 1 [hp]:\nChoose a shop item. ${GAIN}till end of turn.`);
        await nextTurn();
        expect(game.currentPlayer).toBe(player2);
        await activate();
        await nextTurn();
        expect(game.currentPlayer).toBe(player1);
        expect(gained()).toEqual([]);
    });
});
