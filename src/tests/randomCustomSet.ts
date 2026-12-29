import { cardTextRegions, textRegionCount } from "@/shared/cardTextRegions";
import { customSetManifestSchema, type CustomSetManifest } from "@/shared/customCards";
import { renderAbility, validateAbility, validateCard, type AbilityNode, type CardKind } from "@/shared/effectCatalogue";
import { withNumberBoxes } from "./customSetFixtures";
import { abilityOf, pick, random } from "./randomAbilities";

/**
 * A custom set built at random from the effect catalogue (randomAbilities.ts), as the card maker could make one: loot
 * cards, a trinket, items, monsters, an event and a curse, each with what its abilities ask for. The same seed gives the
 * same set. Used by the custom set bot games (customSetBotGames.test.ts).
 */

/** An ability box (the same for each). */
export const box = { top: 0.6, bottom: 0.08, left: 0.09, right: 0.08 };

/** What a card is, and how many abilities it gets. */
const CARD_PLAN: readonly { kind: CardKind; copies: number; abilities: [number, number] }[] = [
    ...Array.from({ length: 5 }, () => ({ kind: "loot" as const, copies: 2, abilities: [1, 1] as [number, number] })),
    { kind: "trinket", copies: 1, abilities: [1, 1] },
    ...Array.from({ length: 5 }, () => ({ kind: "item" as const, copies: 1, abilities: [1, 2] as [number, number] })),
    ...Array.from({ length: 3 }, () => ({ kind: "monster" as const, copies: 1, abilities: [0, 2] as [number, number] })),
    { kind: "event", copies: 1, abilities: [1, 1] },
    { kind: "curse", copies: 1, abilities: [1, 1] },
];

/** Abilities the catalogue accepts for that kind of card, alone and together. */
function abilitiesOf(r: () => number, kind: CardKind, count: number): AbilityNode[] {
    for (let tries = 0; tries < 2000; tries++) {
        const abilities: AbilityNode[] = [];
        while (abilities.length < count) {
            const ability = abilityOf(r, kind);
            if (validateAbility(ability, kind).length === 0) abilities.push(ability);
        }
        if (validateCard(abilities, kind).length === 0) return abilities;
    }
    throw new Error(`No valid ${kind} abilities found`);
}

/** A custom card of that kind with those abilities, with what its abilities ask for (stats, a soul, its subtype). */
function customCard(r: () => number, id: string, kind: CardKind, copies: number, abilities: readonly AbilityNode[]): Record<string, unknown> {
    const effectOutcome = abilities.map(renderAbility);
    const regions = cardTextRegions(effectOutcome);
    const boxes = "ranges" in regions ? textRegionCount(regions.ranges) : 0;
    const stats = { healthPoints: 1 + Math.floor(r() * 4), attackPoints: 1 + Math.floor(r() * 2), evasionPoints: 2 + Math.floor(r() * 4) };
    const base = { id, effectOutcome, count: copies, boxes: { en: Array.from({ length: boxes }, () => box) }, i18n: { en: { name: `Fuzz ${id}` } } };
    const has = (kinds: AbilityNode["kind"][]) => abilities.some(a => kinds.includes(a.kind));
    switch (kind) {
        case "loot":
        case "trinket": {
            const ambush = effectOutcome.includes("Ambush");
            return { ...base, type: "loot", ...(kind === "trinket" ? { trinket: true } : {}), ...(ambush ? { stats, rewards: { coin: 2 } } : {}) };
        }
        case "item": {
            const attackable = effectOutcome.some(t => /^this item can be attacked\.$/i.test(t));
            const subtype = has(["paid"]) ? "paidtreasure" : has(["tap"]) ? "atreasure" : "ptreasure";
            return { ...base, type: "treasure", subtype, ...(attackable ? { stats } : {}) };
        }
        case "monster": {
            const soul = has(["soul"]) || r() < 0.3;
            return { ...base, type: "monster", subtype: soul && r() < 0.5 ? "boss" : "bmonster", stats, rewards: soul ? { soul: 1 } : { coin: 1 + Math.floor(r() * 3) } };
        }
        case "event": return { ...base, type: "monster", subtype: pick(r, ["gevent", "bevent"]) };
        case "curse": return { ...base, type: "monster", subtype: "curse" };
        default: throw new Error(`Not in the plan: ${kind}`);
    }
}

/** The set of that seed: id "fuzz" and the seed. */
export function randomCustomSet(seed: number): CustomSetManifest {
    const r = random(seed);
    const id = `fuzz${String(seed).padStart(4, "0")}`;
    const cards = CARD_PLAN.map((plan, i) => {
        const [min, max] = plan.abilities;
        return customCard(r, `c${i}`, plan.kind, plan.copies, abilitiesOf(r, plan.kind, min + Math.floor(r() * (max - min + 1))));
    });
    return customSetManifestSchema.parse({ formatVersion: 1, id, name: `Fuzz ${seed}`, languages: ["en"], cards: withNumberBoxes(cards, ["en"]) });
}
