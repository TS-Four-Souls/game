import { cardTextRegions, textRegionCount } from "@/shared/cardTextRegions";
import { CUSTOM_CARD_LIMITS, customSetManifestSchema, type CustomSetManifest } from "@/shared/customCards";
import { renderAbility, validateAbility, validateCard, type AbilityNode, type CardKind } from "@/shared/effectCatalogue";
import { withNumberBoxes } from "./customSetFixtures";
import { abilityOf, becomesItemOf, random } from "./randomAbilities";

/**
 * A custom set built at random from the effect catalogue (randomAbilities.ts), as the card maker could make one: every
 * kind of custom card (loot cards, an Ambush one sometimes, a trinket, items, monsters of each subtype, events that may
 * become items, a curse, a room, a character and its eternal card), the tags (eternal, guppy, indomitable), each card with
 * what its abilities ask for. The same seed gives the same set. Used by the custom set bot games (customSetBotGames.test.ts).
 */

/** An ability box (the same for each). */
export const box = { top: 0.6, bottom: 0.08, left: 0.09, right: 0.08 };

/** What a card is (a kind of the catalogue, or a character and its eternal card), its copies, how many abilities it gets. */
type Plan = { kind: CardKind | "character" | "eternal"; copies: number; abilities: [number, number] };
const loot = (copies: number): Plan => ({ kind: "loot", copies, abilities: [1, 1] });
const CARD_PLAN: readonly Plan[] = [
    ...Array.from({ length: 5 }, () => loot(2)),
    { kind: "trinket", copies: 1, abilities: [1, 1] },
    ...Array.from({ length: 5 }, (): Plan => ({ kind: "item", copies: 1, abilities: [1, 2] })),
    ...Array.from({ length: 4 }, (): Plan => ({ kind: "monster", copies: 1, abilities: [0, 2] })),
    { kind: "event", copies: 1, abilities: [1, 2] },
    { kind: "event", copies: 1, abilities: [1, 2] },
    { kind: "curse", copies: 1, abilities: [1, 1] },
    { kind: "room", copies: 1, abilities: [1, 2] },
    { kind: "character", copies: 1, abilities: [1, 1] },
    { kind: "eternal", copies: 1, abilities: [1, 2] },
];
/** The card ids of a set: c0, c1… in the plan's order. */
export const CARD_IDS = {
    monsters: CARD_PLAN.flatMap((p, i) => (p.kind === "monster" ? [`c${i}`] : [])),
    character: `c${CARD_PLAN.findIndex(p => p.kind === "character")}`,
    eternal: `c${CARD_PLAN.findIndex(p => p.kind === "eternal")}`,
    room: `c${CARD_PLAN.findIndex(p => p.kind === "room")}`,
};
const ATTACKABLE = ["bmonster", "cmonster", "hmonster", "boss", "epic"] as const;

const textFits = (texts: readonly string[]) =>
    texts.every(t => t.length <= CUSTOM_CARD_LIMITS.charactersPerAbility) && texts.join(" ").length <= CUSTOM_CARD_LIMITS.charactersPerCard;

/** Abilities the catalogue accepts for that kind of card, alone and together, and short enough for an upload. */
function abilitiesOf(r: () => number, kind: CardKind, count: number, first?: () => AbilityNode): AbilityNode[] {
    for (let tries = 0; tries < 2000; tries++) {
        const abilities: AbilityNode[] = [];
        while (abilities.length < count) {
            // An event that becomes an item as it enters play: its other abilities are the item's (as the card maker reads them).
            const as: CardKind = kind === "event" && abilities.some(a => a.kind === "entersAsItem") ? "item" : kind;
            // The first ability asked for, while it can be had (an event that only becomes an item can't be).
            const ability = abilities.length === 0 && first && tries < 1000 ? first() : abilityOf(r, as);
            if (validateAbility(ability, as).length === 0) abilities.push(ability);
        }
        if (validateCard(abilities, kind).length === 0 && textFits(abilities.map(renderAbility))) return abilities;
    }
    throw new Error(`No valid ${kind} abilities found`);
}

/** The ability that makes the first of a kind of card special now and then (it becomes an item, Ambush, a ↷ ability). */
function firstAbility(r: () => number, kind: Plan["kind"], index: number): (() => AbilityNode) | undefined {
    const x = r();
    switch (kind) {
        // Ambush: played, it becomes a monster.
        case "loot": return index === 0 && x < 0.3 ? () => ({ kind: "play", effect: { kind: "leaf", id: "ambush" } }) : x < 0.15 ? () => ({ kind: "play", effect: becomesItemOf(r, "loot") }) : undefined;
        // When it dies, it becomes an item (as Balrog).
        case "monster": return x < 0.3 ? () => ({ kind: "trigger", id: "this-dies", effect: becomesItemOf(r, "monster") }) : undefined;
        // It becomes an item (as Golden Idol), one way or the other.
        case "event": return x < 0.25 ? () => ({ kind: "entersAsItem" }) : x < 0.4 ? () => ({ kind: "event", effect: becomesItemOf(r, "event") }) : undefined;
        // A character has a ↷ ability, mostly.
        case "character": return x < 0.85 ? () => { for (let i = 0; i < 20; i++) { const a = abilityOf(r, "item"); if (a.kind === "tap") return a; } return abilityOf(r, "item"); } : undefined;
        default: return undefined;
    }
}

