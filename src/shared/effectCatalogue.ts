/**
 * Effect catalogue (CUSTOM_CARDS_PLAN.md §4): the building blocks of a custom card's abilities and the rules that join
 * them. The card maker builds abilities as trees of these blocks; `renderAbility` turns a tree into the canonical
 * English text that goes into `effectOutcome`, and `validateAbility` tells whether the engine runs it correctly.
 *
 * - Leaves (effectCatalogueLeaves.ts, generated): the texts the parser knows, with where each one works. Each was run
 *   in a game from each kind of card, with its targets chosen on activation and on resolve (scripts/effectCatalogue.ts).
 * - Triggers: "each time ...", "at the end of your turn, ..." in front of an effect, on a passive ability.
 * - Logic: "you may", "choose one-", a roll's results, "then", ". ", "if you do", "otherwise", and "choose a player,
 *   then …", which says who "them" is.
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
import { CUSTOM_CARD_LIMITS, type CustomCard } from "./customCards";
import { LEAVES } from "./effectCatalogueLeaves";

/* Contexts */

/**
 * Who "you" and "this" are as an ability runs:
 * - "p": a card a player controls (treasure, eternal, character, trinket, a curse on them); for a room, the active player;
 * - "l": a loot card being played;
 * - "e": an event (a monster card that isn't attacked), for the active player;
 * - "m": a monster in a slot: "this" is the monster, and it isn't a player.
 * A room is "p", but where a leaf works on a room was run from a room in play: "o" in `works`.
 */
export type Family = "p" | "l" | "e" | "m";
/**
 * When targets are chosen: "s" as the ability is put on the stack (↷, $, loot), "r" as it resolves (triggers, events,
 * "you may", rolls). "a": as the result of a roll the active player makes from a monster (a mode of its own, audited apart).
 */
export type Mode = "s" | "r" | "a";
/** What a trigger gives its effect ("they", "them", "it", "that player"): a player, a monster, a dice roll. */
export type Referent = "p" | "m" | "d";

/** [min, max, what it counts]. */
export type Slot = readonly [number, number, string];

export interface Leaf {
    id: string;
    /** Canonical English, lowercase. {0}, {1}…: numbers. "X" stays as written ("loot X, where X is …"). */
    text: string;
    slots?: readonly Slot[];
    /** "static": lasts while its card is in play ("this can't be attacked"). Only a passive ability on its own. */
    kind?: "static";
    /** Family + mode where it works on its own, e.g. "ps pr ls lr er"; "o" for a room (run from a room in play). */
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
    /** What it gives its effect ("them", "it"). */
    gives?: Referent;
    /** With `as`: an effect that starts with "this" stays the card's ("…, this heals 2 [hp]"). */
    thisStays?: boolean;
    official: number;
}

