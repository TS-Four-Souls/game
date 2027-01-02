/**
 * Effect catalogue (CUSTOM_CARDS_PLAN.md §4): the building blocks of a custom card's abilities and the rules that join
 * them. The card maker builds abilities as trees of these blocks; `renderAbility` turns a tree into the canonical
 * English text that goes into `effectOutcome`, `validateAbility` tells whether the engine runs it correctly, and
 * `validateCard` what the abilities of a card need from each other (a level, being attacked).
 *
 * - Leaves (effectCatalogueLeaves.ts, generated): the texts the parser knows, with where each one works. Each was run
 *   in a game from each kind of card, with its targets chosen on activation and on resolve (scripts/effectCatalogue.ts).
 * - Triggers: "each time ...", "at the end of your turn, ..." in front of an effect, on a passive ability.
 * - Logic: "you may", "choose one-", a roll's results, "then", ". ", "and", "if you do", "otherwise", and "choose a
 *   player, then …", which says who "them" is; "[LVn Effect]" before a passive ability; "at the end of the turn, …" and
 *   "till end of turn, each time …" inside an ability that resolves, "if a non-active player died, …".
 * - Cards that become items: "this becomes an item with "…"" (a loot card, an event, a monster as it dies), and an event
 *   that becomes an item as it enters play, with the item's abilities (abilityKind).
 * - A soul's ability: "while you control this soul, …" before a lasting ability or a trigger, on a monster that gives a
 *   soul.
 * - Costs: before the effect of a $ ability, or of a ↷ ability with a cost.
 *
 * Besides what the engine runs, the rules keep the text realistic: "it", "them" and "that player" only once the text
 * says who or what they are (REFERS_BACK, the "choose" node), "this" only on a card it fits (THIS_IS), no roll or choice
 * made by a monster, no trigger inside a trigger.
 *
 * Tested by src/tests/effectCatalogue.test.ts: every block renders, parses and runs, every trigger fires, every "them"
 * runs after each choice, and random abilities built by the rules parse and run. scripts/effectCatalogueCoverage.ts
 * counts the official abilities the blocks rebuild. Shared with the client (copy to front-astro/src/shared/ with the
 * card maker, M7).
 */
import type { SerializedTranslation } from "./api";
import { CUSTOM_CARD_LIMITS, customIssue, issueList, ONE_TAP_ABILITY, type CustomCard, type IssueValue } from "./customCards";
import { LEAVES } from "./effectCatalogueLeaves";

/* Contexts */

/**
 * Who "you" and "this" are as an ability runs:
 * - "p": a card a player controls (treasure, eternal, character, trinket, a curse on them); for a room, the active player;
 * - "l": a loot card being played;
 * - "e": an event (a monster card that isn't attacked), for the active player;
 * - "m": a monster in a slot: "this" is the monster, and it isn't a player.
 * A room is "p", but where a leaf works on a room was run from a room in play: "o" in `works`. A trinket is "p" too: "t"
 * in `works` where only a trinket was seen to run it ("return this to your hand").
 */
export type Family = "p" | "l" | "e" | "m";
/**
 * When targets are chosen: "s" as the ability is put on the stack (↷, $, loot), "r" as it resolves (triggers, events,
 * "you may", rolls). "a": as the result of a roll the active player makes from a monster (a mode of its own, audited apart).
 */
export type Mode = "s" | "r" | "a";
/**
 * What a trigger gives its effect ("they", "them", "it", "that player"): a player, a monster, a dice roll, the ¢ being
 * gained ("c": "gain double the number of ¢ you would've gained"), the damage being dealt ("i": "add 1 to that instance of
 * damage").
 */
export type Referent = "p" | "m" | "d" | "c" | "i";

/** [min, max, what it counts]. */
export type Slot = readonly [number, number, string];

export interface Leaf {
    id: string;
    /** Canonical English, lowercase. {0}, {1}…: numbers. "X" stays as written ("loot X, where X is …"). */
    text: string;
    slots?: readonly Slot[];
    /** "static": lasts while its card is in play ("this can't be attacked"). Only a passive ability on its own. */
    kind?: "static";
    /** Family + mode where it works on its own, e.g. "ps pr ls lr er"; "o" for a room (run from a room in play), "t" a trinket. */
    works: string;
    /** Family + referent where it works with a trigger's referent only, e.g. "pp mp" ("steal 1¢ from them"). */
    needs?: string;
    /** Referents it would take as its target instead of letting its controller choose: not under such a trigger. */
    presetBy?: string;
    category: string;
    /** Official abilities using it, and one of their cards. */
    official: number;
    seen?: string;
}

export interface Trigger {
    id: string;
    /** Canonical English up to its effect, lowercase, e.g. "each time a player rolls a {0}, ". */
    text: string;
    slots?: readonly Slot[];
    /** The cards it can be on: "p" (a card a player controls, a room, a curse), "m" (a monster in a slot), or both. */
    on: string;
    /** Only on these kinds of card (see `cardKind`). */
    cards?: readonly CardKind[];
    /** Its effect runs for this family instead of the card's ("they": the player who did it). */
    as?: Family;
    /** "they …": its effect is written after "they", so it starts with a verb. */
    they?: boolean;
    /** With `they`: "they may …", "they must …" are read as "you may …", "you must …" for that player. */
    theyMay?: boolean;
    /** The parser reads it only when its effect doesn't say " or " (it would be "would roll a 1 or 2"). */
    noOr?: boolean;
    /** With `they`: the parser reads the effect with each "they" as "you" (parseTheyEffect), so it can't say "they" itself. */
    theyAsYou?: boolean;
    /** What it gives its effect ("them", "it"). */
    gives?: Referent;
    /** With `as`: an effect that starts with "this" stays the card's ("…, this heals 2 [hp]"). */
    thisStays?: boolean;
    official: number;
}

export interface Cost {
    id: string;
    /** "{0} counters": "counter" when the number is 1. */
    text: string;
    slots?: readonly Slot[];
    /** The only effects it can pay for: they read what it did ("if 3+ counters were removed"). */
    only?: readonly string[];
    official: number;
}

/* Triggers. `gives` and that each one fires are checked by the catalogue test. */

const D6: Slot = [1, 6, "dice"];

export const TRIGGERS: readonly Trigger[] = [
    // Turns
    { id: "start-of-your-turn", text: "at the start of your turn, ", on: "p", official: 25 },
    { id: "as-your-turn-starts", text: "as your turn starts, ", on: "p", official: 2 },
    { id: "end-of-your-turn", text: "at the end of your turn, ", on: "p", official: 36 },
    { id: "as-your-turn-ends", text: "as your turn ends, ", on: "p", official: 1 },
    // "You" is then the player whose turn it is: only on cards where "you" already is (a room), or a monster.
    { id: "start-of-each-turn", text: "at the start of each turn, ", on: "pm", cards: ["room", "monster"], as: "p", official: 6 },
    { id: "end-of-each-turn", text: "at the end of each turn, ", on: "pm", cards: ["room", "monster"], as: "p", official: 6 },
    // "You" stays the card's: the active player for a room, the monster for a monster ("put this into discard").
    { id: "end-of-the-turn", text: "at the end of the turn, ", on: "pm", cards: ["room", "monster"], official: 11 },
    // Damage
    { id: "you-take-damage", text: "each time you take damage, ", on: "p", official: 12 },
    { id: "you-deal-damage", text: "each time you deal damage, ", on: "p", official: 1 },
    { id: "you-deal-combat-damage", text: "each time you deal combat damage, ", on: "p", official: 2 },
    { id: "you-deal-combat-damage-to-monster", text: "each time you deal combat damage to a monster, ", on: "p", official: 3 },
    { id: "you-deal-combat-damage-on-roll", text: "each time you deal combat damage to a monster on an attack roll of {0}, ", slots: [D6], on: "p", official: 1 },
    { id: "you-take-combat-damage-on-roll", text: "each time you take combat damage from a monster or player on an attack roll of {0}, ", slots: [D6], on: "p", gives: "m", official: 1 },
    // Its effect is given the damage ("add 1 to that instance of damage", "prevent that damage").
    { id: "you-would-deal-damage", text: "each time you would deal damage to a monster or player, ", on: "p", gives: "i", official: 1 },
    // "You" is then the monster that took damage.
    { id: "a-monster-takes-damage", text: "each time a monster takes damage, ", on: "m", official: 1 },
    { id: "this-takes-damage", text: "each time this takes damage, ", on: "m", official: 14 },
    { id: "this-takes-combat-damage", text: "each time this takes combat damage, ", on: "m", official: 2 },
    { id: "this-takes-combat-damage-on-roll", text: "each time this takes combat damage on an attack roll of {0}, ", slots: [D6], on: "m", official: 1 },
    { id: "this-deals-damage", text: "each time this deals damage, ", on: "m", official: 1 },
    { id: "this-deals-combat-damage", text: "each time this deals combat damage, ", on: "m", official: 6 },
    { id: "this-deals-combat-damage-to-a-player", text: "each time this deals combat damage to a player, they ", on: "m", as: "p", they: true, official: 3 },
    { id: "this-deals-damage-to-a-player", text: "each time this deals damage to a player, they ", on: "m", as: "p", they: true, theyAsYou: true, official: 1 },
    // "You" is the player who deals it: "each time this would take damage, prevent it then roll-" (they roll).
    { id: "this-would-take-damage", text: "each time this would take damage, prevent it then ", on: "m", as: "p", official: 1 },
    // Deaths and kills
    { id: "you-die", text: "each time you die, ", on: "p", official: 12 },
    { id: "you-die-after-penalties", text: "each time you die, after paying penalties, ", on: "p", official: 0 },
    { id: "you-die-before-penalties", text: "each time you die, before paying penalties, ", on: "p", official: 3 },
    { id: "when-you-die-before-penalties", text: "when you die, before paying penalties, ", on: "p", official: 5 },
    { id: "when-you-die", text: "when you die, ", on: "p", official: 1 },
    // Before the death: its effect may prevent it ("prevent death").
    { id: "when-you-would-die", text: "when you would die, ", on: "p", official: 1 },
    { id: "each-time-you-would-die", text: "each time you would die, ", on: "p", official: 1 },
    { id: "you-would-die-on-your-turn", text: "when you would die on your turn, ", on: "p", official: 1 },
    { id: "you-kill-a-monster", text: "each time you kill a monster, ", on: "p", official: 5 },
    { id: "you-kill-a-player", text: "each time you kill a player, ", on: "p", official: 1 },
    { id: "you-kill-a-monster-or-player", text: "each time you kill a monster or player, ", on: "p", official: 1 },
    { id: "first-kill-on-your-turn", text: "the first time you kill a monster on your turn, ", on: "p", official: 1 },
    { id: "a-monster-dies", text: "each time a monster dies, ", on: "pm", official: 11 },
    { id: "another-player-dies", text: "each time another player dies, ", on: "p", official: 3 },
    { id: "a-player-is-killed-by-another", text: "each time a player is killed by another player, ", on: "p", official: 1 },
    { id: "this-dies", text: "when this dies, ", on: "m", official: 58 },
    { id: "this-dies-after-rewards", text: "when this dies, after gaining rewards, ", on: "m", official: 0 },
    { id: "this-dies-on-roll", text: "when this dies on an attack roll of {0}, ", slots: [D6], on: "m", official: 2 },
    { id: "this-kills-a-player", text: "each time this kills a player, ", on: "m", official: 1 },
    { id: "a-monster-or-player-dies", text: "each time a monster or player dies, ", on: "pm", official: 3 },
    // Attacks
    { id: "you-declare-an-attack", text: "each time you declare an attack, ", on: "p", official: 3 },
    { id: "you-declare-an-attack-before-choosing", text: "each time you declare an attack, before choosing what to attack, ", on: "p", official: 1 },
    { id: "you-miss-an-attack-roll", text: "each time you miss an attack roll, ", on: "p", official: 2 },
    { id: "you-roll-an-attack-roll-of", text: "each time you roll an attack roll of {0}, ", slots: [D6], on: "p", official: 2 },
    // On a room that can be attacked too (Gus): see validateCard.
    { id: "attack-declared-on-this", text: "when an attack is declared on this, ", on: "pm", cards: ["monster", "room"], official: 6 },
    { id: "attacking-player-misses", text: "each time the attacking player misses an attack roll, ", on: "m", official: 2 },
    // "When …": "you" is the attacking player.
    { id: "when-attacking-player-misses", text: "when the attacking player misses an attack roll, ", on: "m", as: "p", official: 1 },
    { id: "when-attacking-player-rolls", text: "when the attacking player rolls an attack roll of {0}, ", slots: [D6], on: "m", as: "p", official: 2 },
    { id: "attacking-player-activates-an-item", text: "each time the attacking player activates an item, they ", on: "m", as: "p", they: true, official: 1 },
    { id: "attacking-player-rolls", text: "each time the attacking player rolls an attack roll of {0}, they ", slots: [D6], on: "m", as: "p", they: true, theyMay: true, official: 13 },
    // "You" is the attacking player, unless the effect is the monster's ("this heals 2 [hp]").
    { id: "attacking-player-rolls-of", text: "each time the attacking player rolls an attack roll of {0}, ", slots: [D6], on: "m", as: "p", thisStays: true, official: 7 },
    // Rolls
    { id: "a-player-rolls", text: "each time a player rolls a {0}, ", slots: [D6], on: "pm", gives: "d", official: 28 },
    { id: "a-player-rolls-they", text: "each time a player rolls a {0}, they ", slots: [D6], on: "pm", as: "p", they: true, theyMay: true, official: 0 },
    { id: "the-active-player-rolls", text: "when the active player rolls a {0}, ", slots: [D6], on: "pm", official: 0 },
    { id: "you-roll-the-same-twice", text: "each time you roll the same result twice in a row on each of your turns, ", on: "p", official: 1 },
    { id: "a-player-rolls-the-same-twice", text: "each time a player rolls the same result twice in a row on the same turn, ", on: "pm", official: 1 },
    // Before the roll: its effect is given the dice ("you may force that player to reroll it").
    { id: "a-player-would-roll", text: "each time a player would roll a {0}, ", slots: [D6], on: "pm", gives: "d", noOr: true, official: 2 },
    // Items, shop, souls
    { id: "you-activate-an-item", text: "each time you activate an item, ", on: "p", official: 2 },
    { id: "a-player-activates-an-item", text: "each time a player activates an item, they ", on: "pm", as: "p", they: true, official: 1 },
    { id: "you-purchase", text: "each time you purchase a shop item, ", on: "p", official: 1 },
    { id: "you-declare-a-purchase-before-choosing", text: "each time you declare a purchase, before choosing what to purchase , ", on: "p", official: 1 },
    // Its effect is given the ¢ (as [n]): "gain double the number of ¢ you would've gained" replaces the gain.
    { id: "first-coin-gain-on-your-turn", text: "the first time you would gain ¢ on each of your turns, ", on: "p", gives: "c", official: 1 },
    { id: "you-gain-a-soul", text: "each time you gain or are given a soul, ", on: "p", official: 1 },
    // Each of these is ignored while its own effect resolves: "each time you loot, loot 1" loots once, not forever.
    { id: "you-loot", text: "each time you loot, ", on: "p", official: 0 },
    { id: "you-play-a-loot-card", text: "each time you play a loot card, ", on: "p", official: 0 },
    { id: "you-gain-coins", text: "each time you gain ¢, ", on: "p", official: 0 },
    { id: "you-lose-coins", text: "each time you lose ¢, ", on: "p", official: 0 },
    { id: "you-lose-a-soul", text: "each time you lose a soul, ", on: "p", official: 0 },
    { id: "you-gain-a-treasure", text: "each time you gain a treasure, ", on: "p", official: 0 },
    { id: "your-item-is-destroyed", text: "each time an item you control is destroyed, ", on: "p", official: 0 },
    { id: "you-discard-a-loot-card", text: "each time you discard a loot card, ", on: "p", official: 0 },
    { id: "another-player-loots", text: "each time another player loots, ", on: "p", official: 0 },
    { id: "another-player-plays-a-loot-card", text: "each time another player plays a loot card, ", on: "p", official: 0 },
    { id: "you-gain-or-purchase-this", text: "when you gain or purchase this, ", on: "p", cards: ["item"], official: 5 },
    // This card
    { id: "enters-play", text: "when this enters play, ", on: "pm", cards: ["item", "room", "trinket", "monster"], official: 12 },
    { id: "this-reaches-hp", text: "when this reaches {0} [hp] , ", slots: [[1, 9, "hp"]], on: "m", official: 1 },
    { id: "nth-counter", text: "when the {0} counter is put on this, ", slots: [[2, 12, "counters"]], on: "pm", official: 4 },
    { id: "counter-put-on-this", text: "each time a counter is put on this, ", on: "pm", official: 0 },
];

