/**
 * Where a card is. Each card knows its zone (Card.zone), set by the container that holds it as the card enters or
 * leaves it, so finding where a card is (its owner, whether it is in play) needs no search.
 *
 * A card that changes zones is a new object (rules): Card.zoneVersion goes up each time, and an ability compares it
 * with the version it saw as it was activated or triggered (EffectData.itMoved). Passing from a player's play area,
 * souls or curses to another's is a change of control only: the version stays.
 */
export type ZoneKind =
    | "nowhere"   // on the stack, being moved, a copy, or not in the game
    | "deck"      // holder: the Deck
    | "discard"   // holder: the Deck
    | "hand"      // holder: the Player
    | "inplay"    // holder: the Player (items, not the character)
    | "character" // holder: the Player
    | "soul"      // holder: the Player
    | "curse"     // holder: the Player
    | "slot"      // holder: the Slots (shop, encounters, rooms), index: the slot (only its top card is in play)
    | "outside"   // outside the game (Card.outsideGame cards, set aside)
    | "bsoul";    // a bonus soul not gained yet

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

/** What a card keeps of its zone (see Card). */
export class ZoneMarker {
    zone: Zone = NOWHERE;
    version = 0;
    /** Called as the card enters a zone as a new object (not a change of control), with that zone. */
    onMoved: ((zone: Zone) => void) | undefined;
    private _left: Zone | undefined;
    private _versionBeforeLeaving = 0;

    enter(zone: Zone): void {
        if (this.zone === zone) return;
        const from = this.zone !== NOWHERE ? this.zone : this._left;
        const changeOfControl = from !== undefined && from.kind === zone.kind && CONTROL_KINDS.has(zone.kind);
        if (!changeOfControl) this.version++;
        // Taken from a player's play area, then put into another's: the version it had there.
        else if (this.zone === NOWHERE) this.version = this._versionBeforeLeaving;
        this.zone = zone;
        this._left = undefined;
        if (!changeOfControl) this.onMoved?.(zone);
    }

    /** Leaves zone, if the card is still there (put elsewhere first, it stays where it was put). */
    leave(zone: Zone): void {
        if (this.zone !== zone) return;
        this._left = zone;
        this._versionBeforeLeaving = this.version;
        this.zone = NOWHERE;
        this.version++;
    }
}

interface Zoned { readonly zoneMarker: ZoneMarker }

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
        array.push(...cards);
        return array;
    }

    override push(...cards: T[]): number {
        const length = super.push(...cards);
        for (const c of cards) c.zoneMarker?.enter(this.zone);
        return length;
    }

    override unshift(...cards: T[]): number {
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

    /** Moves the card at from to to: it stays in this zone. */
    move(from: number, to: number): void {
        const [card] = super.splice(from, 1);
        if (card !== undefined) super.splice(to, 0, card);
    }
}