export interface Cost {
    id: string;
    text: string;
    slots?: readonly Slot[];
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
    // Damage
    { id: "you-take-damage", text: "each time you take damage, ", on: "p", official: 12 },
    { id: "you-deal-damage", text: "each time you deal damage, ", on: "p", official: 1 },
    { id: "you-deal-combat-damage", text: "each time you deal combat damage, ", on: "p", official: 2 },
    { id: "you-deal-combat-damage-to-monster", text: "each time you deal combat damage to a monster, ", on: "p", official: 3 },
    { id: "you-deal-combat-damage-on-roll", text: "each time you deal combat damage to a monster on an attack roll of {0}, ", slots: [D6], on: "p", official: 1 },
    { id: "you-take-combat-damage-on-roll", text: "each time you take combat damage from a monster or player on an attack roll of {0}, ", slots: [D6], on: "p", gives: "m", official: 1 },
    // "You" is then the monster that took damage.
    { id: "a-monster-takes-damage", text: "each time a monster takes damage, ", on: "m", official: 1 },
    { id: "this-takes-damage", text: "each time this takes damage, ", on: "m", official: 14 },
    { id: "this-takes-combat-damage", text: "each time this takes combat damage, ", on: "m", official: 2 },
    { id: "this-takes-combat-damage-on-roll", text: "each time this takes combat damage on an attack roll of {0}, ", slots: [D6], on: "m", official: 1 },
    { id: "this-deals-damage", text: "each time this deals damage, ", on: "m", official: 1 },
    { id: "this-deals-combat-damage", text: "each time this deals combat damage, ", on: "m", official: 6 },
    { id: "this-deals-combat-damage-to-a-player", text: "each time this deals combat damage to a player, they ", on: "m", as: "p", they: true, official: 3 },
    // Deaths and kills
    { id: "you-die", text: "each time you die, ", on: "p", official: 12 },
    { id: "you-die-after-penalties", text: "each time you die, after paying penalties, ", on: "p", official: 0 },
    { id: "you-die-before-penalties", text: "each time you die, before paying penalties, ", on: "p", official: 3 },
    { id: "when-you-die-before-penalties", text: "when you die, before paying penalties, ", on: "p", official: 5 },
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
    // Attacks
    { id: "you-declare-an-attack", text: "each time you declare an attack, ", on: "p", official: 3 },
    { id: "you-miss-an-attack-roll", text: "each time you miss an attack roll, ", on: "p", official: 2 },
    { id: "you-roll-an-attack-roll-of", text: "each time you roll an attack roll of {0}, ", slots: [D6], on: "p", official: 2 },
    { id: "attack-declared-on-this", text: "when an attack is declared on this, ", on: "m", official: 6 },
    { id: "attacking-player-misses", text: "each time the attacking player misses an attack roll, ", on: "m", official: 2 },
    { id: "attacking-player-rolls", text: "each time the attacking player rolls an attack roll of {0}, they ", slots: [D6], on: "m", as: "p", they: true, official: 13 },
    // "You" is the attacking player, unless the effect is the monster's ("this heals 2 [hp]").
    { id: "attacking-player-rolls-of", text: "each time the attacking player rolls an attack roll of {0}, ", slots: [D6], on: "m", as: "p", thisStays: true, official: 7 },
    // Rolls
    { id: "a-player-rolls", text: "each time a player rolls a {0}, ", slots: [D6], on: "pm", gives: "d", official: 28 },
    { id: "a-player-rolls-they", text: "each time a player rolls a {0}, they ", slots: [D6], on: "pm", as: "p", they: true, official: 0 },
    { id: "the-active-player-rolls", text: "when the active player rolls a {0}, ", slots: [D6], on: "pm", official: 0 },
    { id: "you-roll-the-same-twice", text: "each time you roll the same result twice in a row on each of your turns, ", on: "p", official: 1 },
    { id: "a-player-rolls-the-same-twice", text: "each time a player rolls the same result twice in a row on the same turn, ", on: "pm", official: 1 },
    // Items, shop, souls
    { id: "you-activate-an-item", text: "each time you activate an item, ", on: "p", official: 2 },
    { id: "a-player-activates-an-item", text: "each time a player activates an item, they ", on: "pm", as: "p", they: true, official: 1 },
    { id: "you-purchase", text: "each time you purchase a shop item, ", on: "p", official: 1 },
    { id: "you-gain-a-soul", text: "each time you gain or are given a soul, ", on: "p", official: 1 },
    { id: "you-gain-or-purchase-this", text: "when you gain or purchase this, ", on: "p", cards: ["item"], official: 5 },
    // This card
    { id: "enters-play", text: "when this enters play, ", on: "p", cards: ["item", "room", "trinket"], official: 12 },
    { id: "this-reaches-hp", text: "when this reaches {0} [hp] , ", slots: [[1, 9, "hp"]], on: "m", official: 1 },
    { id: "nth-counter", text: "when the {0} counter is put on this, ", slots: [[2, 12, "counters"]], on: "pm", official: 4 },
];

/* Costs, before ":" in a $ ability or a ↷ ability with a cost. */

export const COSTS: readonly Cost[] = [
    { id: "pay-coins", text: "pay {0}¢", slots: [[1, 20, "coins"]], official: 17 },
    { id: "remove-counters", text: "remove {0} counters from this", slots: [[2, 10, "counters"]], official: 11 },
    { id: "discard-a-loot-card", text: "discard a loot card", official: 10 },
    { id: "destroy-this", text: "destroy this", official: 4 },
    { id: "remove-a-counter", text: "remove a counter from this", official: 3 },
    { id: "pay-hp", text: "pay {0} [hp]", slots: [[1, 3, "hp"]], official: 3 },
    { id: "discard-loot-cards", text: "discard {0} loot cards", slots: [[2, 4, "loot"]], official: 1 },
    { id: "discard-your-hand", text: "discard your hand", official: 1 },
    { id: "destroy-an-item", text: "destroy an item you control", official: 1 },
    { id: "destroy-items", text: "destroy {0} items you control", slots: [[2, 3, "items"]], official: 1 },
    { id: "give-an-item", text: "give another non-eternal item you control to another player", official: 1 },
];

/* Cards */

/**
 * What abilities a card can have, from its type:
 * - item: treasure, eternal, character: ↷, $, static, trigger;
 * - trinket: a loot card that stays in play: static, trigger;
 * - loot: a loot card that is played: its effect, or a $ ability;
 * - room: $, static, trigger ("you" is the active player);
 * - monster: static, trigger ("this" is the monster);
 * - event: its effect, for the active player;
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
    item: ["tap", "paid", "static", "trigger"],
    trinket: ["static", "trigger"],
    loot: ["play", "paid"],
    room: ["paid", "static", "trigger"],
    monster: ["static", "trigger"],
    event: ["event"],
    curse: ["static", "trigger"],
};

/* Trees */