/* Costs, before ":" in a $ ability or a ↷ ability with a cost. */

export const COSTS: readonly Cost[] = [
    { id: "pay-coins", text: "pay {0}¢", slots: [[1, 20, "coins"]], official: 17 },
    { id: "remove-counters", text: "remove {0} counters from this", slots: [[1, 10, "counters"]], official: 12 },
    { id: "remove-counters-or-more", text: "remove {0} or more counters from this", slots: [[1, 10, "counters"]], only: ["loot-x-if-x-counters-were-removed-deal-x-damage-to-a-monster-ins"], official: 1 },
    { id: "discard-a-loot-card", text: "discard a loot card", official: 10 },
    { id: "destroy-this", text: "destroy this", official: 4 },
    { id: "remove-a-counter", text: "remove a counter from this", official: 3 },
    { id: "pay-hp", text: "pay {0} [hp]", slots: [[1, 3, "hp"]], official: 3 },
    { id: "discard-loot-cards", text: "discard {0} loot cards", slots: [[2, 4, "loot"]], official: 1 },
    { id: "discard-your-hand", text: "discard your hand", official: 1 },
    { id: "destroy-an-item", text: "destroy an item you control", official: 1 },
    { id: "destroy-items", text: "destroy {0} items you control", slots: [[2, 3, "items"]], official: 1 },
    { id: "give-an-item", text: "give another non-eternal item you control to another player", official: 1 },
    { id: "take-damage", text: "take {0} damage", slots: [[1, 3, "damage"]], official: 0 },
    { id: "put-a-counter", text: "put a counter on this", official: 0 },
    { id: "put-counters", text: "put {0} counters on this", slots: [[2, 5, "counters"]], official: 0 },
    { id: "destroy-a-soul", text: "destroy a soul you control", official: 0 },
];

/* Cards */

/**
 * What abilities a card can have, from its type:
 * - item: treasure, eternal, character: ↷, $, static, trigger;
 * - trinket: a loot card that stays in play: static, trigger;
 * - loot: a loot card that is played: its effect, or a $ ability;
 * - room: $, static, trigger ("you" is the active player);
 * - monster: static, trigger ("this" is the monster);
 * - event: its effect, for the active player; or, when it becomes an item as it enters play (Golden Idol), the item's
 *   abilities (abilityKind);
 * - curse: static, trigger, for the player it curses.
 */
export type CardKind = "item" | "trinket" | "loot" | "room" | "monster" | "event" | "curse";

export function cardKind(card: Pick<CustomCard, "type"> & { subtype?: string; trinket?: boolean }): CardKind {
    switch (card.type) {
        case "loot": return card.trinket ? "trinket" : "loot";
        case "room": return "room";
        case "monster": return card.subtype === "curse" ? "curse" : card.subtype === "gevent" || card.subtype === "bevent" ? "event" : "monster";
        default: return "item";
    }
}

export const CARD_FAMILY: Record<CardKind, Family> = { item: "p", trinket: "p", loot: "l", room: "p", monster: "m", event: "e", curse: "p" };
export const CARD_ABILITIES: Record<CardKind, readonly AbilityNode["kind"][]> = {
    item: ["tap", "paid", "static", "trigger", "level"],
    trinket: ["static", "trigger"],
    loot: ["play", "paid"],
    room: ["paid", "static", "trigger"],
    monster: ["static", "trigger", "soul"],
    event: ["event", "entersAsItem"],
    curse: ["static", "trigger"],
};

/* Trees */

export interface Numbers { n?: number[] }
export type EffectNode =
    | { kind: "leaf"; id: string } & Numbers
    | { kind: "youMay"; effect: EffectNode }
    /** 2 to 4 options, each a leaf on one line. */
    | { kind: "chooseOne"; options: EffectNode[] }
    /**
     * Faces 1 to 6, in order, each at most once. "activePlayer": "the active player rolls-", how a monster has a roll made.
     * `times`: "roll 3 times-", each roll's result happens.
     */
    | { kind: "roll"; by?: "activePlayer"; times?: number; results: { from: number; to: number; effect: EffectNode }[] }
    /**
     * "A, then B" (B's targets are chosen with A's), "A. B" (B's as it happens), or "A and B" (B when A happened, its
     * targets chosen with A's: "loot 1 and discard a loot card").
     */
    | { kind: "sequence"; link: "then" | "period" | "and"; parts: EffectNode[] }
    /** "A. If you do, B." / "A. Otherwise, B.": B when A happened, or didn't. */
    | { kind: "conditional"; link: "ifYouDo" | "otherwise"; first: EffectNode; second: EffectNode }
    /**
     * "Choose a player, then A" / "Choose a player. A" / "Choose another player. A" / "Choose a player or monster, then A":
     * A is about the chosen one ("steal 1¢ from them", "that player dies"). "Another player" takes a new sentence.
     * `they`: "Choose another player. They gain 5¢.": A is done by the chosen player, as "you".
     */
    | { kind: "choose"; who: Chosen; link: "then" | "period"; effect: EffectNode; they?: boolean }
    /**
     * "At the end of the turn, A": A happens once, at the end of this turn (Plan C: "Destroy this. If you do, kill a
     * monster. At the end of the turn, kill all players."). `played`: "at the end of the turn this was played, A", on a
     * loot card (Murder). Everything after it in the text is A.
     */
    | { kind: "atEndOfTurn"; played?: boolean; effect: EffectNode }
    /** "Till end of turn, each time a player rolls an attack roll of 1 or 2, A" (Lemon Mishap): A each time, this turn. */
    | { kind: "tillEndOfTurn"; n?: number[]; effect: EffectNode }
    /** "If a non-active player died, A" (Murder): A only if one is dead, which a player is till the end of the turn. */
    /**
     * "If you have 10¢ or more, A" (CONDITIONS): A only then. `otherwise`: "… A. Otherwise, B": B when it isn't so.
     */
    | { kind: "condition"; id: string; effect: EffectNode; otherwise?: EffectNode } & Numbers
    /**
     * "Each other player loses 1¢" (SUBJECT_TEXT): an effect written for "you" (a leaf, `eachText`), done by each of them
     * as "you", in turn order from the active player.
     */
    | { kind: "each"; who: Subject; effect: EffectNode }
    /** "Repeat 3 times: A": A, that many times (its targets chosen each time). All that follows is A. */
    | { kind: "repeat"; times: number; effect: EffectNode }
    /**
     * "This becomes an item with "+1 [ATK]."": the card becomes an item with that ability alone, in play for the player
     * who played it (a loot card: Pills!) or the active player (an event: Brea in Distress; a monster as it dies: Balrog).
     * `card`: the wording for that kind of card. `it`: "it becomes an item with … The active player gains this." (Peeper).
     */
    | { kind: "becomesItem"; card: "loot" | "event" | "monster"; ability: AbilityNode; it?: boolean };

/**
 * What "if …, " can say (the parser reads each as the start of a text). `while`: a lasting ability may have it ("while
 * you have 10¢ or more, +1 [atk]"), on as long as it is so. `onMonster`: it says no "you" (a monster's "you" is itself).
 */
export interface Condition { id: string; text: string; slots?: readonly Slot[]; official: number; while?: boolean; onMonster?: boolean }
export const CONDITIONS: readonly Condition[] = [
    { id: "a-non-active-player-died", text: "if a non-active player died, ", official: 1, onMonster: true },
    { id: "a-player-died", text: "if a player died this turn, ", official: 0, onMonster: true },
    { id: "you-have-coins", text: "if you have {0}¢ or more, ", slots: [[1, 30, "coins"]], official: 0, while: true },
    { id: "you-have-souls", text: "if you have {0} or more souls, ", slots: [[1, 3, "souls"]], official: 0, while: true },
    { id: "you-have-loot", text: "if you have {0} or more loot cards in your hand, ", slots: [[1, 10, "loot"]], official: 0, while: true },
    { id: "you-have-no-loot", text: "if you have no loot cards in your hand, ", official: 0, while: true },
    { id: "you-control-items", text: "if you control {0} or more items, ", slots: [[1, 10, "items"]], official: 0, while: true },
    { id: "most-souls", text: "if no player has more souls than you, ", official: 0, while: true },
    { id: "your-turn", text: "if it's your turn, ", official: 0, while: true },
    { id: "not-your-turn", text: "if it's not your turn, ", official: 0, while: true },
    { id: "this-has-counters", text: "if this has {0} or more counters, ", slots: [[1, 10, "counters"]], official: 0, while: true, onMonster: true },
];
/** A condition's text after "while" (a lasting ability's): "while you have 10¢ or more, ". */
export const whileText = (condition: Condition): string => condition.text.replace(/^if /, "while ");
export const getCondition = (id: string): Condition | undefined => CONDITIONS.find(c => c.id === id);

/** Who does an effect written for "you" (the "each" node). Ties count: "each player with the most souls" is each of them. */
export type Subject = "eachPlayer" | "eachOtherPlayer" | "eachNonActivePlayer" | "left" | "right" | "mostSouls" | "mostCoins" | "mostLoot";
export const SUBJECT_TEXT: Record<Subject, string> = {
    eachPlayer: "each player", eachOtherPlayer: "each other player", eachNonActivePlayer: "each non-active player",
    left: "the player to your left", right: "the player to your right",
    mostSouls: "each player with the most souls", mostCoins: "each player with the most ¢", mostLoot: "each player with the most loot cards",
};
export const SUBJECTS = Object.keys(SUBJECT_TEXT) as Subject[];
/** On a monster, "you" is the monster: those about "you" don't fit. */
const SUBJECTS_ON_MONSTER: ReadonlySet<Subject> = new Set(["eachPlayer", "eachNonActivePlayer", "mostSouls", "mostCoins", "mostLoot"]);
/** The verbs an "each" effect starts with (and after " and "), written for "they" ("gains", "discards"). */
const EACH_VERBS = new Set(["add", "cancel", "change", "choose", "deal", "deactivate", "destroy", "discard", "double", "flip", "gain", "give", "heal", "kill",
    "look", "loot", "lose", "pay", "prevent", "put", "recharge", "remove", "reroll", "reveal", "roll", "search", "skip", "steal", "swap", "take"]);
