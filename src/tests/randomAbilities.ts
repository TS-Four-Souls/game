import {
    ALL_LEAVES, CARD_ABILITIES, CHOICE_LEAVES, CONDITIONS, COSTS, eachText, getTrigger, LEAVES, REFERS_BACK, SUBJECTS, TRIGGERS,
    type AbilityNode, type CardKind, type EffectNode,
} from "@/shared/effectCatalogue";

/**
 * Abilities built at random from the effect catalogue, as the card maker could build them: logic (sequences, "if you do",
 * "choose one", rolls, "at the end of the turn"…), costs, triggers and lasting abilities. Not all are valid: keep those
 * `validateAbility` accepts. Used by the catalogue test (each ability parses and runs) and the custom set bot games.
 */

/** A seeded random number generator: the same seed gives the same abilities. */
export function random(seed: number): () => number {
    let s = seed >>> 0;
    return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}
export const pick = <T,>(r: () => number, a: readonly T[]): T => a[Math.floor(r() * a.length)]!;
export const numbers = (r: () => number, slots?: readonly (readonly [number, number, string])[]) =>
    slots?.map(([min, max]) => min + Math.floor(r() * (Math.min(max, min + 3) - min + 1)));
const actions = LEAVES.filter(l => l.kind !== "static" && !CHOICE_LEAVES.has(l.id));
const aboutThem = actions.filter(l => /\b[pm]p\b/.test(l.needs ?? "") || REFERS_BACK[l.id] === "them");
const statics = ALL_LEAVES.filter(l => l.kind === "static");
const rolledByActivePlayer = actions.filter(l => l.works.split(" ").includes("ma"));
/** What each of them can do ("each other player loses 1¢"): a leaf written for "you". */
const doneByEach = actions.filter(l => eachText(l.text) !== undefined);
const conditionOf = (r: () => number) => { const c = pick(r, CONDITIONS); return { id: c.id, ...(c.slots ? { n: numbers(r, c.slots) } : {}) }; };
const whileOf = (r: () => number) => { const c = pick(r, CONDITIONS.filter(c => c.while)); return { id: c.id, ...(c.slots ? { n: numbers(r, c.slots) } : {}) }; };
const leafOf = (r: () => number, pool = actions): EffectNode => { const l = pick(r, pool); return { kind: "leaf", id: l.id, n: numbers(r, l.slots) }; };
const linkOf = (r: () => number) => r() < 0.5 ? "then" as const : "period" as const;
/** A line of "choose one-" or a roll: an effect, sometimes two or three one after the other, or this card becoming an item. */
const lineOf = (r: () => number): EffectNode => { const x = r(); return x < 0.66 ? leafOf(r) : x < 0.72 ? eachOf(r) : x < 0.97 ? sequenceOf(r) : becomesItemOf(r); };
/** "At the end of the turn, A", "till end of turn, each time …, A", "if a non-active player died, A": all that follows. */
function heldOf(r: () => number): EffectNode {
    const effect = r() < 0.7 ? leafOf(r) : sequenceOf(r);
    const x = r();
    if (x < 0.4) return { kind: "atEndOfTurn", ...(r() < 0.3 ? { played: true } : {}), effect };
    if (x < 0.7) { const a = 1 + Math.floor(r() * 5); return { kind: "tillEndOfTurn", n: [a, a + 1 + Math.floor(r() * (6 - a))], effect }; }
    if (x < 0.9) return { kind: "condition", ...conditionOf(r), effect, ...(r() < 0.3 ? { otherwise: leafOf(r) } : {}) };
    return { kind: "repeat", times: 2 + Math.floor(r() * 2), effect };
}
/** "Each other player loses 1¢". */
const eachOf = (r: () => number): EffectNode => ({ kind: "each", who: pick(r, SUBJECTS), effect: leafOf(r, doneByEach) });
/** "This becomes an item with "…"", with a lasting ability, a trigger, a ↷ or a $ ability: said by that kind of card, or any. */
export function becomesItemOf(r: () => number, said?: "loot" | "event" | "monster"): EffectNode {
    const s = pick(r, statics);
    const ability: AbilityNode = pick(r, [
        { kind: "static", id: s.id, n: numbers(r, s.slots) },
        { kind: "trigger", id: pick(r, TRIGGERS).id, effect: leafOf(r) },
        { kind: "tap", effect: leafOf(r) },
        { kind: "paid", cost: { id: "pay-coins", n: [1] }, effect: leafOf(r) },
    ] as AbilityNode[]);
    if (ability.kind === "trigger") ability.n = getTrigger(ability.id)!.slots?.map(([min]) => min);
    const card = said ?? pick(r, ["loot", "event", "monster"] as const);
    return { kind: "becomesItem", card, ability, ...(card === "monster" && r() < 0.3 ? { it: true } : {}) };
}
/** Effects one after the other: "A, then B", "A. B", "A and B"; the last sometimes two joined another way ("A. B, then C"). */
function sequenceOf(r: () => number): EffectNode {
    const outer = r() < 0.2 ? "and" as const : linkOf(r);
    if (outer === "and") return { kind: "sequence", link: "and", parts: [leafOf(r), leafOf(r)] };
    const inner = r() < 0.3 ? "and" as const : outer === "then" ? "period" as const : "then" as const;
    const last: EffectNode = r() < 0.3 ? { kind: "sequence", link: inner, parts: [leafOf(r), leafOf(r)] } : r() < 0.15 ? heldOf(r) : leafOf(r);
    return { kind: "sequence", link: outer, parts: [leafOf(r), last] };
}
function effectOf(r: () => number): EffectNode {
    const x = r();
    if (x < 0.24) return leafOf(r);
    if (x < 0.3) return r() < 0.5 ? eachOf(r) : { kind: "sequence", link: linkOf(r), parts: [leafOf(r), eachOf(r)] };
    if (x < 0.4) return { kind: "youMay", effect: leafOf(r) };
    if (x < 0.5) return { kind: "chooseOne", options: [lineOf(r), lineOf(r)] };
    if (x < 0.6) {
        const cut = 1 + Math.floor(r() * 5);
        // Sometimes made by the active player, as a monster has it ("the active player rolls-"): single effects.
        if (r() < 0.3) return { kind: "roll", by: "activePlayer", results: [{ from: 1, to: cut, effect: leafOf(r, rolledByActivePlayer) }, { from: cut + 1, to: 6, effect: leafOf(r, rolledByActivePlayer) }] };
        // Sometimes rolled 2 or 3 times ("roll 3 times-").
        const times = r() < 0.2 ? 2 + Math.floor(r() * 2) : undefined;
        return { kind: "roll", ...(times ? { times } : {}), results: [{ from: 1, to: cut, effect: lineOf(r) }, { from: cut + 1, to: 6, effect: lineOf(r) }] };
    }
    if (x < 0.72) return sequenceOf(r);
    if (x < 0.84) {
        const second = r() < 0.7 ? leafOf(r) : sequenceOf(r);
        return r() < 0.5
            ? { kind: "conditional", link: "ifYouDo", first: leafOf(r), second }
            : { kind: "conditional", link: "otherwise", first: { kind: "youMay", effect: leafOf(r) }, second };
    }
    if (x < 0.9) return heldOf(r);
    if (x < 0.93) return becomesItemOf(r);
    const who = pick(r, ["player", "anotherPlayer", "playerOrMonster"] as const);
    const link = who === "anotherPlayer" ? "period" : pick(r, ["then", "period"] as const);
    // Sometimes done by the chosen player: "Choose another player. They gain 5¢."
    if (who !== "playerOrMonster" && r() < 0.3) return { kind: "choose", who, link, effect: leafOf(r), they: true };
    const effect: EffectNode = r() < 0.7 ? leafOf(r, aboutThem)
        : { kind: "roll", results: [{ from: 1, to: 3, effect: leafOf(r, aboutThem) }, { from: 4, to: 6, effect: leafOf(r) }] };
    return { kind: "choose", who, link, effect };
}
export function abilityOf(r: () => number, kind: CardKind): AbilityNode {
    const cost = () => { const c = pick(r, COSTS); return { id: c.id, n: c.slots?.map(([min]) => min) }; };
    switch (pick(r, CARD_ABILITIES[kind])) {
        case "tap": return r() < 0.3 ? { kind: "tap", cost: cost(), effect: effectOf(r) } : { kind: "tap", effect: effectOf(r) };
        case "paid": return { kind: "paid", cost: cost(), effect: effectOf(r) };
        case "play": return { kind: "play", effect: effectOf(r) };
        case "event": return { kind: "event", effect: effectOf(r) };
        case "static": { const l = pick(r, statics); return { kind: "static", id: l.id, n: numbers(r, l.slots), ...(r() < 0.2 ? { while: whileOf(r) } : {}) }; }
        case "trigger": {
            const t = pick(r, TRIGGERS);
            return { kind: "trigger", id: t.id, n: t.slots?.map(([min, max]) => min + Math.floor(r() * (max - min + 1))), effect: effectOf(r) };
        }
        case "level": {
            // A lasting ability or a trigger from that level on.
            const ability = abilityOf(r, kind);
            return ability.kind === "static" || ability.kind === "trigger" ? { kind: "level", level: 1 + Math.floor(r() * 10), ability } : ability;
        }
        case "entersAsItem": return { kind: "entersAsItem" };
        case "soul": {
            // What the soul's controller has: a lasting ability or a trigger, as on an item.
            const ability = abilityOf(r, "item");
            return ability.kind === "static" || ability.kind === "trigger" ? { kind: "soul", ability } : ability;
        }
    }
}