export interface Numbers { n?: number[] }
export type EffectNode =
    | { kind: "leaf"; id: string } & Numbers
    | { kind: "youMay"; effect: EffectNode }
    /** 2 to 4 options, each a leaf on one line. */
    | { kind: "chooseOne"; options: EffectNode[] }
    /** Faces 1 to 6, in order, each at most once. "activePlayer": "the active player rolls-", how a monster has a roll made. */
    | { kind: "roll"; by?: "activePlayer"; results: { from: number; to: number; effect: EffectNode }[] }
    /** "A, then B" (B's targets are chosen with A's) or "A. B" (B's as it happens). */
    | { kind: "sequence"; link: "then" | "period"; parts: EffectNode[] }
    /** "A. If you do, B." / "A. Otherwise, B.": B when A happened, or didn't. */
    | { kind: "conditional"; link: "ifYouDo" | "otherwise"; first: EffectNode; second: EffectNode }
    /**
     * "Choose a player, then A" / "Choose a player. A" / "Choose another player. A" / "Choose a player or monster, then A":
     * A is about the chosen one ("steal 1¢ from them", "that player dies"). "Another player" takes a new sentence.
     * `they`: "Choose another player. They gain 5¢.": A is done by the chosen player, as "you".
     */
    | { kind: "choose"; who: Chosen; link: "then" | "period"; effect: EffectNode; they?: boolean };