/** A custom card of that kind with those abilities, with what its abilities ask for (stats, a soul, its subtype, tags). */
function customCard(r: () => number, id: string, plan: Plan, index: number, abilities: readonly AbilityNode[], ids: { eternal: string }, seed: number): Record<string, unknown> {
    const effectOutcome = abilities.map(renderAbility);
    const regions = cardTextRegions(effectOutcome);
    const boxes = "ranges" in regions ? textRegionCount(regions.ranges) : 0;
    const stats = { healthPoints: 1 + Math.floor(r() * 4), attackPoints: 1 + Math.floor(r() * 2), evasionPoints: 2 + Math.floor(r() * 4) };
    const base = { id, effectOutcome, count: plan.copies, boxes: { en: Array.from({ length: boxes }, () => box) }, i18n: { en: { name: `Fuzz ${id}` } } };
    const has = (kinds: AbilityNode["kind"][]) => abilities.some(a => kinds.includes(a.kind));
    const becomesItem = effectOutcome.some(t => /\bbecomes an item\b/.test(t));
    const tag = (name: string, chance: number, allowed = true) => (allowed && r() < chance ? { [name]: true } : {});
    switch (plan.kind) {
        case "loot":
        case "trinket": {
            const ambush = effectOutcome.includes("Ambush");
            const trinket = plan.kind === "trinket";
            const item = trinket || effectOutcome.some(t => /\bbecomes an item with "/.test(t));
            return { ...base, type: "loot", ...(trinket ? { trinket: true } : {}), ...(ambush ? { stats, rewards: { coin: 2 } } : {}), ...tag("eternal", 0.3, item), ...tag("guppy", 0.2, item) };
        }
        case "item": {
            const attackable = effectOutcome.some(t => /^this item can be attacked\.$/i.test(t));
            const subtype = has(["paid"]) ? "paidtreasure" : has(["tap"]) ? "atreasure" : "ptreasure";
            return { ...base, type: "treasure", subtype, ...(attackable ? { stats, rewards: { coin: 1 } } : {}), ...tag("eternal", 0.2), ...tag("guppy", 0.2) };
        }
        case "monster": {
            // Each subtype in turn, from one set to the next.
            const subtype = ATTACKABLE[(seed + index) % ATTACKABLE.length]!;
            const soul = has(["soul"]) || r() < 0.3;
            return { ...base, type: "monster", subtype, stats, rewards: soul ? { soul: 1 } : { coin: 1 + Math.floor(r() * 3) }, ...tag("indomitable", 0.2), ...tag("eternal", 0.6, becomesItem) };
        }
        case "event": return { ...base, type: "monster", subtype: index % 2 === 0 ? "gevent" : "bevent", ...tag("eternal", 0.5, becomesItem) };
        case "curse": return { ...base, type: "monster", subtype: "curse" };
        case "room": {
            const attackable = effectOutcome.some(t => /^this room can be attacked\.$/i.test(t));
            return { ...base, type: "room", ...(attackable ? { stats, rewards: { coin: 1 + Math.floor(r() * 3) } } : {}) };
        }
        case "character": return { ...base, type: "character", stats: { healthPoints: 1 + Math.floor(r() * 3), attackPoints: 1 + Math.floor(r() * 2) }, eternalCard: ids.eternal, ...tag("guppy", 0.2) };
        case "eternal": return { ...base, type: "eternal", ...tag("guppy", 0.2) };
    }
}

/** The set of that seed: id "fuzz" and the seed. */
export function randomCustomSet(seed: number): CustomSetManifest {
    const r = random(seed);
    const id = `fuzz${String(seed).padStart(4, "0")}`;
    const ids = { eternal: `c${CARD_PLAN.findIndex(p => p.kind === "eternal")}` };
    const seen = new Map<Plan["kind"], number>();
    const cards = CARD_PLAN.map((plan, i) => {
        const index = seen.get(plan.kind) ?? 0;
        seen.set(plan.kind, index + 1);
        const [min, max] = plan.abilities;
        const kind: CardKind = plan.kind === "character" || plan.kind === "eternal" ? "item" : plan.kind;
        const count = min + Math.floor(r() * (max - min + 1));
        const first = count > 0 ? firstAbility(r, plan.kind, index) : undefined;
        return customCard(r, `c${i}`, plan, index, abilitiesOf(r, kind, count, first), ids, seed);
    });
    return customSetManifestSchema.parse({ formatVersion: 1, id, name: `Fuzz ${seed}`, languages: ["en"], cards: withNumberBoxes(cards, ["en"]) });
}
