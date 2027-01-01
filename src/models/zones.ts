/**
 * Where a card is. Each card knows its zone (Card.zone), set by the container that holds it as the card enters or
 * leaves it, so finding where a card is (its owner, whether it is in play) needs no search.
 *
 * A card is in one zone only. Its container (an array of cards, a deck) holds the zone (holdZone): a card put into a zone
 * while still in another is taken out of that one first (see ZoneMarker.enter).
 *
 * A card that changes zones is a new object (rules): Card.zoneVersion goes up each time, and an ability compares it
 * with the version it saw as it was activated or triggered (EffectData.itMoved). Passing from a player's play area,
 * souls or curses to another's is a change of control only: the version stays.
 */
export type ZoneKind =
    | "nowhere"   // being moved, a copy, or not in the game
    | "deck"      // holder: the Deck
    | "discard"   // holder: the Deck
    | "hand"      // holder: the Player
    | "inplay"    // holder: the Player (items, not the character)
    | "character" // holder: the Player
    | "soul"      // holder: the Player
    | "curse"     // holder: the Player
    | "slot"      // holder: the Slots (shop, encounters, rooms), index: the slot (only its top card is in play)
    | "outside"   // outside the game (Card.outsideGame cards, set aside)
    | "bsoul"     // a bonus soul not gained yet
    | "stack";    // a loot card being played (a copy too), holder: its LootCardEffect

/** The zones of a player. */
export type PlayerZoneKind = "hand" | "inplay" | "character" | "soul" | "curse";

export interface Zone {
    readonly kind: ZoneKind;
    readonly holder?: object;
    readonly index?: number;
}

export const NOWHERE: Zone = Object.freeze({ kind: "nowhere" });

export function makeZone(kind: ZoneKind, holder?: object, index?: number): Zone {
    return Object.freeze({ kind, holder, index });
}

/** Passing between two zones of these kinds is a change of control: the card is the same object. */
const CONTROL_KINDS: ReadonlySet<ZoneKind> = new Set(["inplay", "soul", "curse"]);

/**
 * Zones a card leaves with no effect of its own (drawn from a deck, taken from a discard or from outside the game, a bonus
 * soul gained, a loot card being played put into the discard, into play or among souls): put elsewhere, it is simply
 * taken out of them. (Its effect stays on the stack, and resolves knowing its card moved: see EffectData.itMoved.)
 */
const PASSIVE_KINDS: ReadonlySet<ZoneKind> = new Set(["deck", "discard", "outside", "bsoul", "stack"]);

/** Takes a card out of the container holding a zone, with no other game effect. */
type Take = (card: Zoned) => void;
const takers = new WeakMap<Zone, Take>();

/** The container holding zone takes a card out of it with take (see ZoneMarker.enter). Its latest container holds it. */
export function holdZone(zone: Zone, take: Take): void {
    takers.set(zone, take);
}

/**
 * A card put into a zone while still in one the game must take it out of (leaving a hand, play, souls, curses, a slot or
 * a character has effects): it is taken out of it all the same, with no effect, which the game didn't mean. Recorded here
 * in tests (the suite and the fuzz fail on it), logged otherwise.
 */
export const zoneConflicts: string[] = [];

/** A zone's kind, with whose it is (a player's id, a deck's type) and its slot. */
function zoneName(zone: Zone): string {
    const holder = zone.holder as { id?: unknown; _type?: unknown } | undefined;
    const whose = holder?.id ?? holder?._type;
    return `${zone.kind}${whose !== undefined ? ` ${String(whose)}` : ""}${zone.index !== undefined ? `[${zone.index}]` : ""}`;
}

