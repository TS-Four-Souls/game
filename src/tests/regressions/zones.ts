import type { Card } from "@/models/cards";
import type { Game } from "@/models/game";
import { LootCardEffect } from "@/models/stackElement";
import type { Zone } from "@/models/zones";

/** Every place a card object can be: returns a list of [zone, card] pairs. */
export function allZones(game: Game): [string, Card][] {
    const out: [string, Card][] = [];
    const add = (zone: string, cards: readonly Card[]) => { for (const c of cards) out.push([zone, c]); };
    for (const [k, deck] of Object.entries(game.decks)) {
        add(`deck:${k}`, deck.cards);
        add(`discard:${k}`, deck.discard);
    }
    for (const [name, slots] of [["shop", game.shop], ["encounters", game.encounters], ["rooms", game.rooms]] as const) {
        if (!slots) continue;
        slots._slots.forEach((s, i) => add(`${name}[${i}]`, s));
    }
    for (const p of game.players) {
        add(`hand:${p.id}`, p.hand.cards);
        add(`inPlay:${p.id}`, p.inPlay);
        add(`souls:${p.id}`, p.souls);
        add(`curses:${p.id}`, p.curses);
    }
    // A bonus soul in no other zone is outside the game: not gained yet, or gained by a cancelled trigger (it can't be gained any more).
    const bonusSouls = game.cardHandler.bonusSouls;
    if (bonusSouls !== undefined && bonusSouls.length > 0) {
        const souls = new Set<Card>(bonusSouls);
        const held = new Set<Card>();
        for (const [, c] of out) if (souls.has(c)) held.add(c);
        for (const c of bonusSouls) if (!held.has(c)) out.push(["bsoul", c]);
    }
    game.cardHandler.outsideGameCards.forEach(c => out.push(["outside", c]));
    return out;
}

/** Cards found in two places (zones: allZones, when the caller has it already). */
export function duplicates(game: Game, zones: readonly [string, Card][] = allZones(game)): string[] {
    const seen = new Map<Card, string>();
    const dups: string[] = [];
    for (const [zone, c] of zones) {
        if (seen.has(c)) dups.push(`${c.slug}#${c.globalId} in ${seen.get(c)} and ${zone}`);
        else seen.set(c, zone);
    }
    return dups;
}

/**
 * The zone each card knows (Card.zone) is where it is: each card found in allZones (or as a character) says so. A loot
 * card on the stack (being played) is there as its effect is: on the stack, or resolving while something is pending.
 * zones: allZones, when the caller has it already.
 */
export function zoneMarkerProblems(game: Game, zones: readonly [string, Card][] = allZones(game)): string[] {
    // Where each card was found: its first place, and the others of a card found in several (a duplicate: rare).
    const first = new Map<Card, string>();
    const more = new Map<Card, string[]>();
    const add = (zone: string, c: Card) => {
        if (!first.has(c)) first.set(c, zone);
        else { const l = more.get(c); if (l) l.push(zone); else more.set(c, [zone]); }
    };
    for (const [zone, c] of zones) add(zone, c);
    for (const p of game.players) if (p.hasCharacter) add(`character:${p.id}`, p.character);
    const slotNames = new Map<object, string>([[game.shop, "shop"], [game.encounters, "encounters"]]);
    if (game.rooms) slotNames.set(game.rooms, "rooms");
    // The name of a card's zone as allZones writes it: once per zone (the cards of a container share its zone).
    const names = new Map<Zone, string>();
    const name = (c: Card): string => {
        const z = c.zone;
        let known = names.get(z);
        if (known === undefined) names.set(z, known = zoneName(z, slotNames));
        return known;
    };
    // A bonus soul not gained is "bsoul" (or nowhere, gained by a cancelled trigger). A character chosen by its slug is
    // also put under the character deck (getCharactersFromSlugs): replaced, it is nowhere else but still there.
    const outsideAndNowhere = (zone: string, marked: string) => (zone === "bsoul" || zone === "deck:character") && marked === "nowhere";
    const problems: string[] = [];
    for (const [c, zone] of first) {
        const marked = name(c);
        const others = more.get(c);
        if (others === undefined) {
            if (zone !== marked && !outsideAndNowhere(zone, marked))
                problems.push(`ZONE MARKER ${c.slug}#${c.globalId} marked ${marked} but in ${zone}`);
            continue;
        }
        const found = [zone, ...others];
        if (!found.includes(marked) && !found.some(z => outsideAndNowhere(z, marked)))
            problems.push(`ZONE MARKER ${c.slug}#${c.globalId} marked ${marked} but in ${found.join(", ")}`);
    }
    const onStack = new Set(game.stack.elements);
    const resolving = !game.stack.isEmpty() || game.hasPendingSelections || game.hasCallbacks();
    for (const c of game.cardHandler.cardMapping.values()) {
        if (first.has(c) || c.zone.kind === "nowhere") continue;
        if (c.zone.kind !== "stack") problems.push(`ZONE MARKER ${c.slug}#${c.globalId} marked ${name(c)} but in no zone`);
        else if (!onStack.has(c.zone.holder as LootCardEffect) && !resolving)
            problems.push(`ZONE MARKER ${c.slug}#${c.globalId} marked ${name(c)} but its effect is no longer on the stack`);
    }
    return problems;
}

/** The name allZones gives the place a zone is (slotNames: the game's slots by name). */
function zoneName(z: Zone, slotNames: ReadonlyMap<object, string>): string {
    const holder = z.holder as { _type?: string; id?: string } | undefined;
    switch (z.kind) {
        case "deck": return `deck:${holder?._type}`;
        case "discard": return `discard:${holder?._type}`;
        case "hand": return `hand:${holder?.id}`;
        case "inplay": return `inPlay:${holder?.id}`;
        case "soul": return `souls:${holder?.id}`;
        case "curse": return `curses:${holder?.id}`;
        case "character": return `character:${holder?.id}`;
        case "slot": return `${slotNames.get(z.holder!) ?? "slots?"}[${z.index}]`;
        case "stack": return `stack:${(z.holder as LootCardEffect).stackId}`;
        default: return z.kind;
    }
}
