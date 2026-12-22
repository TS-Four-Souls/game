import type { Card } from "@/models/cards";
import type { Game } from "@/models/game";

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