export type Chosen = "player" | "anotherPlayer" | "playerOrMonster";
const CHOSEN_TEXT: Record<Chosen, string> = { player: "choose a player", anotherPlayer: "choose another player", playerOrMonster: "choose a player or monster" };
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
    [/\bthis item\b|\brecharge this\b|\bswap this with\b|\bthis becomes a copy\b|\bthis copies a ↷|\bthis levels\b|\bthis starts at level\b|\bthis is higher than level\b|\bthis gains (all of )?(the abilities|that item's abilities)\b|\bthis loses eternal\b|\bgive this (card )?to another player\b/, ["item"]],
    [/^this (dies|heals|takes|gains \{0\} \[)|\bagainst this\b|\bthis has -?\{0\} \[|\bif this would die\b|\bthis would (take|die)\b/, ["monster"]],
    [/\bthis (deals|kills)\b/, ["monster", "event"]],
    [/\bput this into discard\b/, ["monster", "event", "curse", "room"]],
    [/\bput this (on top of the monster deck|in the monster deck)\b/, ["monster", "event", "curse"]],
    [/\bput this on the bottom of the loot deck\b|\bgive this to the player to your left\b/, ["loot", "trinket"]],
    [/\bas you play this\b|\bto play this\b/, ["loot"]],
    [/\bcounters? (on|from) this\b|\b(on|under) this\b|\bthis (has|starts with) \{0\}\+? counters\b|\bcounters on it\b/, ["item", "trinket", "room", "monster", "curse"]],
];

/** Leaves the rules above leave nowhere to be: the card maker doesn't offer them. */
export const NOT_OFFERED: Readonly<Record<string, string>> = {
    "the-first-time-this-would-die-each-turn-prevent-death-this-heals": "a monster's passive ability, which the parser reads only inside another ability",
    "this-item-can-be-attacked": "said of an item, but the engine ran it only from a monster",
};

function thisFits(text: string, kind: CardKind): boolean {
    return THIS_IS.every(([pattern, kinds]) => !pattern.test(text) || kinds.includes(kind));
}

/** A monster's own ability: "you" is the monster, which doesn't roll, answer "you may" or pick an option. */
const MONSTER_DOESNT_DECIDE = "A monster doesn't roll, decide or pick an option: have the active player roll (\"the active player rolls-\"), or use a trigger that is about a player.";

export type AbilityNode =
    | { kind: "tap"; cost?: { id: string } & Numbers; effect: EffectNode }
    | { kind: "paid"; cost: { id: string } & Numbers; effect: EffectNode }
    | { kind: "play"; effect: EffectNode }
    | { kind: "event"; effect: EffectNode }
    | { kind: "static"; id: string } & Numbers
    | { kind: "trigger"; id: string; effect: EffectNode } & Numbers;

/* Lookup */

/**
 * Lasting abilities the passive parser reads by how they start, not as a `case`: they aren't among the generated leaves.
 * Checked by the catalogue test as the other leaves are.
 */
export const EXTRA_LEAVES: readonly Leaf[] = [
    { id: "this-takes-no-combat-damage-on-attack-rolls-of-x", text: "this takes no combat damage on attack rolls of {0}", slots: [[1, 6, "dice"]], kind: "static", works: "ms", category: "combat", official: 4, seen: "b2-hopper" },
    { id: "you-take-no-combat-damage-on-attack-rolls-of-x", text: "you take no combat damage on attack rolls of {0}", slots: [[1, 6, "dice"]], kind: "static", works: "ps", category: "combat", official: 5 },
];
/** Every leaf the card maker offers blocks from. */
export const ALL_LEAVES: readonly Leaf[] = [...LEAVES, ...EXTRA_LEAVES];
const leafById = new Map(ALL_LEAVES.map(l => [l.id, l]));
const triggerById = new Map(TRIGGERS.map(t => [t.id, t]));
const costById = new Map(COSTS.map(c => [c.id, c]));
export const getLeaf = (id: string): Leaf | undefined => leafById.get(id);
export const getTrigger = (id: string): Trigger | undefined => triggerById.get(id);
export const getCost = (id: string): Cost | undefined => costById.get(id);
export { LEAVES };

/* Rendering */

function fill(text: string, n: readonly number[] = []): string {
    return text.replace(/\{(\d+)\}/g, (_, i: string) => {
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
        case "roll": return `${node.by === "activePlayer" ? "the active player rolls" : "roll"}-\n${node.results.map(r => `${r.from === r.to ? r.from : `${r.from}-${r.to}`}: ${endSentence(renderEffect(r.effect))}`).join("\n")}`;
        case "sequence": return node.parts.map(renderEffect).map((t, i, all) => node.link === "period" && i < all.length - 1 ? endSentence(t) : t).join(node.link === "then" ? ", then " : " ");
        case "conditional": return `${endSentence(renderEffect(node.first))} ${node.link === "ifYouDo" ? "if you do" : "otherwise"}, ${renderEffect(node.second)}`;
        case "choose": return `${CHOSEN_TEXT[node.who]}${node.link === "then" ? ", then " : ". "}${node.they ? "they " : ""}${renderEffect(node.effect)}`;
    }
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
                ? `[Tap Effect] ${sentenceCase(`${fill(costById.get(node.cost.id)?.text ?? "", node.cost.n)}:\n${endSentence(renderEffect(node.effect))}`)}`
                : `[Tap Effect] ${sentenceCase(endSentence(renderEffect(node.effect)))}`;
        case "paid":
            return `[Paid Effect] ${sentenceCase(`${fill(costById.get(node.cost.id)?.text ?? "", node.cost.n)}:\n${endSentence(renderEffect(node.effect))}`)}`;
        case "play":
        case "event":
            return sentenceCase(endSentence(renderEffect(node.effect)));
        case "static":
            return sentenceCase(endSentence(fill(leafById.get(node.id)?.text ?? `<${node.id}>`, node.n)));
        case "trigger":
            return sentenceCase(endSentence(fill(triggerById.get(node.id)?.text ?? `<${node.id}>`, node.n) + renderEffect(node.effect)));
    }
}

/* Validation */

export interface CatalogueIssue {
    /** Where in the tree, e.g. ["effect", "parts", 1]. */
    path: (string | number)[];
    message: string;
}

/** Texts the parser reads as the start of a longer effect: such a leaf can't come first in "A, then B" or "A. B". */
const LEADS_THE_TEXT = /^(the active player |the first time |they\b|kill |destroy \{0\} items you control|roll|choose one-|choose another player\.|give this to another player and roll-|this becomes an item|it becomes an item|when |each time |at the |as your turn |while |if |you may |till |before |after |\[curse\])/;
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
    followed: "then" | "period" | "conditional" | null;
    /** It is in a sequence or a conditional: the parser splits that text at ", then", ". ", "if you do", "otherwise". */
    inComposite: boolean;
    /** It is one line of a "choose one-" or a roll. */
    line: boolean;
    /** It comes after "you may" or "they". */
    afterVerbWord: boolean;
    /** Under a "they" trigger: the parser reads it for that player only without "you" in it. */
    they: boolean;
    depth: number;
}

function checkNumbers(slots: readonly Slot[] | undefined, n: readonly number[] | undefined, path: (string | number)[], issues: CatalogueIssue[]): void {
    const count = slots?.length ?? 0;
    if ((n?.length ?? 0) !== count) {
        issues.push({ path, message: `Expected ${count} number(s).` });
        return;
    }
    slots?.forEach(([min, max], i) => {
        const v = n![i]!;
        if (!Number.isInteger(v) || v < min || v > max) issues.push({ path: [...path, "n", i], message: `Must be between ${min} and ${max}.` });
    });
}

/**
 * Whether it works on its own here, or with what "them" is. The referent runs were made from a player's card and from a
 * monster: a loot card or an event is "you" as a player's card is (checked by the catalogue test).
 */
function leafWorks(leaf: Leaf, ctx: Context): boolean {
    const works = leaf.works.split(" ");
    // A room's abilities were run from a room ("o"): "this" is the room, "you" the active player.
    const where = ctx.kind === "room" && ctx.family === "p" ? "o" : ctx.family;
    return usesReferent(leaf, ctx) || ctx.modes.every(mode => works.includes(where + mode));
}

/** Whether it acts on what "them" is, whatever it is. A chosen one must be named ("the player who killed it" isn't). */
function usesReferent(leaf: Leaf, ctx: Pick<Context, "family" | "gives" | "chosen">): boolean {
    const needs = leaf.needs?.split(" ") ?? [];
    const family = ctx.family === "m" ? "m" : "p";
    return ctx.gives !== undefined && ctx.gives.split("").every(r => needs.includes(family + r)) && (!ctx.chosen || NAMES_THE_CHOSEN.test(leaf.text));
}

const NAMES_THE_CHOSEN = /\b(them|they|their|that player)\b/;

/** A line of "choose one-" or of a roll: an effect, or effects one after the other ("Discard your hand, then loot 3."). */
function isLine(node: EffectNode): boolean {
    return node.kind === "leaf" || (node.kind === "sequence" && node.parts.every(p => p.kind === "leaf"));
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
        issues.push({ path, message: `At most ${CUSTOM_CARD_LIMITS.effectTreeDepth} levels of nesting.` });
        return;
    }
    const inner = (over: Partial<Context>): Context => ({ ...ctx, depth: ctx.depth + 1, leads: true, followed: null, inComposite: false, line: false, afterVerbWord: false, continues: false, ...over });
    switch (node.kind) {
        case "leaf": {
            const leaf = leafById.get(node.id);
            if (!leaf) { issues.push({ path, message: `Unknown effect "${node.id}".` }); return; }
            checkNumbers(leaf.slots, node.n, path, issues);
            const t = leaf.text;
            if (leaf.kind === "static") issues.push({ path, message: "A lasting ability: only a passive ability on its own." });
            else if (NOT_OFFERED[leaf.id]) issues.push({ path, message: `Not offered: ${NOT_OFFERED[leaf.id]}.` });
            else if (CHOICE_LEAVES.has(leaf.id)) issues.push({ path, message: "Say what happens to the chosen one: use \"choose a player, then …\"." });
            else if (!leafWorks(leaf, ctx)) issues.push({ path, message: ctx.gives === undefined && leaf.needs ? "Needs to know who or what it is about (\"them\", \"it\"): choose a player first, or use a trigger that tells." : "Doesn't work on this kind of card, or here." });
            if (ctx.gives && ctx.gives.split("").some(r => leaf.presetBy?.split(" ").includes(r)))
                issues.push({ path, message: ctx.chosen ? "It would act on the chosen one instead of letting you choose." : "Under this trigger, it would act on what the trigger is about instead of letting you choose." });
            if (ctx.chosen && ctx.gives?.includes("m") && /\bthat player\b(?! or monster)/.test(t)) issues.push({ path, message: "Says \"that player\": the chosen one may be a monster." });
            if (ctx.chosen && ctx.periodBefore && CHOSEN_ONLY_AFTER_THEN.has(leaf.id)) issues.push({ path, message: "Join it to the choice with \", then\"." });
            if (ctx.periodBefore && t.includes(", then")) issues.push({ path, message: "Says \", then\": the text before it can't end with a period. Join with \", then\"." });
            const refersBack = REFERS_BACK[leaf.id];
            if (refersBack === "this" && !(ctx.aboutThis && ctx.family === "m")) issues.push({ path, message: "Says \"it\": only after a trigger about this monster (\"each time this takes damage, \")." });
            if (refersBack === "thisCard" && !ctx.aboutThis) issues.push({ path, message: "Says \"it\": only after a trigger about this card (\"when this enters play, \")." });
            if (refersBack === "them" && ctx.gives === undefined && !ctx.they) issues.push({ path, message: "Says who it is about as if it were known: choose a player first, or use a trigger that tells who." });
            if (/^then\b/.test(t) && !ctx.continues) issues.push({ path, message: "Starts with \"then\": put it after another effect and a period." });
            if (!thisFits(t, ctx.kind)) issues.push({ path, message: "Says what \"this\" does, which doesn't fit this kind of card." });
            if (ctx.inTrigger && /^(when|each time|the first time)\b/.test(t)) issues.push({ path, message: "A trigger inside a trigger: make it an ability of its own." });
            if (ctx.chosen && ctx.gives === "p" && /\bthat player or monster\b/.test(t)) issues.push({ path, message: "Says \"or monster\": choose a player or monster." });
            if (ctx.line && t.includes("\n")) issues.push({ path, message: "Takes several lines: can't be an option or a roll's result." });
            if (ctx.afterVerbWord && !VERB.test(t)) issues.push({ path, message: "Doesn't read after \"you may\" or \"they\"." });
            if (ctx.they && /\byou\b|\byour\b/.test(t)) issues.push({ path, message: "Says \"you\": doesn't read after \"they\"." });
            if (ctx.leads && ctx.followed && LEADS_THE_TEXT.test(t)) issues.push({ path, message: "Can't be followed by another effect: put it last." });
            if (ctx.inComposite && /if you do, |otherwise, /.test(t)) issues.push({ path, message: "Already says \"if you do\" or \"otherwise\": can't be part of a sequence." });
            if (ctx.followed === "then" && t.includes(", then")) issues.push({ path, message: "Already says \", then\": put it last." });
            if (ctx.followed === "period" && (t.includes(".") || t.includes(", then"))) issues.push({ path, message: "Has several sentences: put it last, or join with \", then\"." });
            return;
        }
        case "youMay": {
            if (ctx.family === "m") issues.push({ path, message: MONSTER_DOESNT_DECIDE });
            if (ctx.followed === "then" || ctx.followed === "period") issues.push({ path, message: "\"You may\" would cover what follows: put it last, or use \"otherwise\"." });
            if (ctx.afterVerbWord) issues.push({ path, message: "\"You may\" can't follow \"you may\" or \"they\"." });
            checkEffect(node.effect, inner({ modes: ["r"], afterVerbWord: true }), [...path, "effect"], issues);
            return;
        }
        case "chooseOne": {
            if (ctx.followed) issues.push({ path, message: "\"Choose one\" takes the lines after it: put it last." });
            if (ctx.line) issues.push({ path, message: "Can't be inside an option or a roll's result." });
            if (node.options.length < 2 || node.options.length > 4) issues.push({ path, message: "2 to 4 options." });
            const texts = node.options.map(renderEffect);
            if (new Set(texts).size !== texts.length) issues.push({ path, message: "Two options are the same." });
            if (ctx.family === "m") issues.push({ path, message: MONSTER_DOESNT_DECIDE });
            if (ctx.chosen && ctx.modes.includes("s"))
                issues.push({ path, message: "Here, the options can't be about the chosen one: start with \"choose another player.\", or use a roll." });
            if (ctx.chosen && node.options.some(o => o.kind === "leaf" && CHOSEN_ONLY_AFTER_THEN.has(o.id)))
                issues.push({ path, message: "An option can't be about the chosen one this way: join it to the choice with \", then\"." });
            // Options are parsed with their targets chosen on activation, and chosen on resolve when the choice is.
            const modes: Mode[] = ctx.modes.includes("r") ? ["s", "r"] : ["s"];
            node.options.forEach((o, i) => {
                if (!isLine(o)) issues.push({ path: [...path, "options", i], message: "An option is an effect, or effects one after the other." });
                checkEffect(o, inner({ modes, line: true, inComposite: ctx.inComposite }), [...path, "options", i], issues);
            });
            return;
        }
        case "roll": {
            const byActivePlayer = node.by === "activePlayer";
            if (ctx.family === "m" && !byActivePlayer) issues.push({ path, message: MONSTER_DOESNT_DECIDE });
            // On a monster, a trigger about the active player ("at the start of each turn, ") makes them "you": the card still
            // says "the active player rolls-", as official monsters do (Evis, The Adversary). Elsewhere the roll is "you"'s.
            const theirs = ctx.family !== "m" && ctx.kind !== "monster";
            if (theirs && byActivePlayer) issues.push({ path, message: "On a player's card, the roll is theirs: \"roll-\"." });
            if (ctx.followed) issues.push({ path, message: "A roll takes the lines after it: put it last." });
            if (ctx.line) issues.push({ path, message: "Can't be inside an option or a roll's result." });
            if (node.results.length < 1 || node.results.length > 6) issues.push({ path, message: "1 to 6 results." });
            let next = 1;
            node.results.forEach((r, i) => {
                if (!Number.isInteger(r.from) || !Number.isInteger(r.to) || r.from < next || r.to < r.from || r.to > 6)
                    issues.push({ path: [...path, "results", i], message: "Faces from 1 to 6, in order, each at most once." });
                next = Math.max(next, r.to + 1);
                if (!isLine(r.effect) || (byActivePlayer && r.effect.kind !== "leaf"))
                    issues.push({ path: [...path, "results", i], message: byActivePlayer ? "A result of the active player's roll is a single effect." : "A result is an effect, or effects one after the other." });
                checkEffect(r.effect, inner({ modes: [byActivePlayer && ctx.family === "m" ? "a" : "r"], line: true, inComposite: ctx.inComposite }), [...path, "results", i, "effect"], issues);
            });
            return;
        }
        case "sequence": {
            if (node.parts.length < 2 || node.parts.length > 4) issues.push({ path, message: "2 to 4 effects." });
            if (ctx.followed) issues.push({ path, message: "A sequence can't be followed by another effect in the same text." });
            // "A. roll-\n1: B, then C": the parser splits the whole text at its first ", then", inside the roll.
            if (ctx.line && ctx.periodBefore && node.link === "then") issues.push({ path, message: "After a period, a result or an option can't say \", then\": use a period." });
            node.parts.forEach((part, i) => {
                const last = i === node.parts.length - 1;
                // After "A. ", B's targets are chosen as it happens: B is always parsed as chosen on activation (whatever the
                // mode of A), its targets then chosen as it resolves (parseSequence, selectTargetsOnResolveEffect).
                const modes: Mode[] = node.link === "period" && i > 0 ? ["s"] : ctx.modes;
                if (part.kind === "conditional" || (part.kind === "sequence" && (!last || part.link === node.link || ctx.line)))
                    issues.push({ path: [...path, "parts", i], message: "Effects one after the other go in the last effect only, joined the other way." });
                // The chosen one is given to the first effect only; a trigger's referent stays with every effect.
                const referent = i === 0 || !ctx.chosen ? {} : { gives: undefined, chosen: false };
                // What follows "A, then " or "A. " is read as a text of its own: it leads it ("the active player …").
                // After "A. ", the parser has split at the first ", then" already: B's own ", then" would have been split.
                const periodBefore = i === 0 ? ctx.periodBefore : node.link === "period";
                checkEffect(part, { ...ctx, ...referent, periodBefore, continues: i > 0 && node.link === "period", depth: ctx.depth + 1, modes, leads: i === 0 ? ctx.leads : true, followed: last ? null : node.link, inComposite: true, line: ctx.line, afterVerbWord: i === 0 && ctx.afterVerbWord }, [...path, "parts", i], issues);
            });
            return;
        }
        case "choose": {
            if (ctx.followed) issues.push({ path, message: "What follows the choice is about the chosen one: put it last." });
            if (ctx.line) issues.push({ path, message: "Can't be inside an option or a roll's result." });
            if (ctx.afterVerbWord) issues.push({ path, message: "Doesn't read after \"you may\" or \"they\"." });
            if (ctx.gives !== undefined) issues.push({ path, message: "Already about someone: \"them\" would be unclear." });
            if (node.who === "anotherPlayer" && node.link !== "period") issues.push({ path, message: "\"Choose another player\" is followed by a new sentence." });
            if (node.link === "then" && ctx.periodBefore) issues.push({ path, message: "After a period, join the choice with a period too." });
            // "Choose another player. A": A is read on its own, its targets chosen as it resolves. "Choose a player. A": A's
            // targets are chosen as it resolves. "Choose a player, then A": A's targets are chosen with the player.
            // "They A": A is read on its own for the chosen player, its targets chosen as it resolves; it can't say "you".
            if (node.they) {
                if (node.who === "playerOrMonster") issues.push({ path, message: "\"They\" is a player: choose a player." });
                if (node.effect.kind !== "leaf") issues.push({ path: [...path, "effect"], message: "After \"they\", a single effect." });
                // The parser reads the rest with each "they" as "you": a text that says "they" itself would change.
                else if (/they/.test(leafById.get(node.effect.id)?.text ?? "")) issues.push({ path: [...path, "effect"], message: "Says \"they\" itself: it would be read as \"you\" after \"they\"." });
                checkEffect(node.effect, inner({ family: "p", modes: ["r"], gives: undefined, chosen: false, afterVerbWord: true, they: true, inComposite: true, periodBefore: node.link === "period" && node.who !== "anotherPlayer" }), [...path, "effect"], issues);
                return;
            }
            const modes: Mode[] = node.who === "anotherPlayer" ? ["r"] : node.link === "period" ? ["s"] : ctx.modes;
            const sub = inner({ modes, gives: CHOSEN_GIVES[node.who], chosen: true, inComposite: true, periodBefore: node.link === "period" && node.who !== "anotherPlayer" });
            checkEffect(node.effect, sub, [...path, "effect"], issues);
            if (!startsWithReferent(node.effect, sub))
                issues.push({ path: [...path, "effect"], message: node.who === "playerOrMonster" ? "Say what happens to the chosen player or monster, in words that fit both." : "Say what happens to the chosen player (\"them\", \"that player\")." });
            return;
        }
        case "conditional": {
            if (ctx.followed || ctx.inComposite) issues.push({ path, message: "\"If you do\"/\"otherwise\" must be the whole effect." });
            // What happened is what the effect before says: a sequence always says it did.
            if (node.first.kind !== "leaf" && !(node.first.kind === "youMay" && node.first.effect.kind === "leaf"))
                issues.push({ path: [...path, "first"], message: "A single effect (or \"you may\" and one) before \"if you do\" or \"otherwise\"." });
            if (node.second.kind === "conditional") issues.push({ path, message: "Only one \"if you do\" or \"otherwise\"." });
            if (node.link === "otherwise" && node.first.kind !== "youMay") issues.push({ path: [...path, "first"], message: "\"Otherwise\" follows a \"you may\"." });
            checkEffect(node.first, { ...ctx, depth: ctx.depth + 1, leads: ctx.leads, followed: "conditional", inComposite: true, line: false }, [...path, "first"], issues);
            // "A. If you do, B": a period ends A, so B is read as after a period (see the sequence above).
            checkEffect(node.second, { ...ctx, depth: ctx.depth + 1, modes: ["s"], leads: true, followed: null, inComposite: true, line: false, afterVerbWord: false, periodBefore: false, continues: false }, [...path, "second"], issues);
            return;
        }
    }
}

/** Whether the engine runs this ability correctly on this kind of card. Empty when it does. */
export function validateAbility(node: AbilityNode, kind: CardKind): CatalogueIssue[] {
    const issues: CatalogueIssue[] = [];
    if (!CARD_ABILITIES[kind].includes(node.kind)) issues.push({ path: [], message: `A ${kind} card can't have this kind of ability.` });
    const family: Family = node.kind === "paid" && kind === "loot" ? "l" : CARD_FAMILY[kind];
    const top: Context = { family, modes: ["s"], kind, inTrigger: false, chosen: false, periodBefore: false, continues: false, aboutThis: false, leads: true, followed: null, inComposite: false, line: false, afterVerbWord: false, they: false, depth: 1 };
    switch (node.kind) {
        case "tap":
        case "paid": {
            // "[Tap Effect] A:\nB" is a cost and an effect: an effect whose first line ends with ":" would be read as a cost.
            if (node.kind === "tap" && !node.cost && renderEffect(node.effect).split("\n")[0]!.trim().endsWith(":"))
                issues.push({ path: ["effect"], message: "Its first line would be read as a cost: give the ↷ ability a cost, or another effect first." });
            if (node.cost) {
                const cost = costById.get(node.cost.id);
                if (!cost) issues.push({ path: ["cost"], message: `Unknown cost "${node.cost.id}".` });
                else checkNumbers(cost.slots, node.cost.n, ["cost"], issues);
            } else if (node.kind === "paid") issues.push({ path: ["cost"], message: "A $ ability has a cost." });
            checkEffect(node.effect, top, ["effect"], issues);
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
            if (!leaf) { issues.push({ path: [], message: `Unknown ability "${node.id}".` }); break; }
            checkNumbers(leaf.slots, node.n, [], issues);
            if (NOT_OFFERED[leaf.id]) issues.push({ path: [], message: `Not offered: ${NOT_OFFERED[leaf.id]}.` });
            if (leaf.kind !== "static") issues.push({ path: [], message: "Not a lasting ability: put it under a trigger, or in a ↷ ability." });
            else if (!leaf.works.split(" ").some(w => w[0] === family)) issues.push({ path: [], message: "Doesn't work on this kind of card." });
            else if (!thisFits(leaf.text, kind)) issues.push({ path: [], message: "Says what \"this\" does, which doesn't fit this kind of card." });
            break;
        }
        case "trigger": {
            const trigger = triggerById.get(node.id);
            if (!trigger) { issues.push({ path: [], message: `Unknown trigger "${node.id}".` }); break; }
            checkNumbers(trigger.slots, node.n, [], issues);
            if (!trigger.on.includes(family === "m" ? "m" : "p") || (trigger.cards && !trigger.cards.includes(kind)))
                issues.push({ path: [], message: "This trigger doesn't fit this kind of card." });
            const as = trigger.as && !(trigger.thisStays && /^this\b/.test(renderEffect(node.effect))) ? trigger.as : undefined;
            checkEffect(node.effect, { ...top, family: as ?? family, modes: ["r"], gives: trigger.gives, inTrigger: true, aboutThis: /\bthis\b/.test(trigger.text), afterVerbWord: trigger.they === true, they: trigger.they === true }, ["effect"], issues);
            break;
        }
    }
    const text = renderAbility(node);
    if (text.length > CUSTOM_CARD_LIMITS.charactersPerAbility) issues.push({ path: [], message: `At most ${CUSTOM_CARD_LIMITS.charactersPerAbility} characters.` });
    return issues;
}