function reportConflict(card: Zoned | undefined, from: Zone, to: Zone): void {
    const named = card as { slug?: string; globalId?: number } | undefined;
    const frames = (new Error().stack ?? "").split("\n").slice(1)
        .filter(l => l.includes("/src/") && !l.includes("/models/zones.ts"))
        .slice(0, 6)
        .map(l => l.trim().replace(/^at (async )?/, "").replace(/\(?[^\s(]*\/src\//, "").replace(/\)$/, ""));
    const message = `ZONE CONFLICT ${named?.slug ?? "a card"}#${named?.globalId ?? "?"} put into ${zoneName(to)} while still in ${zoneName(from)}: ${frames.join(" < ")}`;
    if (process.env.NODE_ENV === "test") zoneConflicts.push(message);
    else console.error(message);
}

/** What a card keeps of its zone (see Card). */
export class ZoneMarker {
    zone: Zone = NOWHERE;
    version = 0;
    /** Called as the card enters a zone as a new object (not a change of control), with that zone. */
    onMoved: ((zone: Zone) => void) | undefined;
    private _left: Zone | undefined;
    private _versionBeforeLeaving = 0;

    /** card: the card this marker is of, which its container takes out (see holdZone). */
    constructor(private readonly card?: Zoned) {}

    enter(zone: Zone): void {
        if (this.zone === zone) return;
        if (this.zone !== NOWHERE) this.takeOut(zone);
        const from = this.zone !== NOWHERE ? this.zone : this._left;
        const changeOfControl = from !== undefined && from.kind === zone.kind && CONTROL_KINDS.has(zone.kind);
        if (!changeOfControl) this.version++;
        // Taken from a player's play area, then put into another's: the version it had there.
        else if (this.zone === NOWHERE) this.version = this._versionBeforeLeaving;
        this.zone = zone;
        this._left = undefined;
        if (!changeOfControl) this.onMoved?.(zone);
    }

    /** Leaves zone, if the card is still there (put elsewhere first, it is no longer there: see enter). */
    leave(zone: Zone): void {
        if (this.zone !== zone) return;
        this._left = zone;
        this._versionBeforeLeaving = this.version;
        this.zone = NOWHERE;
        this.version++;
    }

    /** Put into to while still in its zone: it is taken out of that one first (a card is in one zone only). */
    private takeOut(to: Zone): void {
        const from = this.zone;
        if (!PASSIVE_KINDS.has(from.kind)) reportConflict(this.card, from, to);
        if (this.card !== undefined) takers.get(from)?.(this.card);
        // Its container doesn't hold it after all, or takes no card out (a character: a player always has one).
        if (this.zone === from) this.leave(from);
    }
}

export interface Zoned { readonly zoneMarker: ZoneMarker }

/**
 * An array of cards that marks the cards it holds (see Zone): push, unshift, splice, pop and shift. Other methods
 * (filter, slice, map) return plain arrays. Reorder with move, which keeps the cards where they are.
 */
export class ZoneArray<T extends Zoned> extends Array<T> {
    static override get [Symbol.species](): ArrayConstructor { return Array; }

    declare readonly zone: Zone;

    static create<T extends Zoned>(zone: Zone, cards: readonly T[] = []): ZoneArray<T> {
        const array = new ZoneArray<T>();
        Object.defineProperty(array, "zone", { value: zone, enumerable: false });
        holdZone(zone, card => {
            const index = array.indexOf(card as T);
            if (index >= 0) array.splice(index, 1);
        });
        array.push(...cards);
        return array;
    }

    override push(...cards: T[]): number {
        this.dropHeld(cards);
        const length = super.push(...cards);
        for (const c of cards) c.zoneMarker?.enter(this.zone);
        return length;
    }

    override unshift(...cards: T[]): number {
        this.dropHeld(cards);
        const length = super.unshift(...cards);
        for (const c of cards) c.zoneMarker?.enter(this.zone);
        return length;
    }

    override pop(): T | undefined {
        const c = super.pop();
        c?.zoneMarker?.leave(this.zone);
        return c;
    }

    override shift(): T | undefined {
        const c = super.shift();
        c?.zoneMarker?.leave(this.zone);
        return c;
    }

    override splice(start: number, deleteCount?: number, ...cards: T[]): T[] {
        const removed = deleteCount === undefined ? super.splice(start) : super.splice(start, deleteCount, ...cards);
        for (const c of removed) if (!cards.includes(c)) c.zoneMarker?.leave(this.zone);
        for (const c of cards) if (!removed.includes(c)) c.zoneMarker?.enter(this.zone);
        return removed;
    }

    /** Cards put in while already here (a mistake): each is here once, where it is put now. */
    private dropHeld(cards: readonly T[]): void {
        for (const c of cards) {
            const index = c.zoneMarker?.zone === this.zone ? this.indexOf(c) : -1;
            if (index < 0) continue;
            reportConflict(c, this.zone, this.zone);
            super.splice(index, 1);
        }
    }

    /** Moves the card at from to to: it stays in this zone. */
    move(from: number, to: number): void {
        const [card] = super.splice(from, 1);
        if (card !== undefined) super.splice(to, 0, card);
    }
}
