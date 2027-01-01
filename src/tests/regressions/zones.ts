import type { Card } from "@/models/cards";
import type { Game } from "@/models/game";
import { LootCardEffect } from "@/models/stackElement";

/** Every place a card object can be: returns a list of [zone, card] pairs. */
export function allZones(game: Game): [string, Card][] {
    const out: [string, Card][] = [];
    for (const [k, deck] of Object.entries(game.decks)) {
        for (const c of deck.cards) out.push([`deck:${k}`, c]);
        for (const c of deck.discard) out.push([`discard:${k}`, c]);
    }
    for (const [name, slots] of [["shop", game.shop], ["encounters", game.encounters], ["rooms", game.rooms]] as const) {
        if (!slots) continue;
        slots._slots.forEach((s, i) => s.forEach(c => out.push([`${name}[${i}]`, c])));
    }
    for (const p of game.players) {
        p.hand.cards.forEach(c => out.push([`hand:${p.id}`, c]));
        p.inPlay.forEach(c => out.push([`inPlay:${p.id}`, c]));
        p.souls.forEach(c => out.push([`souls:${p.id}`, c]));
        p.curses.forEach(c => out.push([`curses:${p.id}`, c]));
    }
    // A bonus soul in no other zone is outside the game: not gained yet, or gained by a cancelled trigger (it can't be gained any more).
    const held = new Set(out.map(([, c]) => c));
    game.cardHandler.bonusSouls?.forEach(c => { if (!held.has(c)) out.push(["bsoul", c]); });
    game.cardHandler.outsideGameCards.forEach(c => out.push(["outside", c]));
    return out;
}

export function duplicates(game: Game): string[] {
    const seen = new Map<Card, string>();
    const dups: string[] = [];
    for (const [zone, c] of allZones(game)) {
        if (seen.has(c)) dups.push(`${c.slug}#${c.globalId} in ${seen.get(c)} and ${zone}`);
        else seen.set(c, zone);
    }
    return dups;
}

/**
 * The zone each card knows (Card.zone) is where it is: each card found in allZones (or as a character) says so. A loot
 * card on the stack (being played) is there as its effect is: on the stack, or resolving while something is pending.
 */
export function zoneMarkerProblems(game: Game): string[] {
    const where = new Map<Card, string[]>();
    const add = (zone: string, c: Card) => { const l = where.get(c); if (l) l.push(zone); else where.set(c, [zone]); };
    for (const [zone, c] of allZones(game)) add(zone, c);
    for (const p of game.players) if (p.hasCharacter) add(`character:${p.id}`, p.character);
    const slotNames = new Map<object, string>([[game.shop, "shop"], [game.encounters, "encounters"]]);
    if (game.rooms) slotNames.set(game.rooms, "rooms");
    const name = (c: Card): string => {
        const z = c.zone;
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
    };
    const problems: string[] = [];
    for (const [c, zones] of where) {
        const marked = name(c);
        // A bonus soul not gained is "bsoul" (or nowhere, gained by a cancelled trigger). A character chosen by its slug
        // is also put under the character deck (getCharactersFromSlugs): replaced, it is nowhere else but still there.
        const known = (zones.includes("bsoul") || zones.includes("deck:character")) && marked === "nowhere";
        if (!zones.includes(marked) && !known)
            problems.push(`ZONE MARKER ${c.slug}#${c.globalId} marked ${marked} but in ${zones.join(", ")}`);
    }
    const onStack = new Set(game.stack.elements);
    const resolving = !game.stack.isEmpty() || game.hasPendingSelections || game.hasCallbacks();
    for (const c of game.cardHandler.cardMapping.values()) {
        if (where.has(c) || c.zone.kind === "nowhere") continue;
        if (c.zone.kind !== "stack") problems.push(`ZONE MARKER ${c.slug}#${c.globalId} marked ${name(c)} but in no zone`);
        else if (!onStack.has(c.zone.holder as LootCardEffect) && !resolving)
            problems.push(`ZONE MARKER ${c.slug}#${c.globalId} marked ${name(c)} but its effect is no longer on the stack`);
    }
    return problems;
}