function third(verb: string): string {
    if (/(s|sh|ch|x|z)$/.test(verb)) return `${verb}es`;
    if (/[^aeiou]y$/.test(verb)) return `${verb.slice(0, -1)}ies`;
    return `${verb}s`;
}
/**
 * A leaf's text as it reads after "each other player " ("gain {0}¢": "gains {0}¢"), or undefined when it can't be said
 * so: one sentence about "you" that says no "you", "they" or "if" (the parser finds the leaf from it, see the "each" node).
 */
export function eachText(text: string): string | undefined {
    // "X" ("loot X, where X is …"): "each player loots X" is read as an official text of its own. "It", "again": about what
    // the ability had ("roll again", "put a counter on it"), which each player's own effect doesn't have.
    if (/\n|\. |, then|\bif\b|\bthey\b|\bthem\b|\btheir\b|\byou\b|\bthat player\b|\bX\b|\bit\b|\bagain\b/.test(text)) return undefined;
    const first = /^[a-z]+/.exec(text)?.[0];
    if (!first || !EACH_VERBS.has(first)) return undefined;
    return (third(first) + text.slice(first.length))
        .replace(/ and ([a-z]+)\b/g, (all, w: string) => (EACH_VERBS.has(w) ? ` and ${third(w)}` : all))
        .replace(/\byourself\b/g, "themselves").replace(/\byour\b/g, "their");
}
/** The repeat node's text: "repeat {0} times: ". */
export const REPEAT_TEXT = "repeat {0} times: ";
export const REPEAT_SLOTS: readonly Slot[] = [[2, 5, "times"]];
export const TILL_END_OF_TURN = "till end of turn, each time a player rolls an attack roll of {0} or {1}, ";
export const TILL_END_OF_TURN_SLOTS: readonly Slot[] = [D6, D6];
/** After "this becomes an item with "…"", for each kind of card, as official cards have it. */
export const BECOMES_ITEM_TAIL = {
    loot: "\ngain it",
    event: " and loses all other abilities. gain it",
    monster: " and loses all other abilities. the active player gains it",
} as const;
/** The triggers of a monster that can make it an item: as it dies, it leaves its slot (turnMonsterIntoItem). */
const DIES: ReadonlySet<string> = new Set(["this-dies", "this-dies-on-roll"]);
/** Leaves about this monster once it died (Ballos): alive, it would be put in a second slot. */
const ONCE_THIS_DIED: ReadonlySet<string> = new Set(["if-it-had-no-counters-on-it-put-a-counter-on-it-and-put-it-in-a"]);

export type Chosen = "player" | "anotherPlayer" | "playerOrMonster";
export const CHOSEN_TEXT: Record<Chosen, string> = { player: "choose a player", anotherPlayer: "choose another player", playerOrMonster: "choose a player or monster" };
/** What "them" is after it: a player, or a player or a monster. */
const CHOSEN_GIVES: Record<Chosen, string> = { player: "p", anotherPlayer: "p", playerOrMonster: "pm" };
/** The leaves that are the choice itself: the card maker offers them as the "choose" node, with what happens after. */
export const CHOICE_LEAVES: ReadonlySet<string> = new Set(["choose-a-player", "choose-a-player-or-monster"]);
/**
 * Leaves about "them" that the engine runs after "choose a player, then" but not after "choose a player." nor as an
 * option of "choose one" (parsed with their targets chosen on activation, they ask for an item of the wrong player).
 * Found by the catalogue test.
 */
const CHOSEN_ONLY_AFTER_THEN = new Set(["swap-a-non-eternal-item-you-control-with-a-non-eternal-item-they"]);
/**
 * Leaves that name something said before them, which the engine finds without it (the card, the issuer): only where the
 * text says what it is, as on official cards.
 * - "this": "it" is this monster, after a trigger about "this" ("Each time this takes damage, it gains +1 [ATK].");
 * - "thisCard": the same on any card ("When this enters play, put a counter on it.");
 * - "them": a player (or monster) a choice or a trigger gives ("Choose another player. You and that player each …").
 */
export const REFERS_BACK: Readonly<Record<string, "this" | "thisCard" | "them">> = {
    "double-its-rewards": "this",
    "if-it-had-no-counters-on-it-put-a-counter-on-it-and-put-it-in-a": "this",
    "it-gains-x-dc-till-end-of-turn": "this",
    "it-gains-x-dc-till-end-of-turn-2": "this",
    "it-becomes-an-item-the-active-player-gains-it": "this",
    "put-it-in-the-monster-deck-x-cards-from-the-top": "this",
    "it-deals-x-damage-to-each-player": "this",
    "it-deals-x-damage-to-each-non-active-player": "this",
    "it-gains-x-atk-till-end-of-turn": "this",
    "it-heals-x-hp": "this",
    "it-deals-x-damage-to-each-other-monster": "this",
    "it-deals-x-damage-to-the-attacking-player": "this",
    "put-a-counter-on-it": "thisCard",
    "put-a-spider-counter-on-it": "thisCard",
    "put-counters-on-it-equal-to-the-number-of-loot-cards-in-your-han": "thisCard",
    "it-becomes-a-soul-it-s-no-longer-an-item": "thisCard",
    "deal-x-damage-to-them": "them",
    "you-and-that-player-each-gain-x-treasure": "them",
    "you-and-that-player-or-monster-each-takes-x-damage": "them",
    "roll-deal-damage-to-them-equal-to-the-result": "them",
    "roll-they-take-damage-equal-to-the-result": "them",
};
/**
 * "This" is the card: what a text says it does fits some kinds of card only. The engine runs these texts from any card
 * (the audit saw a change), but "recharge this" on an event or "this dies" on an item isn't a card anyone would write.
 */
const THIS_IS: readonly [RegExp, readonly CardKind[]][] = [
    [/\bthis item\b|\brecharge this\b|\bswap this with\b|\bthis becomes a copy\b|\bthis copies a ↷|\bthis levels\b|\bthis starts at level\b|\bthis is higher than level\b|\bthis gains (all of )?(the abilities|that item's abilities)\b|\bthis loses eternal\b|\bgive this (card )?to another player\b|\bthis becomes a soul and loses all abilities\b/, ["item"]],
    [/\bthis dies\b|^this (heals|takes|gains \{0\} \[)|\bthis has -?\{0\} \[|\bif this would die\b|\bthis would (take|die)\b|^while this is at\b|^combat damage this deals\b|\bcounters on it, it dies\b/, ["monster"]],
    // Attacked: a monster, or a room or item that can be attacked (validateCard).
    [/\bagainst this\b/, ["monster", "room", "item"]],
    [/\bthis room\b/, ["room"]],
    [/\bthis (deals|kills)\b/, ["monster", "event"]],
    [/\bput this into discard\b/, ["monster", "event", "curse", "room"]],
    [/\bput this (on top of the monster deck|in the monster deck)\b/, ["monster", "event", "curse"]],
    [/\bput this on the bottom of the loot deck\b|\bgive this to the player to your left\b/, ["loot", "trinket"]],
    [/\bas you play this\b|\bto play this\b/, ["loot"]],
    [/\bcounters? (on|from) this\b|\b(on|under) this\b|\bthis (has|starts with) \{0\}\+? counters\b|\bcounters on it\b/, ["item", "trinket", "room", "monster", "curse"]],
];

/** Leaves the card maker doesn't offer, with why. */
export const NOT_OFFERED: Readonly<Record<string, SerializedTranslation>> = {
    // An event's ability of its own (entersAsItem): a monster would stay in its slot as its copy becomes an item.
    "it-becomes-an-item-the-active-player-gains-it": customIssue("customIssues.ability.notOfferedWhy.eventBecomesItem", { ability: "When this enters play, it becomes an item. The active player gains it." }),
};

/**
 * Lasting abilities and triggers that a soul doesn't give its controller as a card they control would, with why. Found by
 * the catalogue test ("Souls"), which gains and loses a soul with each one.
 */
export const SOUL_UNSUPPORTED: Readonly<Record<string, SerializedTranslation>> = {
    "when-you-start-the-game-look-at-the-top-x-cards-of-the-treasure": customIssue("customIssues.ability.notFromSoulWhy.gameStart"),
};

/** Leaves that can be a card's ability only if it can be attacked: they need its stats (validateCard, customCards.ts). */
export const CAN_BE_ATTACKED: ReadonlySet<string> = new Set(["this-item-can-be-attacked", "this-room-can-be-attacked"]);

/**
 * Leaves about what the effect just before them gave, as official cards have them: only right after one of these, joined
 * by ", then" ("Flip an eternal item you control if able, then recharge it."). Where they do nothing alone, audited that
 * way (AUDITED_IN). Where they work is where the effect before them does.
 */
export const ONLY_AFTER: Readonly<Record<string, readonly string[]>> = {
    "recharge-it": ["flip-an-eternal-item-you-control-if-able"],
    "you-must-play-that-loot-card-if-able-this-doesn-t-use-a-loot-pla": ["they-give-you-a-loot-card-reveal-it"],
    // The number of cards the discard left (Goat Head, Void).
    "loot-equal-to-the-number-of-cards-discarded-in-this-way": ["discard-any-number-of-loot-cards", "discard-your-hand"],
    "loot-equal-to-the-number-of-cards-discarded": ["discard-your-hand", "discard-any-number-of-loot-cards"],
};
/**
 * Leaves about this card once it left play: "this becomes a soul" on an item or trinket still in play does nothing
 * (thisBecomeSoulGainItEffect); once it is destroyed, it becomes a soul (Pandora's Box, Experimental Treatment).
 */
export const AFTER_DESTROY_THIS: ReadonlySet<string> = new Set(["this-becomes-a-soul-gain-it"]);
/**
 * Leaves that act on this monster card whatever "you" is (cancelAttackAgainstThis reads only the card): they work as the
 * monster's under a trigger whose "you" is the attacking player ("When the attacking player misses an attack roll, cancel
 * the attack.").
 */
const ABOUT_THIS_MONSTER: ReadonlySet<string> = new Set(["cancel-the-attack", "cancel-an-attack-against-this"]);
/** Leaves that clear the targets of what follows them (lootEqualToCardsDiscardedEffect): only last. */
const CLEARS_TARGETS: ReadonlySet<string> = new Set(["loot-equal-to-the-number-of-cards-discarded-in-this-way", "loot-equal-to-the-number-of-cards-discarded"]);
/** Leaves that are a roll's result, never all of them: "roll again" rolls the same dice again (Water Bottle). */
export const ONLY_RESULT: ReadonlySet<string> = new Set(["roll-again"]);

function thisFits(text: string, kind: CardKind): boolean {
    return THIS_IS.every(([pattern, kinds]) => !pattern.test(text) || kinds.includes(kind));
}

/** "an item", "a loot card": a kind of card, in messages (customIssue). */
export const A_CARD: Readonly<Record<CardKind, SerializedTranslation>> = {
    item: customIssue("customIssues.cardKind.item"),
    trinket: customIssue("customIssues.cardKind.trinket"),
    loot: customIssue("customIssues.cardKind.loot"),
    room: customIssue("customIssues.cardKind.room"),
    monster: customIssue("customIssues.cardKind.monster"),
    event: customIssue("customIssues.cardKind.event"),
    curse: customIssue("customIssues.cardKind.curse"),
};

/** Why "this" doesn't fit: the kinds of card it is said of. */
function thisMessage(text: string, kind: CardKind): SerializedTranslation {
    const kinds = THIS_IS.find(([pattern, kinds]) => pattern.test(text) && !kinds.includes(kind))?.[1] ?? [];
    return customIssue("customIssues.ability.thisDoesntFit", { this: "this", cards: issueList(kinds.map(k => A_CARD[k]), "or") });
}

/*
 * Words of ability text in messages (customIssue values): the engine's English, as authors write it, never translated.
 * Each is a value named as it reads.
 */
const W = {
    youMay: "you may", YouMay: "You may", they: "they", They: "They", you: "you", your: "your", it: "it", them: "them", this: "this",
    then: ", then", and: "and", or: "or", thatPlayer: "that player", ifYouDo: "if you do", IfYouDo: "If you do", otherwise: "otherwise",
    Otherwise: "Otherwise", chooseOne: "Choose one", tap: "[Tap Effect]", paid: "[Paid Effect]",
} as const;
function words<K extends keyof typeof W>(...keys: K[]): Record<K, string> {
    const values = {} as Record<K, string>;
    for (const k of keys) values[k] = W[k];
    return values;
}
const msg = customIssue;

/** Until a second option is written (the editor doesn't say it of what is being typed). */
export const TOO_FEW_OPTIONS = msg("customIssues.ability.tooFewOptions", { ...words("chooseOne"), min: 2 });

/** A monster's own ability: "you" is the monster, which doesn't roll, answer "you may" or pick an option. */
const MONSTER_DOESNT_DECIDE = msg("customIssues.ability.monsterDoesntDecide", { example: "the active player rolls-" });

/** The cards that become an item ("becomesItem"), and the message for one written with another's wording. */
type BecomesItemCard = "loot" | "event" | "monster";
const WORDING_FOR: Record<BecomesItemCard, `customIssues.${string}`> = {
    loot: "customIssues.ability.wordingFor.loot",
    event: "customIssues.ability.wordingFor.event",
    monster: "customIssues.ability.wordingFor.monster",
};

export type AbilityNode =
    | { kind: "tap"; cost?: { id: string } & Numbers; effect: EffectNode }
    | { kind: "paid"; cost: { id: string } & Numbers; effect: EffectNode }
    | { kind: "play"; effect: EffectNode }
    | { kind: "event"; effect: EffectNode }
    /** `while`: on only while the condition is so (a CONDITIONS one with `while`), e.g. "While it's your turn, +1 [ATK]." */
    | { kind: "static"; id: string; while?: { id: string } & Numbers } & Numbers
    | { kind: "trigger"; id: string; effect: EffectNode } & Numbers
    /** "[LV4 Effect] You have +1 [ATK].": a passive ability the card has from that level on (its counters, see validateCard). */
    | { kind: "level"; level: number; ability: Extract<AbilityNode, { kind: "static" | "trigger" }> }
    /**
     * "When this enters play, it becomes an item. The active player gains it." (Golden Idol): an event that is an item;
     * its other abilities are the item's (abilityKind).
     */
    | { kind: "entersAsItem" }
    /**
     * "While you control this soul, …" (Delirium): the monster's soul gives the player who controls it that lasting
     * ability or trigger, as a card they control would (whileYouControlThisSoulEffect: it starts as the soul is gained and
     * is undone as it is lost). The monster gives a soul (customCards.ts).
     */
    | { kind: "soul"; ability: Extract<AbilityNode, { kind: "static" | "trigger" }> };

/* Lookup */

/**
 * Every leaf the card maker offers blocks from: the parser's `case` labels and the texts it reads by a pattern
 * ("expand monster slots by {0}", "shuffle the loot deck"), see `catalogueLabels` in scripts/effectAudit.ts.
 */
export const ALL_LEAVES: readonly Leaf[] = LEAVES;
/** Leaves an effect of a cost reads ("if 3+ counters were removed"): only as the whole effect of an ability with that cost. */
const COST_OF_LEAF = new Map(COSTS.flatMap(c => (c.only ?? []).map(id => [id, c.id] as const)));
const leafById = new Map(ALL_LEAVES.map(l => [l.id, l]));
/** The leaves by their catalogue text: an "each" effect that is already one ("each player loots {0}") is that leaf. */
const leafByText = new Map(ALL_LEAVES.map(l => [l.text, l]));
const triggerById = new Map(TRIGGERS.map(t => [t.id, t]));
const costById = new Map(COSTS.map(c => [c.id, c]));
export const getLeaf = (id: string): Leaf | undefined => leafById.get(id);
export const getTrigger = (id: string): Trigger | undefined => triggerById.get(id);
export const getCost = (id: string): Cost | undefined => costById.get(id);
export { LEAVES };

/* Rendering */

/** A catalogue text with its numbers, as written on cards ("+1 [atk]", "the 3rd counter"). */
/** Where a number is a stat bonus: at the start, or after "gain(s)", "have", "has", "get(s)" (before " [atk]", " [hp]"…). */
export const STAT_BONUS = /(^|\b(?:gains?|have|has|gets?) )(?=\{\d+\} \[)/g;

export function fill(text: string, n: readonly number[] = []): string {
    // A stat bonus is written as on cards, "+1 [atk]", "they gain +1 [atk] till end of turn" (the parser ignores the "+"),
    // but not an amount: "heals 2 [hp]", "pay 1 [hp]", "at 1 [hp]".
    return text.replace(STAT_BONUS, "$1+").replace(/(\+\{\d+\} \[\w+\] and )(?=\{\d+\} \[)/g, "$1+").replace(/\{(\d+)\}/g, (_, i: string) => {
        const value = n[Number(i)] ?? 1;
        return /\{\d+\} counter is put/.test(text) ? ordinal(value) : String(value);
    });
}

function ordinal(n: number): string {
    const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th";
    return `${n}${s}`;
}

/** The effect's text, lowercase, without its final period. */
export function renderEffect(node: EffectNode): string {
    switch (node.kind) {
        case "leaf": return fill(leafById.get(node.id)?.text ?? `<${node.id}>`, node.n);
        case "youMay": return `you may ${renderEffect(node.effect)}`;
        case "chooseOne": return `choose one-\n${node.options.map(o => endSentence(renderEffect(o))).join("\n")}`;
        case "roll": {
            const who = node.by === "activePlayer" ? "the active player rolls" : node.times ? `roll ${node.times} times` : "roll";
            return `${who}-\n${node.results.map(r => `${r.from === r.to ? r.from : `${r.from}-${r.to}`}: ${endSentence(renderEffect(r.effect))}`).join("\n")}`;
        }
        case "sequence": return node.parts.map(renderEffect).map((t, i, all) => node.link === "period" && i < all.length - 1 ? endSentence(t) : t).join(SEQUENCE_LINK[node.link]);
        case "conditional": return `${endSentence(renderEffect(node.first))} ${node.link === "ifYouDo" ? "if you do" : "otherwise"}, ${renderEffect(node.second)}`;
        case "choose": return `${CHOSEN_TEXT[node.who]}${node.link === "then" ? ", then " : ". "}${node.they ? `they ${asThey(renderEffect(node.effect))}` : renderEffect(node.effect)}`;
        case "atEndOfTurn": return `at the end of the turn${node.played ? " this was played" : ""}, ${renderEffect(node.effect)}`;
        case "tillEndOfTurn": return fill(TILL_END_OF_TURN, node.n) + renderEffect(node.effect);
        case "condition": {
            const text = fill(getCondition(node.id)?.text ?? `<${node.id}> `, node.n);
            return node.otherwise
                ? `${text}${endSentence(renderEffect(node.effect))} otherwise, ${renderEffect(node.otherwise)}`
                : text + renderEffect(node.effect);
        }
        case "each": {
            const leaf = node.effect.kind === "leaf" ? leafById.get(node.effect.id) : undefined;
            const said = leaf && eachText(leaf.text);
            return `${SUBJECT_TEXT[node.who]} ${said && node.effect.kind === "leaf" ? fill(said, node.effect.n) : renderEffect(node.effect)}`;
        }
        case "repeat": return fill(REPEAT_TEXT, [node.times]) + renderEffect(node.effect);
        case "becomesItem": {
            const tail = node.it ? BECOMES_ITEM_TAIL.monster.replace(/gains it$/, "gains this") : BECOMES_ITEM_TAIL[node.card];
            return `${node.it ? "it" : "this"} becomes an item with "${itemAbilityText(node.ability)}"${tail}`;
        }
    }
}

/** The ability an item is made with, inside quotes: on one line ("[Paid Effect] Pay 1¢: Loot 1."). */
function itemAbilityText(ability: AbilityNode): string {
    // A cost's line break only: an effect's own ("each non-active player rolls:\n3-4: …") stays, as the parser reads it.
    const text = renderAbility(ability);
    return ability.kind === "paid" || (ability.kind === "tap" && ability.cost) ? text.replace(":\n", ": ") : text;
}

const SEQUENCE_LINK = { then: ", then ", period: " ", and: " and " } as const;

/**
 * After "choose another player. They ": the parser reads the rest with each "they" as "you" (parseTheyEffect), so "you"
 * is written "they" ("They recharge an item they control.").
 */
export function asThey(text: string): string {
    return text.replace(/\byou\b/g, "they");
}

/** A cost's text: "remove 1 counter from this". */
function renderCost(cost: { id: string } & Numbers): string {
    return fill(costById.get(cost.id)?.text ?? `<${cost.id}>`, cost.n).replace(/\b1 counters\b/, "1 counter");
}

function endSentence(text: string): string {
    return /[.)\-:]$/.test(text) ? text : `${text}.`;
}

/** Capital letters where a sentence or a line starts: the parser ignores case, players read it. */
function sentenceCase(text: string): string {
    return text.replace(/(^|\. |\n|: |-\n)([a-z])/g, (_, before: string, letter: string) => before + letter.toUpperCase());
}

/** The text of an ability, as written in `effectOutcome`. */
export function renderAbility(node: AbilityNode): string {
    switch (node.kind) {
        case "tap":
            return node.cost
                ? `[Tap Effect] ${sentenceCase(`${renderCost(node.cost)}:\n${endSentence(renderEffect(node.effect))}`)}`
                : `[Tap Effect] ${sentenceCase(endSentence(renderEffect(node.effect)))}`;
        case "paid":
            return `[Paid Effect] ${sentenceCase(`${renderCost(node.cost)}:\n${endSentence(renderEffect(node.effect))}`)}`;
        case "play":
        case "event":
            // A keyword, as official cards write it: no period (customCards.ts and the engine look for "Ambush").
            if (node.effect.kind === "leaf" && node.effect.id === "ambush") return "Ambush";
            return sentenceCase(endSentence(renderEffect(node.effect)));
        case "static": {
            const condition = node.while && getCondition(node.while.id);
            const before = node.while ? (condition ? fill(whileText(condition), node.while.n) : `<${node.while.id}> `) : "";
            return sentenceCase(endSentence(before + fill(leafById.get(node.id)?.text ?? `<${node.id}>`, node.n)));
        }
        case "trigger": {
            const trigger = triggerById.get(node.id);
            // "They may …": a "you may" (or a "you must" text) after "they".
            const effect = trigger?.theyMay ? renderEffect(node.effect).replace(/^you (may|must) /, "$1 ") : renderEffect(node.effect);
            return sentenceCase(endSentence(fill(trigger?.text ?? `<${node.id}>`, node.n) + effect));
        }
        case "level":
            return `[LV${node.level} Effect] ${renderAbility(node.ability)}`;
        case "entersAsItem":
            return ENTERS_AS_ITEM;
        case "soul": {
            const inner = renderAbility(node.ability);
            return `${SOUL_TEXT[0]!.toUpperCase()}${SOUL_TEXT.slice(1)}${inner.charAt(0).toLowerCase()}${inner.slice(1)}`;
        }
    }
}

export const ENTERS_AS_ITEM = "When this enters play, it becomes an item. The active player gains it.";
/** In front of a soul's ability (the parser reads it anywhere in the text: parseWhileYouControlThisSoulEffect). */
export const SOUL_TEXT = "while you control this soul, ";

/* Validation */

export interface CatalogueIssue {
    /** Where in the tree, e.g. ["effect", "parts", 1]. */
    path: (string | number)[];
    /** A customIssue (customCards.ts): the client renders it with translateError. */
    message: SerializedTranslation;
}

/** Texts the parser reads as the start of a longer effect: such a leaf can't come first in "A, then B" or "A. B". */
const LEADS_THE_TEXT = /^(repeat \{0\} times|the active player |the first time |they\b|destroy \{0\} items you control|roll[-.]|roll \{0\} times|choose one-|choose another player\.|give this to another player and roll-|this becomes an item|it becomes an item|when |each time |at the |as your turn |while |if |you may |till |before |after |\[curse\])/;
/** An effect after "you may" or "they" reads as a verb. "You may put/play/purchase/attack" is an extra action, not a choice. */
const VERB = /^(add|cancel|change|choose|copy|deal|deactivate|destroy|discard|double|flip|force|gain|give|heal|kill|look|loot|lose|pay|prevent|recharge|remove|reroll|return|reveal|roll|search|skip|steal|subtract|swap|take)\b/;

interface Context {
    family: Family;
    /** The modes the effect must work in: an effect parsed as chosen on activation but run on resolve needs both. */
    modes: Mode[];
    /** What "them" / "it" is: referents, each one possible ("pm": a player or a monster). */
    gives?: string;
    /** `gives` is a player or monster chosen by the effect ("choose a player, then"), not by the trigger. */
    chosen: boolean;
    /**
     * A ". " comes before it in the text the parser splits: that split comes after the one at the first ", then", so a
     * ", then" of its own would be split first.
     */
    periodBefore: boolean;
    /** It comes after another effect and a period, in the same sequence ("Then, if this has 6+ counters, …"). */
    continues: boolean;
    /** The trigger is about this card ("each time this takes damage, "): "it" is the card. */
    aboutThis: boolean;
    /** The card it is on ("this"). */
    kind: CardKind;
    /** It is the effect of a triggered ability. */
    inTrigger: boolean;
    /** It is the start of a text the parser reads at once (see LEADS_THE_TEXT). */
    leads: boolean;
    /** Something follows it in the same text, in a sequence or a conditional. */
    followed: "then" | "period" | "and" | "conditional" | null;
    /** It is in a sequence or a conditional: the parser splits that text at ", then", ". ", "if you do", "otherwise". */
    inComposite: boolean;
    /** It is one line of a "choose one-" or a roll. */
    line: boolean;
    /** With `line`: the "choose one-" or the roll comes after a period (the parser splits the whole text first). */
    lineAfterPeriod: boolean;
    /** It comes after "you may" or "they". */
    afterVerbWord: boolean;
    /** Under a "they" trigger: the parser reads it for that player only without "you" in it. */
    they: boolean;
    /** Right after a trigger's "they" that reads "they may", "they must" (Trigger.theyMay). */
    theyMay: boolean;
    /** After "choose … . They ": "you" is written "they" (asThey), and the text can't say "your". */
    theyIsYou: boolean;
    /** The leaf just before it, joined by ", then" (ONLY_AFTER). */
    after?: string;
    /** It is a roll's result, or part of one (ONLY_RESULT). */
    result: boolean;
    /** The ability's cost (COST_OF_LEAF): what the effect at depth 1 may read. */
    cost?: string;
    /** This card was destroyed before it ("Destroy this: …", "Destroy this. If you do, …"): AFTER_DESTROY_THIS. */
    destroyed?: boolean;
    /** The card is a monster, and "you" a player (a trigger's `as`): ABOUT_THIS_MONSTER. */
    thisIsMonster?: boolean;
    /** The trigger of the ability it is the effect of. */
    trigger?: string;
    /**
     * It is in what follows "at the end of the turn, " (or another text that takes all that follows it), which comes after
     * a period: the parser splits the whole text at its first ", then" before it reads that.
     */
    heldAfterPeriod?: boolean;
     depth: number;
}

function checkNumbers(slots: readonly Slot[] | undefined, n: readonly number[] | undefined, path: (string | number)[], issues: CatalogueIssue[]): void {
    const count = slots?.length ?? 0;
    if ((n?.length ?? 0) !== count) {
        issues.push({ path, message: msg("customIssues.ability.numberCount", { count }) });
        return;
    }
    slots?.forEach(([min, max], i) => {
        const v = n![i]!;
        if (!Number.isInteger(v) || v < min || v > max) issues.push({ path: [...path, "n", i], message: msg("customIssues.ability.numberRange", { min, max }) });
    });
}

/**
 * Whether it works on its own here, or with what "them" is. The referent runs were made from a player's card and from a
 * monster: a loot card or an event is "you" as a player's card is (checked by the catalogue test).
 */
function leafWorks(leaf: Leaf, ctx: Context): boolean {
    const works = leaf.works.split(" ");
    // A room's abilities were run from a room ("o"): "this" is the room, "you" the active player. A trinket's, from an item
    // or, where only a trinket ran it, from a trinket ("t").
    const where = ctx.kind === "room" && ctx.family === "p" ? ["o"] : ctx.kind === "trinket" && ctx.family === "p" ? ["p", "t"] : [ctx.family];
    if (ctx.thisIsMonster && ABOUT_THIS_MONSTER.has(leaf.id)) where.push("m");
    return usesReferent(leaf, ctx) || ctx.modes.every(mode => where.some(w => works.includes(w + mode)));
}

/** Why a leaf doesn't work where it is (leafWorks): on this kind of card, or in this place of the ability. */
function notHere(leaf: Leaf, ctx: Context): SerializedTranslation {
    const works = leaf.works.split(" ");
    const where = ctx.kind === "room" && ctx.family === "p" ? ["o"] : ctx.kind === "trinket" && ctx.family === "p" ? ["p", "t"] : [ctx.family];
    if (ctx.kind === "monster" && !/^(the active player|each player|the attacking player|the player)\b/.test(leaf.text))
        return msg("customIssues.ability.monsterSaysWho", { example: "the active player gains 3¢" });
    if (!works.some(w => where.includes(w[0]!))) return msg("customIssues.ability.doesntWorkOn", { card: A_CARD[ctx.kind] });
    // It works on this kind of card, where its targets are chosen at another time.
    return works.some(w => where.includes(w[0]!) && w[1] === "s")
        ? msg("customIssues.ability.onlyRightAway", words("youMay"))
        : msg("customIssues.ability.onlyOnResolve", words("youMay"));
}

/** Whether a roll's result rolls again (ONLY_RESULT). */
function rollsAgain(node: EffectNode): boolean {
    return node.kind === "leaf" ? ONLY_RESULT.has(node.id) : node.kind === "sequence" && node.parts.some(rollsAgain);
}

/** Whether it acts on what "them" is, whatever it is. A chosen one must be named ("the player who killed it" isn't). */
function usesReferent(leaf: Leaf, ctx: Pick<Context, "family" | "gives" | "chosen">): boolean {
    const needs = leaf.needs?.split(" ") ?? [];
    const family = ctx.family === "m" ? "m" : "p";
    return ctx.gives !== undefined && ctx.gives.split("").every(r => needs.includes(family + r)) && (!ctx.chosen || NAMES_THE_CHOSEN.test(leaf.text));
}

const NAMES_THE_CHOSEN = /\b(them|they|their|that player)\b/;

/**
 * A line of "choose one-" or of a roll: an effect, or effects one after the other ("Discard your hand, then loot 3.",
 * "Take 2 damage. Search the treasure deck for a guppy item, gain it, then shuffle the treasure deck."), or
 * this card becoming an item (a roll's result: Pills!, Brea in Distress).
 */
function isLine(node: EffectNode): boolean {
    return node.kind === "leaf" || node.kind === "each" || node.kind === "becomesItem" || (node.kind === "sequence" && node.parts.every((p, i) => p.kind === "leaf" || (i === node.parts.length - 1 && isLine(p))));
}

/** Whether the effect or one inside it is so. */
function contains(node: EffectNode, is: (node: EffectNode) => boolean): boolean {
    if (is(node)) return true;
    switch (node.kind) {
        case "youMay": case "choose": case "atEndOfTurn": case "tillEndOfTurn": case "each": case "repeat": return contains(node.effect, is);
        case "condition": return contains(node.effect, is) || (node.otherwise !== undefined && contains(node.otherwise, is));
        case "chooseOne": return node.options.some(o => contains(o, is));
        case "roll": return node.results.some(r => contains(r.effect, is));
        case "sequence": return node.parts.some(p => contains(p, is));
        case "conditional": return contains(node.first, is) || contains(node.second, is);
        default: return false;
    }
}

/** Whether the effect is a leaf (or "you may" one) that uses what the trigger gives ("reroll it", "add 1 to that damage"). */
function usesReferentFirst(node: EffectNode, ctx: Pick<Context, "family" | "gives" | "chosen">): boolean {
    if (node.kind === "youMay") return usesReferentFirst(node.effect, ctx);
    if (node.kind !== "leaf") return false;
    const leaf = leafById.get(node.id);
    return leaf !== undefined && usesReferent(leaf, ctx);
}

/** Whether the effect, as it starts, acts on what "them" is: a choice must be followed by what happens to the chosen one. */
function startsWithReferent(node: EffectNode, ctx: Pick<Context, "family" | "gives" | "chosen">): boolean {
    switch (node.kind) {
        case "leaf": {
            const leaf = leafById.get(node.id);
            return leaf !== undefined && (usesReferent(leaf, ctx) || (REFERS_BACK[leaf.id] === "them" && ctx.gives !== undefined && NAMES_THE_CHOSEN.test(leaf.text)));
        }
        case "youMay": return startsWithReferent(node.effect, ctx);
        case "sequence": return node.parts.length > 0 && startsWithReferent(node.parts[0]!, ctx);
        case "chooseOne": return node.options.some(o => startsWithReferent(o, ctx));
        case "roll": return node.results.some(r => startsWithReferent(r.effect, ctx));
        default: return false;
    }
}

function checkEffect(node: EffectNode, ctx: Context, path: (string | number)[], issues: CatalogueIssue[]): void {
    if (ctx.depth > CUSTOM_CARD_LIMITS.effectTreeDepth) {
        issues.push({ path, message: msg("customIssues.ability.tooDeep", { max: CUSTOM_CARD_LIMITS.effectTreeDepth }) });
        return;
    }
    const inner = (over: Partial<Context>): Context => ({ ...ctx, depth: ctx.depth + 1, leads: true, followed: null, inComposite: false, line: false, afterVerbWord: false, continues: false, theyMay: false, after: undefined, result: false, ...over });
    switch (node.kind) {
        case "leaf": {
            const leaf = leafById.get(node.id);
            if (!leaf) { issues.push({ path, message: msg("customIssues.ability.unknownEffect", { id: node.id }) }); return; }
            checkNumbers(leaf.slots, node.n, path, issues);
            // Faces "{0}-{1}" ("each non-active player rolls:\n{0}-{1}: …"): in order, as a roll's results are.
            for (const [, a, b] of leaf.text.matchAll(/\{(\d)\}-\{(\d)\}/g))
                if ((node.n?.[Number(a)] ?? 0) > (node.n?.[Number(b)] ?? 0)) issues.push({ path: [...path, "n", Number(b)], message: msg("customIssues.ability.faces", { min: 1, max: 6 }) });
            const t = leaf.text;
            // As it reads after "they": "they must …" (Trigger.theyMay), "they recharge an item they control" (asThey).
            const afterThey = ctx.theyMay && /^you must /.test(t) ? t.slice("you must ".length) : ctx.theyIsYou ? asThey(t) : t;
            // "Recharge it" after "flip an eternal item you control if able, then": audited as one text with it (AUDITED_IN).
            const onlyAfter = ONLY_AFTER[leaf.id];
            const cost = COST_OF_LEAF.get(leaf.id);
            if (leaf.kind === "static") issues.push({ path, message: msg("customIssues.ability.passiveAlone", words("tap")) });
            else if (NOT_OFFERED[leaf.id]) issues.push({ path, message: msg("customIssues.ability.notOffered", { why: NOT_OFFERED[leaf.id]! }) });
            else if (CHOICE_LEAVES.has(leaf.id)) issues.push({ path, message: msg("customIssues.ability.sayWhatHappens", { example: "choose a player, then …" }) });
            else if (onlyAfter) {
                if (!ctx.after || !onlyAfter.includes(ctx.after)) {
                    // "a" or "b" or "c"
                    const texts = onlyAfter.map((id): IssueValue => `"${leafById.get(id)?.text ?? id}"`).reduce((rest, last) => msg("customIssues.list.or", { rest, last }));
                    issues.push({ path, message: msg("customIssues.ability.onlyAfter", { texts, ...words("then") }) });
                }
            } else if (!leafWorks(leaf, ctx)) issues.push({ path, message: ctx.gives === undefined && leaf.needs ? msg("customIssues.ability.needsReferent", words("them", "it")) : notHere(leaf, ctx) });
            if (cost && (ctx.cost !== cost || ctx.depth !== 1))
                issues.push({ path, message: msg("customIssues.ability.usesCost", { cost: (costById.get(cost)?.text ?? cost).replace(/\{\d+\}/g, "X") }) });
            if (ONLY_RESULT.has(leaf.id) && !ctx.result) issues.push({ path, message: msg("customIssues.ability.onlyResult") });
            if (AFTER_DESTROY_THIS.has(leaf.id) && (ctx.kind === "item" || ctx.kind === "trinket") && !ctx.destroyed)
                issues.push({ path, message: msg("customIssues.ability.onlyOnceDestroyed", { destroyThis: "destroy this", example: "Destroy this. If you do, …" }) });
            if (t.endsWith(".") && ctx.followed) issues.push({ path, message: msg("customIssues.ability.endsText") });
            if (CLEARS_TARGETS.has(leaf.id) && ctx.followed) issues.push({ path, message: msg("customIssues.ability.clearsTargets") });
            if (ctx.gives && ctx.gives.split("").some(r => leaf.presetBy?.split(" ").includes(r)))
                issues.push({ path, message: ctx.chosen ? msg("customIssues.ability.presetByChoice") : msg("customIssues.ability.presetByTrigger") });
            if (ctx.chosen && ctx.gives?.includes("m") && /\bthat player\b(?! or monster)/.test(t)) issues.push({ path, message: msg("customIssues.ability.thatPlayerMayBeMonster", words("thatPlayer")) });
            if (ctx.chosen && ctx.periodBefore && CHOSEN_ONLY_AFTER_THEN.has(leaf.id)) issues.push({ path, message: msg("customIssues.ability.joinChoiceWithThen", words("then")) });
            if (ctx.periodBefore && t.includes(", then")) issues.push({ path, message: msg("customIssues.ability.saysThenAfterPeriod", words("then")) });
            const refersBack = REFERS_BACK[leaf.id];
            if (refersBack === "this" && !(ctx.aboutThis && ctx.family === "m")) issues.push({ path, message: msg("customIssues.ability.itAfterMonsterTrigger", { ...words("it"), example: "each time this takes damage, " }) });
            if (ONCE_THIS_DIED.has(leaf.id) && !(ctx.trigger !== undefined && (DIES.has(ctx.trigger) || ctx.trigger === "this-dies-after-rewards")))
                issues.push({ path, message: msg("customIssues.ability.onlyOnceThisDied", { example: "when this dies, after gaining rewards, " }) });
            if (refersBack === "thisCard" && !ctx.aboutThis) issues.push({ path, message: msg("customIssues.ability.itAfterCardTrigger", { ...words("it"), example: "when this enters play, " }) });
            if (refersBack === "them" && ctx.gives === undefined && !ctx.they) issues.push({ path, message: msg("customIssues.ability.referentUnknown") });
            if (/^then\b/.test(t) && !ctx.continues) issues.push({ path, message: msg("customIssues.ability.startsWithThen", { then: "then" }) });
            if (!thisFits(t, ctx.kind)) issues.push({ path, message: thisMessage(t, ctx.kind) });
            if (ctx.inTrigger && /^(when|each time|the first time)\b/.test(t)) issues.push({ path, message: msg("customIssues.ability.triggerInTrigger") });
            if (ctx.chosen && ctx.gives === "p" && /\bthat player or monster\b/.test(t)) issues.push({ path, message: msg("customIssues.ability.saysOrMonster", { orMonster: "or monster" }) });
            // A trigger about an amount (the damage, the ¢) gives no player or monster: "that player or monster" would read the amount.
            const someone = /\bthat player or monster\b|\bthat player\b|\bthat monster\b|\bthem\b/.exec(t);
            if ((ctx.gives === "i" || ctx.gives === "c") && !ctx.chosen && someone && !usesReferent(leaf, ctx))
                issues.push({ path, message: msg("customIssues.ability.triggerGivesAnAmount", { who: someone[0] }) });
            if (ctx.line && t.includes("\n")) issues.push({ path, message: msg("customIssues.ability.severalLinesInLine") });
            if (ctx.afterVerbWord && !VERB.test(afterThey)) issues.push({ path, message: msg("customIssues.ability.notAfterYouMay", words("youMay", "they")) });
            // After a choice's "they", the parser reads the text only if no "you" is left once "you" is written "they".
            if (ctx.they && (ctx.theyIsYou ? afterThey.includes("you") : /\byou\b|\byour\b/.test(afterThey)))
                issues.push({ path, message: msg("customIssues.ability.saysYouAfterThey", words("you", "your", "they")) });
            // "They …" leads only without "you" in what follows (the parser's "they" branch).
            if (ctx.leads && ctx.followed && LEADS_THE_TEXT.test(t) && !(/^they\b/.test(t) && t.includes("you"))) issues.push({ path, message: msg("customIssues.ability.cantBeFollowed") });
            // "Kill a monster and loot 1" is read as one kill (a ", then" or a period is split first).
            if (ctx.followed === "and" && /^kill / .test(t)) issues.push({ path, message: msg("customIssues.ability.cantBeFollowedByAnd", words("and", "then")) });
            if (ctx.inComposite && /if you do, |otherwise, /.test(t)) issues.push({ path, message: msg("customIssues.ability.alreadyConditional", words("ifYouDo", "otherwise")) });
            if (ctx.followed === "then" && t.includes(", then")) issues.push({ path, message: msg("customIssues.ability.alreadySaysThen", words("then")) });
            // "Choose a player. Till end of turn, if they would loot …, they loot double that number instead, then …": the
            // ", then" is read inside its last sentence, a replacement till end of turn. ("Choose another player. They give you
            // a loot card. Reveal it, then …" is official and fine.)
            else if (ctx.followed === "then" && t.includes(".") && /^till end of turn\b.*\binstead\b/.test(t.slice(t.lastIndexOf(".") + 1).trim())) issues.push({ path, message: msg("customIssues.ability.severalSentencesBeforeThen", words("then")) });
            if (ctx.followed === "period" && (t.includes(".") || t.includes(", then"))) issues.push({ path, message: msg("customIssues.ability.severalSentences", words("then")) });
            return;
        }
        case "youMay": {
            if (ctx.family === "m") issues.push({ path, message: MONSTER_DOESNT_DECIDE });
            if (ctx.followed === "then" || ctx.followed === "period") issues.push({ path, message: msg("customIssues.ability.youMayCovers", words("YouMay", "otherwise")) });
            // "They may …" right after a trigger's "they" that reads it (Trigger.theyMay).
            if (ctx.afterVerbWord && !ctx.theyMay) issues.push({ path, message: msg("customIssues.ability.youMayAfterVerb", words("YouMay", "youMay", "they")) });
            checkEffect(node.effect, inner({ modes: ["r"], afterVerbWord: true }), [...path, "effect"], issues);
            return;
        }
        case "chooseOne": {
            if (ctx.followed) issues.push({ path, message: msg("customIssues.ability.chooseOneLast", words("chooseOne")) });
            if (ctx.line) issues.push({ path, message: msg("customIssues.ability.notInsideLine") });
            if (node.options.length < 2) issues.push({ path, message: TOO_FEW_OPTIONS });
            if (node.options.length > 4) issues.push({ path, message: msg("customIssues.ability.tooManyOptions", { ...words("chooseOne"), max: 4 }) });
            const texts = node.options.map(renderEffect);
            if (new Set(texts).size !== texts.length) issues.push({ path, message: msg("customIssues.ability.sameOptions") });
            if (ctx.family === "m") issues.push({ path, message: MONSTER_DOESNT_DECIDE });
            if (ctx.chosen && ctx.modes.includes("s"))
                issues.push({ path, message: msg("customIssues.ability.optionsAboutChosen", { example: "choose another player." }) });
            if (ctx.chosen && node.options.some(o => o.kind === "leaf" && CHOSEN_ONLY_AFTER_THEN.has(o.id)))
                issues.push({ path, message: msg("customIssues.ability.optionAboutChosen", words("then")) });
            // Options are parsed with their targets chosen on activation, and chosen on resolve when the choice is.
            const modes: Mode[] = ctx.modes.includes("r") ? ["s", "r"] : ["s"];
            node.options.forEach((o, i) => {
                if (!isLine(o)) issues.push({ path: [...path, "options", i], message: msg("customIssues.ability.optionIsLine", words("youMay")) });
                checkEffect(o, inner({ modes, line: true, lineAfterPeriod: ctx.periodBefore, inComposite: ctx.inComposite }), [...path, "options", i], issues);
            });
            return;
        }
        case "roll": {
            const byActivePlayer = node.by === "activePlayer";
            if (ctx.family === "m" && !byActivePlayer) issues.push({ path, message: MONSTER_DOESNT_DECIDE });
            // On a monster, a trigger about the active player ("at the start of each turn, ") makes them "you": the card still
            // says "the active player rolls-", as official monsters do (Evis, The Adversary). Elsewhere the roll is "you"'s.
            const theirs = ctx.family !== "m" && ctx.kind !== "monster";
            if (theirs && byActivePlayer) issues.push({ path, message: msg("customIssues.ability.rollIsTheirs", { roll: "roll-" }) });
            if (ctx.followed) issues.push({ path, message: msg("customIssues.ability.rollLast") });
            if (ctx.line) issues.push({ path, message: msg("customIssues.ability.notInsideLine") });
            if (node.results.length < 1 || node.results.length > 6) issues.push({ path, message: msg("customIssues.ability.resultCount", { min: 1, max: 6 }) });
            if (node.times !== undefined && (byActivePlayer || !Number.isInteger(node.times) || node.times < 2 || node.times > 3))
                issues.push({ path, message: byActivePlayer ? msg("customIssues.ability.activePlayerRollsOnce") : msg("customIssues.ability.rollTimes", { min: 2, max: 3 }) });
            // "Roll again" on every face would never end.
            if (node.results.reduce((faces, r) => faces + (rollsAgain(r.effect) ? r.to - r.from + 1 : 0), 0) >= 6)
                issues.push({ path, message: msg("customIssues.ability.rollsAgainForever") });
            let next = 1;
            node.results.forEach((r, i) => {
                if (!Number.isInteger(r.from) || !Number.isInteger(r.to) || r.from < next || r.to < r.from || r.to > 6)
                    issues.push({ path: [...path, "results", i], message: msg("customIssues.ability.faces", { min: 1, max: 6 }) });
                next = Math.max(next, r.to + 1);
                if (!isLine(r.effect) || (byActivePlayer && r.effect.kind !== "leaf"))
                    issues.push({ path: [...path, "results", i], message: byActivePlayer ? msg("customIssues.ability.activePlayerResult") : msg("customIssues.ability.resultIsLine", words("youMay")) });
                checkEffect(r.effect, inner({ modes: [byActivePlayer && ctx.family === "m" ? "a" : "r"], line: true, lineAfterPeriod: ctx.periodBefore, inComposite: ctx.inComposite, result: true }), [...path, "results", i, "effect"], issues);
            });
            return;
        }
        case "sequence": {
            if (node.parts.length < 2 || node.parts.length > 4) issues.push({ path, message: msg("customIssues.ability.sequenceLength", { min: 2, max: 4 }) });
            if (ctx.followed) issues.push({ path, message: msg("customIssues.ability.sequenceFollowed") });
            // "A. roll-\n1: B, then C": the parser splits the whole text at its first ", then", inside the roll.
            if (ctx.line && ctx.lineAfterPeriod && node.link === "then") issues.push({ path, message: msg("customIssues.ability.lineThenAfterPeriod", words("then")) });
            // "A. At the end of the turn, B, then C": the parser splits at ", then" first, and C would happen now.
            if (ctx.heldAfterPeriod && node.link === "then") issues.push({ path, message: msg("customIssues.ability.heldThenAfterPeriod", words("then")) });
            node.parts.forEach((part, i) => {
                const last = i === node.parts.length - 1;
                // After "A. ", B's targets are chosen as it happens: B is always parsed as chosen on activation (whatever the
                // mode of A), its targets then chosen as it resolves (parseSequence, selectTargetsOnResolveEffect).
                const modes: Mode[] = node.link === "period" && i > 0 ? ["s"] : ctx.modes;
                // A conditional says it itself ("must be the whole effect").
                if (part.kind === "sequence" && (!last || part.link === node.link))
                    issues.push({ path: [...path, "parts", i], message: msg("customIssues.ability.onlyLastComposite", { example: "Loot 1. Gain 1¢, then take 1 damage." }) });
                // "A and B" is read as "A if you do, B" once the text has no ", then", period or "if you do" left to split at
                // (parseSplittedEffect): each side a single effect in one sentence, and "and" only between them.
                if (node.link === "and") {
                    const text = part.kind === "leaf" ? leafById.get(part.id)?.text ?? "" : "";
                    if (part.kind !== "leaf") issues.push({ path: [...path, "parts", i], message: msg("customIssues.ability.andSingle", words("and")) });
                    else if (/[.\n]|, then|if you do|otherwise/.test(text)) issues.push({ path: [...path, "parts", i], message: msg("customIssues.ability.andSeveralSentences", words("and")) });
                    else if (!last && text.includes(" and ")) issues.push({ path: [...path, "parts", i], message: msg("customIssues.ability.saysAnd", words("and")) });
                }
                // The chosen one is given to the first effect only; a trigger's referent stays with every effect.
                const referent = i === 0 || !ctx.chosen ? {} : { gives: undefined, chosen: false };
                // What follows "A, then " or "A. " is read as a text of its own: it leads it ("the active player …").
                // After "A. ", the parser has split at the first ", then" already: B's own ", then" would have been split.
                const periodBefore = i === 0 ? ctx.periodBefore : node.link === "period" || (node.link === "and" && ctx.periodBefore);
                const previous = node.parts[i - 1];
                const after = node.link === "then" && previous?.kind === "leaf" ? previous.id : undefined;
                const destroyed = ctx.destroyed || node.parts.slice(0, i).some(p => p.kind === "leaf" && p.id === "destroy-this");
                // A die roll or an amount a trigger gives ("it", "that damage") is one of the targets: an effect before that
                // does something else chooses or adds its own (the player forced to discard, the number discarded), and
                // "reroll it" would read those. Only effects that use it may come before.
                if (i > 0 && ctx.gives !== undefined && /[dic]/.test(ctx.gives) && !ctx.chosen && usesReferentFirst(part, ctx)
                    && node.parts.slice(0, i).some(p => !usesReferentFirst(p, ctx)))
                    issues.push({ path: [...path, "parts", i], message: msg("customIssues.ability.referentAfterOtherEffect", words("it")) });
                checkEffect(part, { ...ctx, ...referent, periodBefore, continues: i > 0 && node.link === "period", depth: ctx.depth + 1, modes, leads: i === 0 ? ctx.leads : true, followed: last ? null : node.link, inComposite: true, line: ctx.line, afterVerbWord: i === 0 && ctx.afterVerbWord, theyMay: i === 0 && ctx.theyMay, after, destroyed }, [...path, "parts", i], issues);
            });
            return;
        }
        case "choose": {
            if (ctx.followed) issues.push({ path, message: msg("customIssues.ability.chooseLast") });
            if (ctx.line) issues.push({ path, message: msg("customIssues.ability.notInsideLine") });
            if (ctx.afterVerbWord) issues.push({ path, message: msg("customIssues.ability.notAfterYouMay", words("youMay", "they")) });
            if (ctx.gives !== undefined) issues.push({ path, message: msg("customIssues.ability.alreadyAboutSomeone", words("them")) });
            if (node.who === "anotherPlayer" && node.link !== "period") issues.push({ path, message: msg("customIssues.ability.anotherPlayerPeriod", { example: "Choose another player" }) });
            if (node.link === "then" && ctx.periodBefore) issues.push({ path, message: msg("customIssues.ability.choosePeriodAfterPeriod") });
            // "Choose another player. A": A is read on its own, its targets chosen as it resolves. "Choose a player. A": A's
            // targets are chosen as it resolves. "Choose a player, then A": A's targets are chosen with the player.
            // "They A": A is read on its own for the chosen player, its targets chosen as it resolves; it can't say "you".
            if (node.they) {
                if (node.who === "playerOrMonster") issues.push({ path, message: msg("customIssues.ability.theyIsPlayer", words("They")) });
                if (node.effect.kind !== "leaf") issues.push({ path: [...path, "effect"], message: msg("customIssues.ability.singleAfterThey", words("they")) });
                // The parser reads the rest with each "they" as "you": a text that says "they" itself would change.
                else if (/they/.test(leafById.get(node.effect.id)?.text ?? "")) issues.push({ path: [...path, "effect"], message: msg("customIssues.ability.saysThey", words("they", "you")) });
                checkEffect(node.effect, inner({ family: "p", modes: ["r"], gives: undefined, chosen: false, afterVerbWord: true, they: true, theyIsYou: true, inComposite: true, periodBefore: node.link === "period" && node.who !== "anotherPlayer" }), [...path, "effect"], issues);
                return;
            }
            const modes: Mode[] = node.who === "anotherPlayer" ? ["r"] : node.link === "period" ? ["s"] : ctx.modes;
            const sub = inner({ modes, gives: CHOSEN_GIVES[node.who], chosen: true, inComposite: true, periodBefore: node.link === "period" && node.who !== "anotherPlayer" });
            checkEffect(node.effect, sub, [...path, "effect"], issues);
            if (!startsWithReferent(node.effect, sub))
                issues.push({ path: [...path, "effect"], message: node.who === "playerOrMonster" ? msg("customIssues.ability.sayWhatHappensToPlayerOrMonster") : msg("customIssues.ability.sayWhatHappensToPlayer", words("them", "thatPlayer")) });
            return;
        }
        case "conditional": {
            if (ctx.followed || ctx.inComposite) issues.push({ path, message: msg("customIssues.ability.conditionalWhole", words("IfYouDo", "otherwise")) });
            // After a trigger's "they", "you" in "if you do" would be read as another player.
            if (ctx.they) issues.push({ path, message: msg("customIssues.ability.notAfterThey", words("they")) });
            // What happened is what the effect before says: a sequence always says it did.
            if (node.first.kind !== "leaf" && !(node.first.kind === "youMay" && node.first.effect.kind === "leaf"))
                issues.push({ path: [...path, "first"], message: msg("customIssues.ability.conditionalFirst", words("youMay", "ifYouDo", "otherwise")) });
            if (node.second.kind === "conditional") issues.push({ path, message: msg("customIssues.ability.oneConditional", words("ifYouDo", "otherwise")) });
            if (node.link === "otherwise" && node.first.kind !== "youMay") issues.push({ path: [...path, "first"], message: msg("customIssues.ability.otherwiseAfterYouMay", words("Otherwise", "youMay")) });
            checkEffect(node.first, { ...ctx, depth: ctx.depth + 1, leads: ctx.leads, followed: "conditional", inComposite: true, line: false }, [...path, "first"], issues);
            // "A. If you do, B": a period ends A, so B is read as after a period (see the sequence above).
            checkEffect(node.second, { ...ctx, depth: ctx.depth + 1, modes: ["s"], leads: true, followed: null, inComposite: true, line: false, afterVerbWord: false, periodBefore: false, continues: false, destroyed: ctx.destroyed || (node.link === "ifYouDo" && node.first.kind === "leaf" && node.first.id === "destroy-this") }, [...path, "second"], issues);
            return;
        }
        case "atEndOfTurn":
        case "tillEndOfTurn":
        case "condition": {
            // Read where a text starts with it (parseTriggeredEffect, the "if a non-active player died, " prefix): all that
            // follows is its effect, parsed as a text of its own with its targets chosen as it happens.
            if (ctx.followed) issues.push({ path, message: msg("customIssues.ability.takesAllThatFollows") });
            if (ctx.line) issues.push({ path, message: msg("customIssues.ability.notALine") });
            if (ctx.afterVerbWord) issues.push({ path, message: msg("customIssues.ability.notAfterYouMay", words("youMay", "they")) });
            if (node.kind === "condition") {
                const condition = getCondition(node.id);
                if (!condition) issues.push({ path, message: msg("customIssues.ability.unknownCondition", { id: node.id }) });
                else {
                    checkNumbers(condition.slots, node.n, path, issues);
                    if (ctx.family === "m" && !condition.onMonster) issues.push({ path, message: msg("customIssues.ability.conditionAboutYou", words("you")) });
                }
                // "If …, A. Otherwise, B": the parser splits what follows the condition at its first "otherwise, ".
                if (node.otherwise) {
                    // The whole text is split at "otherwise, " first when the condition is a part of it.
                    if (ctx.inComposite) issues.push({ path, message: msg("customIssues.ability.conditionalWhole", words("IfYouDo", "otherwise")) });
                    // "Otherwise" after a line of "choose one-" or a roll's result would be read as part of it.
                    if (renderEffect(node.effect).includes("\n")) issues.push({ path: [...path, "effect"], message: msg("customIssues.ability.otherwiseAfterLines", words("otherwise")) });
                    checkEffect(node.otherwise, inner({ modes: ["r"], inTrigger: ctx.inTrigger, periodBefore: false, heldAfterPeriod: ctx.periodBefore || ctx.heldAfterPeriod }), [...path, "otherwise"], issues);
                }
                if (/\botherwise, /.test(renderEffect(node.effect))) issues.push({ path: [...path, "effect"], message: msg("customIssues.ability.otherwiseIsTheCondition", words("otherwise")) });
            } else {
                // A delayed trigger, made as the ability resolves: a trigger's effect would make one each time.
                if (ctx.inTrigger) issues.push({ path, message: msg("customIssues.ability.delayedInTrigger") });
                if (node.kind === "atEndOfTurn") {
                    // On a room or an event, the parser reads "at the end of the turn, " as each turn's (a lasting ability).
                    if (ctx.kind !== "item" && ctx.kind !== "loot") issues.push({ path, message: msg("customIssues.ability.atEndOfTurnCards") });
                    if (node.played && ctx.kind !== "loot") issues.push({ path, message: msg("customIssues.ability.playedOnlyLoot", { played: "The turn this was played" }) });
                } else {
                    checkNumbers(TILL_END_OF_TURN_SLOTS, node.n, path, issues);
                    if (node.n?.length === 2 && node.n[0]! >= node.n[1]!) issues.push({ path: [...path, "n"], message: msg("customIssues.ability.tillEndOfTurnOrder") });
                }
            }
            checkEffect(node.effect, inner({
                modes: ["r"], inTrigger: ctx.inTrigger || node.kind !== "condition", inComposite: ctx.inComposite,
                periodBefore: ctx.periodBefore, heldAfterPeriod: ctx.periodBefore || ctx.heldAfterPeriod,
            }), [...path, "effect"], issues);
            return;
        }
        case "each": {
            // "Each other player loses 1¢": the parser finds the leaf from its text written for "they" (eachText).
            if (ctx.family === "m" && !SUBJECTS_ON_MONSTER.has(node.who)) issues.push({ path, message: msg("customIssues.ability.eachAboutYou", words("you")) });
            if (ctx.afterVerbWord || ctx.they) issues.push({ path, message: msg("customIssues.ability.notAfterYouMay", words("youMay", "they")) });
            const leaf = node.effect.kind === "leaf" ? leafById.get(node.effect.id) : undefined;
            const said = leaf && eachText(leaf.text);
            if (node.effect.kind !== "leaf") issues.push({ path: [...path, "effect"], message: msg("customIssues.ability.eachSingle") });
            else if (leaf && !said) issues.push({ path: [...path, "effect"], message: msg("customIssues.ability.eachCantSay", words("you", "they")) });
            else if (said && leafByText.has(`${SUBJECT_TEXT[node.who]} ${said}`)) issues.push({ path, message: msg("customIssues.ability.eachIsALeaf") });
            checkEffect(node.effect, inner({ family: "p", modes: ["r"], gives: undefined, chosen: false, inComposite: true, periodBefore: ctx.periodBefore, line: ctx.line, result: ctx.result }), [...path, "effect"], issues);
            return;
        }
        case "repeat": {
            // Read where a text starts with it: all that follows is what is repeated, its targets chosen each time.
            if (ctx.followed) issues.push({ path, message: msg("customIssues.ability.takesAllThatFollows") });
            if (ctx.line) issues.push({ path, message: msg("customIssues.ability.notALine") });
            if (ctx.afterVerbWord) issues.push({ path, message: msg("customIssues.ability.notAfterYouMay", words("youMay", "they")) });
            const [[min, max]] = REPEAT_SLOTS as [Slot];
            if (!Number.isInteger(node.times) || node.times < min || node.times > max) issues.push({ path: [...path, "times"], message: msg("customIssues.ability.numberRange", { min, max }) });
            // What lasts or happens later would be made several times: "at the end of the turn", a card becoming an item.
            if (contains(node.effect, n => n.kind === "repeat" || n.kind === "atEndOfTurn" || n.kind === "tillEndOfTurn" || n.kind === "becomesItem"))
                issues.push({ path: [...path, "effect"], message: msg("customIssues.ability.repeatWhat") });
            checkEffect(node.effect, inner({ modes: ["r"], inTrigger: ctx.inTrigger, inComposite: ctx.inComposite, periodBefore: ctx.periodBefore, heldAfterPeriod: ctx.periodBefore || ctx.heldAfterPeriod }), [...path, "effect"], issues);
            return;
        }
        case "becomesItem": {
            // The card itself becomes the item: read where the text starts with it, all that follows is its wording.
            const where = ctx.kind === "loot" ? !ctx.cost && ctx.family === "l"
                : ctx.kind === "event" ? true
                : ctx.kind === "monster" && ctx.depth === 1 && DIES.has(ctx.trigger ?? "");
            if (!where) issues.push({ path, message: ctx.kind === "monster" ? msg("customIssues.ability.monsterBecomesItemAsItDies", { example: "when this dies, " }) : msg("customIssues.ability.becomesItemCards") });
            // `where`: a loot card, an event or a monster.
            else if (node.card !== ctx.kind || (node.it && node.card !== "monster")) issues.push({ path, message: msg(WORDING_FOR[ctx.kind as BecomesItemCard]) });
            if (ctx.followed || ctx.inComposite || ctx.afterVerbWord || (ctx.line && !ctx.result))
                issues.push({ path, message: msg("customIssues.ability.becomesItemWhole") });
            if (node.it && !ctx.aboutThis) issues.push({ path, message: msg("customIssues.ability.itAfterCardTrigger", { ...words("it"), example: "when this dies, " }) });
            // A loot card becomes a trinket (passive abilities); an event or a monster, an item.
            const kind: CardKind = ctx.kind === "loot" ? "trinket" : "item";
            const ability = node.ability;
            if (!CARD_ABILITIES[kind].includes(ability.kind) || ability.kind === "level" || ability.kind === "entersAsItem")
                issues.push({ path: [...path, "ability"], message: kind === "trinket" ? msg("customIssues.ability.trinketAbility") : msg("customIssues.ability.itemAbility") });
            else {
                if (ability.kind === "tap" && ability.cost) issues.push({ path: [...path, "ability"], message: msg("customIssues.ability.tapCostOnOneLine") });
                for (const issue of validateAbility(ability, kind)) issues.push({ ...issue, path: [...path, "ability", ...issue.path] });
                const text = itemAbilityText(ability);
                if (text.includes("\n")) issues.push({ path: [...path, "ability"], message: msg("customIssues.ability.itemAbilitySeveralLines") });
                if (text.includes("\"")) issues.push({ path: [...path, "ability"], message: msg("customIssues.ability.itemAbilityQuotes") });
            }
            return;
        }
    }
}

/** Whether the engine runs this ability correctly on this kind of card. Empty when it does. */
export function validateAbility(node: AbilityNode, kind: CardKind): CatalogueIssue[] {
    const issues: CatalogueIssue[] = [];
    if (!CARD_ABILITIES[kind].includes(node.kind)) issues.push({ path: [], message: msg(NOT_ON_KIND[kind]) });
    const family: Family = node.kind === "paid" && kind === "loot" ? "l" : CARD_FAMILY[kind];
    const top: Context = { family, modes: ["s"], kind, inTrigger: false, chosen: false, periodBefore: false, continues: false, aboutThis: false, leads: true, followed: null, inComposite: false, line: false, afterVerbWord: false, they: false, theyMay: false, theyIsYou: false, result: false, lineAfterPeriod: false, depth: 1 };
    switch (node.kind) {
        case "tap":
        case "paid": {
            // "[Tap Effect] A:\nB" is a cost and an effect: an effect whose first line ends with ":" would be read as a cost.
            if (node.kind === "tap" && !node.cost && renderEffect(node.effect).split("\n")[0]!.trim().endsWith(":"))
                issues.push({ path: ["effect"], message: msg("customIssues.ability.firstLineIsCost") });
            if (node.cost) {
                const cost = costById.get(node.cost.id);
                if (!cost) issues.push({ path: ["cost"], message: msg("customIssues.ability.unknownCost", { id: node.cost.id }) });
                else checkNumbers(cost.slots, node.cost.n, ["cost"], issues);
            } else if (node.kind === "paid") issues.push({ path: ["cost"], message: msg("customIssues.ability.paidNeedsCost") });
            const said = renderEffect(node.effect).toLowerCase();
            // Loops a bot (or a player) can run forever, found by the fuzz (stacks of 2000 effects): "[Tap Effect] … Recharge
            // this." with the ability kept (officially: on a roll's result, or once this became a copy of another item)…
            if (node.kind === "tap" && /(^|[.\n] *)recharge this\b/.test(said) && !/\bthis becomes a copy\b/.test(said))
                issues.push({ path: ["effect"], message: msg("customIssues.ability.rechargesItself") });
            // … and "Discard your hand:" on a card used again and again (not a loot card, played once), free with no loot
            // card, for an effect that doesn't use them (officially: a loot card's "where x is the number of loot cards
            // discarded").
            if (node.cost?.id === "discard-your-hand" && kind !== "loot" && !/\bdiscarded\b/.test(said))
                issues.push({ path: ["cost"], message: msg("customIssues.ability.freeWithEmptyHand") });
            checkEffect(node.effect, { ...top, cost: node.cost?.id, destroyed: node.cost?.id === "destroy-this" }, ["effect"], issues);
            break;
        }
        case "play":
            checkEffect(node.effect, top, ["effect"], issues);
            break;
        case "event":
            checkEffect(node.effect, { ...top, modes: ["r"] }, ["effect"], issues);
            break;
        case "static": {
            const leaf = leafById.get(node.id);
            if (!leaf) { issues.push({ path: [], message: msg("customIssues.ability.unknownAbility", { id: node.id }) }); break; }
            checkNumbers(leaf.slots, node.n, [], issues);
            if (NOT_OFFERED[leaf.id]) issues.push({ path: [], message: msg("customIssues.ability.notOffered", { why: NOT_OFFERED[leaf.id]! }) });
            if (leaf.kind !== "static") issues.push({ path: [], message: msg("customIssues.ability.notLasting") });
            // A room's were run from a room ("o"), a trinket's from an item or a trinket ("t").
            else if (!leaf.works.split(" ").some(w => (kind === "room" ? ["o"] : kind === "trinket" ? ["p", "t"] : [family]).includes(w[0]!))) issues.push({ path: [], message: msg("customIssues.ability.doesntWorkOn", { card: A_CARD[kind] }) });
            else if (!thisFits(leaf.text, kind)) issues.push({ path: [], message: thisMessage(leaf.text, kind) });
            // On a monster, "you" is the monster: a monster has no turn and doesn't decide.
            else if (kind === "monster" && /^you\b|\byour turn\b/.test(leaf.text)) issues.push({ path: [], message: msg("customIssues.ability.monsterYou", { ...words("you"), example: "the active player …" }) });
            if (node.while) {
                // On while the condition is so: what the ability set up is undone when it stops being so.
                const condition = getCondition(node.while.id);
                if (!condition?.while) issues.push({ path: ["while"], message: msg("customIssues.ability.notAWhile", { id: node.while.id }) });
                else {
                    checkNumbers(condition.slots, node.while.n, ["while"], issues);
                    if (kind === "monster" && !condition.onMonster) issues.push({ path: ["while"], message: msg("customIssues.ability.conditionAboutYou", words("you")) });
                }
                if (/\bwhile\b|\bthis enters play\b|\bthis turn\b|till end of turn|\beach turn\b/.test(leaf.text)) issues.push({ path: [], message: msg("customIssues.ability.whileHasItsOwn") });
            }
            break;
        }
        case "trigger": {
            const trigger = triggerById.get(node.id);
            if (!trigger) { issues.push({ path: [], message: msg("customIssues.ability.unknownTrigger", { id: node.id }) }); break; }
            checkNumbers(trigger.slots, node.n, [], issues);
            if (!trigger.on.includes(family === "m" ? "m" : "p") || (trigger.cards && !trigger.cards.includes(kind)))
                issues.push({ path: [], message: DIES.has(trigger.id) ? msg("customIssues.ability.onlyMonsterDies", { card: A_CARD[kind] })
                    : trigger.cards ? msg("customIssues.ability.triggerOnlyFits", { cards: issueList(trigger.cards.map(k => A_CARD[k]), "or") })
                    : trigger.on === "m" ? msg("customIssues.ability.monsterTrigger", { card: A_CARD[kind] })
                    : msg("customIssues.ability.playerTrigger", { card: A_CARD[kind] }) });
            if (trigger.noOr && renderEffect(node.effect).includes(" or "))
                issues.push({ path: ["effect"], message: msg("customIssues.ability.saysOr", { ...words("or"), example: "would roll a 1 or 2" }) });
            if (trigger.theyAsYou && renderEffect(node.effect).includes("they"))
                issues.push({ path: ["effect"], message: msg("customIssues.ability.saysThey", words("they", "you")) });
            // "Each time you would deal damage …, the active player deals 3 damage …": sets itself off again and again (not
            // on a roll's result, nor a choice to; officially: combat damage, not set off by the damage it deals).
            const effectText = renderEffect(node.effect).toLowerCase();
            if ((node.id === "you-deal-damage" || node.id === "you-would-deal-damage") && /\bdeals? /.test(effectText) && !/roll-|\bmay\b/.test(effectText))
                issues.push({ path: ["effect"], message: msg("customIssues.ability.triggersItself") });
            const as = trigger.as && !(trigger.thisStays && /^this\b/.test(renderEffect(node.effect))) ? trigger.as : undefined;
            checkEffect(node.effect, { ...top, family: as ?? family, thisIsMonster: as !== undefined && family === "m", modes: ["r"], gives: trigger.gives, inTrigger: true, trigger: node.id, aboutThis: /\bthis\b/.test(trigger.text), afterVerbWord: trigger.they === true, they: trigger.they === true, theyMay: trigger.theyMay === true }, ["effect"], issues);
            break;
        }
        case "level": {
            if (!Number.isInteger(node.level) || node.level < 1 || node.level > MAX_LEVEL) issues.push({ path: ["level"], message: msg("customIssues.ability.levelRange", { min: 1, max: MAX_LEVEL }) });
            if (node.ability.kind !== "static" && node.ability.kind !== "trigger") issues.push({ path: ["ability"], message: msg("customIssues.ability.lastingOrTrigger") });
            else for (const issue of validateAbility(node.ability, kind)) issues.push({ ...issue, path: ["ability", ...issue.path] });
            break;
        }
        case "entersAsItem":
            break; // its other abilities: see validateCard and abilityKind
        case "soul": {
            const inner = node.ability;
            if (inner.kind !== "static" && inner.kind !== "trigger") { issues.push({ path: ["ability"], message: msg("customIssues.ability.lastingOrTrigger") }); break; }
            // Its controller's, as a card they control: "you" is the player, and "this" would be the soul.
            for (const issue of validateAbility(inner, "item")) issues.push({ ...issue, path: ["ability", ...issue.path], message: asSoul(issue.message) });
            if (/\bthis\b(?! (turn|way)\b)/.test(renderAbility(inner).toLowerCase())) issues.push({ path: ["ability"], message: msg("customIssues.ability.soulSaysThis", words("this")) });
            if (SOUL_UNSUPPORTED[inner.id]) issues.push({ path: ["ability"], message: msg("customIssues.ability.notFromSoul", { why: SOUL_UNSUPPORTED[inner.id]! }) });
            break;
        }
    }
    const text = renderAbility(node);
    if (text.length > CUSTOM_CARD_LIMITS.charactersPerAbility) issues.push({ path: [], message: msg("customIssues.ability.tooLong", { max: CUSTOM_CARD_LIMITS.charactersPerAbility }) });
    return issues;
}

/** "An item card can't have this kind of ability." */
const NOT_ON_KIND: Record<CardKind, `customIssues.${string}`> = {
    item: "customIssues.ability.notOnKind.item",
    trinket: "customIssues.ability.notOnKind.trinket",
    loot: "customIssues.ability.notOnKind.loot",
    room: "customIssues.ability.notOnKind.room",
    monster: "customIssues.ability.notOnKind.monster",
    event: "customIssues.ability.notOnKind.event",
    curse: "customIssues.ability.notOnKind.curse",
};

/** Messages that say "doesn't fit {{card}}": about a soul's ability, checked as an item's, they say "a soul's ability". */
const DOESNT_FIT: ReadonlySet<string> = new Set(["customIssues.ability.onlyMonsterDies", "customIssues.ability.monsterTrigger", "customIssues.ability.playerTrigger"]);

/** A message about a soul's ability, checked as an item's: it says "a soul's ability". */
function asSoul(message: SerializedTranslation): SerializedTranslation {
    const card = message.interpolates?.card;
    const aboutItem = typeof card === "object" && !Array.isArray(card) && card.key === A_CARD.item.key;
    if (aboutItem && DOESNT_FIT.has(message.key)) return { ...message, interpolates: { ...message.interpolates, card: msg("customIssues.ability.aSoulsAbility") } };
    if (aboutItem && message.key === "customIssues.ability.doesntWorkOn") return msg("customIssues.ability.doesntWorkInSoul");
    return message;
}

/** The highest level a "[LVn Effect]" ability can have (official cards go up to 25). */
export const MAX_LEVEL = 30;
/** Abilities that give a card levels: its "[LVn Effect]" abilities need one. */
const GIVES_LEVELS = /\bthis levels up\b|\bthis starts at level\b/;
/** Abilities about the card being attacked: on a room or an item, it needs "This room/item can be attacked." */
const ABOUT_BEING_ATTACKED = /\bagainst this\b|^when an attack is declared on this\b/i;

/**
 * What the card's abilities need from each other, once each is valid on its own (validateAbility). Each issue's path
 * starts with the ability's index.
 * - A "[LVn Effect]" ability needs another one that gives the card levels ("this levels up", "this starts at level").
 * - On a room or an item, an ability about being attacked needs "This room can be attacked." ("This item …"), and the
 *   card its stats (customCards.ts).
 * - The card becomes an item once at most ("this becomes an item with" is found by its text). An event that becomes an
 *   item as it enters play has the item's abilities besides (abilityKind), at least one; an event that becomes an item
 *   with "…" has no other ability (the engine runs only that one on the event).
 * - A character (read as an item, with `character`) stays in play: nothing moves "this" (the engine leaves it). It stays
 *   a character: nothing makes "this" a copy of an item (the engine leaves it too).
 */
export function validateCard(abilities: readonly AbilityNode[], kind: CardKind, options: { character?: boolean } = {}): CatalogueIssue[] {
    const issues: CatalogueIssue[] = [];
    const texts = abilities.map(renderAbility);
    const levels = abilities.some((a, i) => a.kind !== "level" && GIVES_LEVELS.test(texts[i]!.toLowerCase()));
    const attackable = abilities.some(a => a.kind === "static" && CAN_BE_ATTACKED.has(a.id));
    const entersAsItem = abilities.filter(a => a.kind === "entersAsItem").length;
    const becomesItem = texts.filter(t => BECOMES_ITEM_WITH.test(t)).length;
    abilities.forEach((a, i) => {
        if (a.kind === "level" && !levels)
            issues.push({ path: [i], message: msg("customIssues.abilities.levelNeedsLevels", { levelsUp: "this levels up", startsAtLevel: "this starts at level" }) });
        if ((kind === "room" || kind === "item") && !attackable && ABOUT_BEING_ATTACKED.test(texts[i]!))
            issues.push({ path: [i], message: msg(kind === "room" ? "customIssues.abilities.aboutBeingAttacked.room" : "customIssues.abilities.aboutBeingAttacked.item", { ability: `This ${kind} can be attacked.` }) });
        if (entersAsItem > 0 && (ABOUT_BEING_ATTACKED.test(texts[i]!) || (a.kind === "static" && CAN_BE_ATTACKED.has(a.id))))
            issues.push({ path: [i], message: msg("customIssues.abilities.eventNoStats") });
        if ((a.kind === "entersAsItem" && entersAsItem > 1) || (BECOMES_ITEM_WITH.test(texts[i]!) && (becomesItem > 1 || entersAsItem > 0)))
            issues.push({ path: [i], message: msg("customIssues.abilities.becomesItemOnce") });
        if (kind === "event" && becomesItem > 0 && entersAsItem === 0 && abilities.length > 1 && !BECOMES_ITEM_WITH.test(texts[i]!))
            issues.push({ path: [i], message: msg("customIssues.abilities.eventItemOnlyAbility") });
        // Its other abilities are the item's (abilityKind): an event's effect would run as the item enters play.
        if (kind === "event" && entersAsItem > 0 && a.kind !== "entersAsItem" && !CARD_ABILITIES.item.includes(a.kind))
            issues.push({ path: [i], message: msg(NOT_ON_KIND.item) });
        if (a.kind === "tap" && abilities.findIndex(b => b.kind === "tap") < i)
            issues.push({ path: [i], message: ONE_TAP_ABILITY });
        const moves = options.character ? MOVES_THIS.exec(texts[i]!) : null;
        if (moves) issues.push({ path: [i], message: msg("customIssues.abilities.characterStays", { text: moves[0].toLowerCase() }) });
        const copies = options.character ? BECOMES_A_COPY.exec(texts[i]!) : null;
        if (copies) issues.push({ path: [i], message: msg("customIssues.abilities.characterStaysCharacter", { text: copies[0].toLowerCase() }) });
    });
    if (entersAsItem > 0 && abilities.length === entersAsItem)
        issues.push({ path: [abilities.findIndex(a => a.kind === "entersAsItem")], message: msg("customIssues.abilities.itemNeedsAbility") });
    return issues;
}

const BECOMES_ITEM_WITH = /\b(this|it) becomes an item with "/i;
/** What takes "this" out of play, or to another player: not a character (validateCard). */
const MOVES_THIS = /\bdestroy this\b|\bgive this (card )?to\b|\bswap this with\b|\bthis becomes a soul\b|\bput this (into|on|in)\b/i;
/** What makes "this" a copy of an item: not a character, which would become that item, its stats with it (validateCard). */
const BECOMES_A_COPY = /\bthis becomes a copy\b/i;

/**
 * The kind of card an ability is validated for (validateAbility): an event that becomes an item as it enters play
 * ("When this enters play, it becomes an item. …", Golden Idol) has its other abilities as the item's.
 */
export function abilityKind(abilities: readonly AbilityNode[], kind: CardKind, ability: AbilityNode): CardKind {
    return kind === "event" && ability.kind !== "entersAsItem" && abilities.some(a => a.kind === "entersAsItem") ? "item" : kind;
}
