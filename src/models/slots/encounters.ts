import { Game } from "@/models/game";
import { GameError } from "@/models/GameError";
import { toSerializedTranslation } from "@/utils/translation";
import { type Deck, EffectData, MonsterCard, MonsterType } from "../cards";
import { Monster } from "../entities/monster";
import { Player } from "../entities/player";
import { EffectOnStack } from '../stackElement';
import { Slots } from "./slots";
/**
 * Manages the monster encounter slots in the Four Souls game.
 *
 * The Encounters class maintains multiple slots where monster cards can be placed.
 * Each slot can contain a stack of monster cards, with only the top card being active
 * as a Monster entity. Empty slots are automatically filled from the monster deck.
 *
 * Key features:
 * - Automatically creates Monster entities from MonsterCards
 * - Handles event-type encounters by putting them on the stack
 * - Filters out events during initial setup
 * - Manages a DC (difficulty class) modifier that affects all monsters' evasion
 *
 * @example
 * ```typescript
 * const encounters = new Encounters(2, monsterDeck, game);
 * encounters.addDcModifier(1); // All monsters become harder to hit
 * const monster = encounters.monsterIn(0); // Get monster in first slot
 * ```
 */


export class Encounters extends Slots<MonsterCard> {
    /** @private Array of active Monster entities (one per slot, undefined if event or empty) */
    _monstersInPlay: (Monster | undefined)[];
    /**
     * Slots whose card left as its monster died, to be a new monster in another slot (Ballos): left empty, not refilled
     * till that death finishes (takeKilled).
     */
    private readonly _leftByDying = new Set<number>();

    /** @private Reference to the game instance */
    _game: Game; // Game type


    /** Global modifier to all monster evasion values */
    dcModifier: number = 0;

    /** Global modifier to all monster attack values */
    attackModifier: number = 0;

    /** Health modifier for all monsters */
    healthModifier: number = 0;

    /**
     * Creates a new Encounters manager.
     * Initializes all slots and fills them with monsters (filtering out events during setup).
     *
     * @param nbEncounterSlots - Number of monster slots to create
     * @param deck - The monster deck to draw from
     * @param game - The game instance
     */
    constructor(nbEncounterSlots: number, deck: Deck<MonsterCard>, game: Game) {
        super(nbEncounterSlots, deck);
        this._monstersInPlay = new Array(nbEncounterSlots);
        this._game = game;
    }

    /**
     * Fills all empty encounter slots by drawing from the monster deck.
     * Creates Monster entities for each drawn card.
     *
     * @param eventsBottom - If true, filters out EVENT type encounters during filling.
     *                       This is used during setup to ensure only monsters appear (rulebook: events put in
     *                       monster slots during setup go to the bottom of the deck), also when the starting room
     *                       refills the slots (e.g. Dice Room 5). If false, events are added to the stack and resolved.
     */
    override fillEmptySpots(eventsBottom = false): void {
        eventsBottom ||= this._game.isSettingUp;
        for (let i = 0; i < this._slots.length; i++) {
            // An indomitable card goes to a new slot instead, so keep drawing until this slot is filled.
            while (this._slots[i]!.length == 0 && !this._leftByDying.has(i)) {
                let card = this._deck.draw();
                if (eventsBottom) {
                    for (let i = 0; i < this._deck.length; i++) {
                        if (card!.encounterType === MonsterType.EVENT) {
                            this._deck.addBottomPosition(card!);
                            card = this._deck.draw();
                        }
                        else
                            break;
                        if (i === this._deck.length - 1) {
                            throw new GameError(`No valid monster card found in deck. The deck has ${this._deck.length} cards left.`,
                                toSerializedTranslation("error.behaviorError", { error: `No valid monster card found in deck. The deck has ${this._deck.length} cards left.` })
                            );
                        }
                    }
                    if (!(card instanceof MonsterCard)) {
                        throw new GameError("Non monster card in encounters deck",
                            toSerializedTranslation("error.behaviorError", { error: "Non monster card in encounters deck" })
                        );
                    }
                }
                this.placeInSlot(i, card!);
            }
        }
    }

    /**
     * Places a card on top of a slot and creates its monster.
     * An indomitable card is placed in a new slot instead.
     *
     * @returns Whether the card was placed in the given slot.
     */
    private placeInSlot(index: number, card: MonsterCard): boolean {
        if (card.indomitable) {
            this._slots.push(this.newSlot(this._slots.length, [card]));
            this.createMonsterAtSlot(this._slots.length - 1);
            return false;
        }
        this._slots[index]!.push(card);
        this.createMonsterAtSlot(index);
        return true;
    }


    /**
     * Obtains a specific card from the encounter area by its slug.
     * Searches all slots, then the discard pile, then the deck.
     * The card is removed from wherever it's found.
     *
     * @param slug - The unique identifier of the card to obtain
     * @returns The card if found, undefined otherwise
     */
    override obtainCard(slug: string, globalId?: number): MonsterCard | undefined {
        for (let i = 0; i < this._slots.length; i++) {
            const indexInSlot = this._slots[i]!.findIndex(card => card.slug === slug && (globalId === undefined || card.globalId === globalId)
            );
            if (indexInSlot >= 0) {
                return this.removeAtIndices(i, indexInSlot);
            }
        }
        const card = globalId === undefined
            ? this._deck.discard.find(card => card.slug === slug)
            : this._deck.discard.find(card => card.slug === slug && card.globalId === globalId);
        if (card) {
            this._deck.remove(card);
            return card;
        }
        return this._deck.getCardFromSlug(slug, globalId);
    }

    /**
     * Draws a card from the monster deck and places it on top of a specific slot.
     * Creates a new Monster entity for the drawn card.
     * An indomitable card is placed in a new slot instead, leaving the given slot unchanged.
     *
     * @param position - The slot index to draw to
     * @returns Whether the drawn card was placed in the given slot.
     */
    override draw(position: number): boolean {
        if (position < 0 || position >= this._slots.length)
            throw new GameError("Invalid slot position to draw to. Position: " + position + ", Slots length: " + this._slots.length,
                toSerializedTranslation("error.behaviorError", { error: "Invalid slot position to draw to. Position: " + position + ", Slots length: " + this._slots.length }));
        const card = this._deck.draw();
        if (card === undefined)
            throw new GameError(`Cannot draw card from deck for slot ${position}. The deck has ${this._deck.cards.length} cards left.`,
                toSerializedTranslation("error.behaviorError", { error: `Cannot draw card from deck for slot ${position}. The deck has ${this._deck.cards.length} cards left.` }));
        return this.placeInSlot(position, card);
    }

    /**
     * Draws a card from the monster deck onto a specific slot (see draw).
     *
     * @param position - The slot index to draw to
     * @returns The index of the slot the drawn card was placed in (a new slot for an indomitable card).
     */
    drawAndGetSlot(position: number): number {
        return this.draw(position) ? position : this._slots.length - 1;
    }

    protected override afterTopRemoved(index: number, _card: MonsterCard | undefined): void {
        this.revealOrRefill(index);
    }

    /**
     * Takes a card off the top of its slot without revealing the covered card nor refilling the slot yet: see
     * revealOrRefillTaken. undefined if the card isn't on top of a slot.
     */
    private takeTopUntilResolved(card: MonsterCard): TakenTop | undefined {
        const index = this._slots.findIndex(slot => slot[slot.length - 1] === card);
        if (index < 0) return undefined;
        this.takeTop(index);
        const slot = this._slots[index]!;
        return { index, slot, top: slot[slot.length - 1] };
    }

    /** The slot a card was taken off (takeTopUntilResolved) is revealed or refilled, unless that happened meanwhile. */
    private revealOrRefillTaken(taken: TakenTop): void {
        const slot = this._slots[taken.index];
        if (slot === taken.slot && slot[slot.length - 1] === taken.top) this.revealOrRefill(taken.index);
    }

    /**
     * Updates a slot whose top card just left: reveals the covered card, or refills the slot if it is empty.
     */
    private revealOrRefill(index: number): void {
        if (this._slots[index]!.length === 0) {
            this.fillEmptySpots(false);
        } else {
            this.createMonsterAtSlot(index);
        }
    }

    /**
     * Discards all top cards from all slots and refills.
     * Used for effects that clear the encounter area.
     * EXCEPT IF THE MONSTER IS ENGAGED IN COMBAT, IN WHICH CASE IT IS LEFT IN PLACE AND NOT DISCARDED.
     */
    override flush(): void {
        this.flushWithException([]);
    }
    flushWithException(exceptions: MonsterCard[]): void {
        // Refills can add slots (an indomitable monster revealed): only the slots there before are flushed.
        const nbSlots = this._slots.length;
        for (let i = 0; i < nbSlots; i++) {
            if (this.canFlushIndex(i) && !exceptions.includes(this._slots[i]![this._slots[i]!.length - 1]!))
                this.discardTop(i);
        }
        this.fillEmptySpots(false);
    }

    /**
     * Moves all top cards from all slots to the bottom of the deck.
     * Different from flush as cards go to bottom instead of discard.
     * EXCEPT IF THE MONSTER IS ENGAGED IN COMBAT, IN WHICH CASE IT IS LEFT IN PLACE AND NOT DISCARDED.
     */
    override flushToBottom(): void {
        this.flushToBottomWithException([]);
    }
    flushToBottomWithException(exeptions: MonsterCard[]): void {
        // Only the slots there before: refills can add one for an indomitable monster.
        const nbSlots = this._slots.length;
        for (let i = 0; i < nbSlots; i++) {
            if (this.canFlushIndex(i) && !exeptions.includes(this._slots[i]![this._slots[i]!.length - 1]!)) {
                this.moveToBottom(i);
            }
        }
        this.fillEmptySpots();
    }

    /**
     * Puts each monster not being attacked into discard and replaces each with the top card of the monster deck.
     * The replacement is drawn directly on the slot, so a covered card under the discarded one stays covered.
     */
    override flushAndDraw(): void {
        // Slots can be added while drawing (indomitable monsters), only the existing ones are flushed.
        const nbSlots = this._slots.length;
        for (let i = 0; i < nbSlots; i++) {
            if (!this.canFlushIndex(i))
                continue;
            const card = this._slots[i]!.pop();
            if (card !== undefined)
                this._deck.addDiscardTop(card);
            // draw() cleans up the discarded monster before creating the new one.
            // An indomitable replacement goes to its own slot: this slot then reveals its covered card or is refilled.
            if (!this.draw(i))
                this.revealOrRefill(i);
        }
    }

    createEventEffect(event: MonsterCard): EffectOnStack {
        // This encounter of the event: the card may come back and be revealed again (The Curse put it back on top of
        // the deck) before the end of this encounter's resolution is applied; that end must not act on the new one.
        const encounter = {};
        event.tags.eventEncounter = encounter;
        // Where it goes is decided again ("put this into discard" chosen last time set "nothing", which the end of that
        // encounter resets only if it ran before this reveal).
        event.resetAfterEffect();
        return new EffectOnStack(
            async (data: EffectData) => {
                const stackIds = this._game.stack.currentStackIds;
                // An event that left play (discarded, or revealed again since: a new object) has its abilities removed
                // from the stack (rules, Events): a curse isn't given from the discard.
                if (event.tags.eventEncounter !== encounter || !this._slots.some(slot => slot[slot.length - 1] === event))
                    return false;
                if (!(data.issuer instanceof Player))
                    throw new GameError("Event encounter effect issuer is not a player",
                        toSerializedTranslation("error.eventEncounterIssuerNotPlayer"));
                // The slot a curse left as it was given (see below).
                let taken: TakenTop | undefined;
                if (event.isCurse) {
                    const selection = await data.selectAndRecord(this._game, this._game.currentPlayer, 1, 1, this._game.players, toSerializedTranslation("pending.playerToReceiveEvent", { card: event.nameKey }), data.serializedCardAndBox, true, true);
                    const owner = selection.selected[0];
                    if (!owner) return false;
                    // It leaves its slot as it becomes the player's curse (a card is in one place only); the slot is
                    // revealed or refilled once the event resolved, as for any event.
                    taken = this.takeTopUntilResolved(event);
                    await this._game.cardHandler.addCurse(owner, event);
                } else {
                    await event.onPlay(data.issuer, data.targets);
                }
                await this._game.executeWhenStackSubset(stackIds, () => {
                    if (taken !== undefined) this.revealOrRefillTaken(taken);
                    if (event.tags.eventEncounter !== encounter) return; // revealed again meanwhile: a new encounter
                    // Still in its slot: not already moved (e.g. cancelled meanwhile by Dead Weight, which discards it).
                    if (event.afterEffect !== "handled" && this.removeFromSlot(event) && event.afterEffect === "discard")
                        this._deck.addDiscardTop(event); // remove the card once the effect is resolved.
                    event.resetAfterEffect(); // "handled"/"nothing" only applied to this encounter.
                }, false); // the event resolved: cancelling the stack (e.g. Broken Ankh, Pitfall!) must not leave it in its slot.
                return true;
            },
            new EffectData(event, () => this._game.currentPlayer, []),
            event.effectOutcomes.join('\n'), "event"
        );
    }

    /**
     * Creates a Monster entity from the top card of an encounter slot.
     * If the card is an EVENT, it's added to the stack instead and the slot is cleared.
     * Cleans up the previous monster in the slot if one exists.
     *
     * @param index - The slot index to create a monster at
     */
    createMonsterAtSlot(index: number): void {
        const card = this._slots[index]![this._slots[index]!.length - 1]!;
        const toClean = this._monstersInPlay[index];
        if (toClean !== undefined) {
            toClean.card.cleanup();
            // this._game.stack.clearEffectsFromEntity(toClean);
        }
        // The card enters play as a new object: counters it had when it left play (e.g. covered, flushed) are gone.
        card.counters.clear();
        if (card.encounterType !== MonsterType.EVENT) {
            card.resetAfterEffect(); // where it goes when it dies is decided again (e.g. Lil Hunter put back in the deck)
            const monster = new Monster(card, this);
            this._monstersInPlay[index] = monster;
            monster.addHealthPoints(this.healthModifier);
            card.onAddInPlay(() => monster);
        } else {
            this._monstersInPlay[index] = undefined!;
            const effect: EffectOnStack = this.createEventEffect(card);
            this._game.addToStack(effect);
        }
    }

    /**
     * Gets indices of all slots that are either empty or contain monsters not engaged in combat.
     * Used to determine valid attack targets or where new monsters can appear.
     *
     * @returns Array of slot indices that are not currently being attacked
     */
    get nonAttackedSlots(): MonsterCard[] {
        return this._slots.filter((slot, index) => slot.length === 0 || (!(this.monsterIn(index)?.isEngagedInCombat || this.visible[index]?.encounterType === MonsterType.EVENT))).map(slot => slot[slot.length - 1]!).filter(card => card !== undefined);
    }

    canFlushIndex(index: number): boolean {
        return this.monsterIn(index) !== undefined && this.monsterIn(index)!.isEngagedInCombat !== true && this.monsterIn(index)!.isDead !== true;
    }

    /** The slot showing this card that canFlushIndex allows; a card can show in two (Ballos back in play while its dead copy's death finishes). */
    flushableIndexOf(card: MonsterCard): number {
        return this.visible.findIndex((c, i) => c === card && this.canFlushIndex(i));
    }

    /**
     * Adds to the global DC (dice) modifier.
     * This modifier affects the evasion value of all monsters.
     * Positive values make monsters harder to hit, negative values make them easier.
     *
     * @param value - Amount to add to the DC modifier
     */
    addDCModifier(value: number): void {
        this.dcModifier += value;
    }

    addHealthModifier(value: number): void {
        this.healthModifier += value;
        for (let i = 0; i < this._monstersInPlay.length; i++) {
            const monster = this._monstersInPlay[i];
            if (monster) {
                monster.addHealthPoints(value);
            }
        }
    }
    /**
     * Adds to the global attack modifier.
     * This modifier affects the attack value of all monsters.
     *
     * @param value - Amount to add to the attack modifier
     */
    addAttackModifier(value: number): void {
        this.attackModifier += value;
    }

    /**
     * Puts every card of a slot into discard, covered cards included, then refills the slot.
     *
     * @param index - The slot index to discard
     */
    discardSlot(index: number): void {
        if (!this.canFlushIndex(index))
            return;
        const slot = this._slots[index]!;
        while (slot.length > 0)
            this._deck.addDiscardTop(slot.pop()!);
        this.fillEmptySpots(false);
    }

    get coverableSlots(): MonsterCard[] {
        return this.nonEngagedInCombat.filter(card => !card.indomitable);
    }

    /**
     * player selects a valid slot index to draw a card from the monster deck into.
     * Valid slots must not be: an event, a monster engaged in combat, a monster dead, or an indomitable monster.
     * @param game 
     * @param player 
     * @param data - EffectData containing the selection context
     * @returns The index of the slot the card was drawn into 
     */
    async selectValidIndexAndDraw(game: Game, player: Player, data: EffectData, youMay: boolean = false, forbiden: MonsterCard[] = [], card?: MonsterCard): Promise<number>
    {
        const selected = (await data.selectAndRecord(game, player, youMay ? 0 : 1, 1, this.coverableSlots.filter(c => !forbiden.includes(c)), toSerializedTranslation("pending.slot"), data.serializedCardAndBox, true, true)).selected;

        if(selected.length === 0)
            return -1;
        const selection = selected[0];
        if(selection === undefined)
            throw new GameError("No selection made for searchForBloatEffect.",
                toSerializedTranslation("error.behaviorError", { error: "No selection made for searchForBloatEffect." }));
        const index = this.flushableIndexOf(selection as MonsterCard);
        if (card) {
            // Only now: it stays where it is while the slot is chosen. Its old slot (its dead copy's, Ballos) is revealed
            // or refilled as its death finishes (takeKilled).
            const oldIndex = this._slots.findIndex(slot => slot.includes(card));
            if (oldIndex >= 0) {
                const old = this._slots[oldIndex]!;
                old.splice(old.indexOf(card), 1);
                const dying = this._monstersInPlay[oldIndex];
                if (dying?.card === card && dying.isDead) this._leftByDying.add(oldIndex);
            }
            this._deck.addTopPosition(card);
        }
        return this.drawAndGetSlot(index);
    }

    /**
     * Forces a specific monster card into a slot, replacing the current top card.
     * The replaced card is moved back into the deck at the bottom position.
     * Used for debugging and testing.
     *
     * @param index - The slot index to set
     * @param monsterCard - The monster card to place in the slot
     */
    forceSetMonsterAtSlot(index: number, monsterCard: MonsterCard): void {
        // An indomitable card gets its own slot and does not replace anything.
        if (monsterCard.indomitable) {
            this.placeInSlot(index, monsterCard);
            return;
        }
        // The slot's cards leave it first (a card is in one place only): they go under the deck.
        const previous = this._slots[index]!.splice(0);
        this._slots[index] = this.newSlot(index, [monsterCard]);
        this.createMonsterAtSlot(index);
        for (const card of previous) if (card !== monsterCard) this._deck.addBottomPosition(card);
    }

    /**
     * Removes a specific monster from play by discarding its card.
     * Finds the slot containing the monster and discards it.
     *
     * @param monster - The Monster entity to flush
     */
    flushMonster(monster: Monster, place: "discard" | "bottom"): boolean {
        const idx = this._monstersInPlay.indexOf(monster); // its own slot: its card may be in another one too (Ballos back in play while its dead copy's death finishes)
        if (idx >= 0) {
            if (place === "discard") {
                this.discardTop(idx);
            } else {
                this.moveToBottom(idx);
            }
            this.fillEmptySpots(false);
            return true;
        }
        return false
    }

    /**
     * Monster death step 5 then 6 (rules, Monster Death): takes the dead monster's card off its slot without refilling
     * it; once its card became a soul or went to discard, call refillAfterDeath with the returned slot index.
     * @returns the slot index to refill, -1 if there is nothing to refill (the card wasn't on top of a slot).
     */
    takeKilled(monster: Monster): number {
        const slotIndex = this._monstersInPlay.indexOf(monster);
        const index = this._slots[slotIndex]?.indexOf(monster.card) ?? -1;
        if (index >= 0 && index === this._slots[slotIndex]!.length - 1) {
            this.takeTop(slotIndex);
            return slotIndex;
        }
        // Its card left its slot as it died, to be a new monster in another slot (Ballos): its slot, still waiting for
        // the end of its death, is revealed or refilled now.
        if (slotIndex >= 0 && index < 0 && monster.card.entity !== monster && monster.card.entity instanceof Monster) {
            this._leftByDying.delete(slotIndex);
            return slotIndex;
        }
        if (monster.card.entity === monster) // else it is back in play as a new monster (e.g. Ragling drawn again): it stays
            this.removeCard(monster.card);
        else {
            // The dead copy may have been covered meanwhile (e.g. Ballos put in another slot, then its old slot covered):
            // that covered copy leaves, the new monster stays on top of its slot.
            const newSlot = this._monstersInPlay.indexOf(monster.card.entity as Monster);
            if (newSlot >= 0) this._slots.forEach((slot, i) => {
                const j = slot.indexOf(monster.card);
                if (j >= 0 && !(i === newSlot && j === slot.length - 1))
                    this.removeAtIndices(i, j);
            });
        }
        return -1;
    }

    /** Monster death step 6: reveals the covered card or refills the slot of a monster taken by takeKilled. */
    refillAfterDeath(slotIndex: number): void {
        if (slotIndex >= 0 && slotIndex < this._slots.length)
            this.revealOrRefill(slotIndex);
    }

    /**
     * Gets the Monster entity in a specific slot.
     *
     * @param index - The slot index to check
     * @returns The Monster in the slot, or undefined if empty or out of bounds
     */
    monsterIn(index: number): Monster | undefined {
        if (index >= 0 && index < this._monstersInPlay.length) {
            return this._monstersInPlay[index];
        }
        return undefined;
    }

    /**
     * Gets all card stacks in all encounter slots.
     * Each inner array represents a slot with potentially multiple stacked cards.
     *
     * @returns 2D array of cards in slots
     */
    get slots(): MonsterCard[][] {
        return this._slots;
    }

    get visible(): MonsterCard[] {
        return this.slots.map(slot => slot[slot.length - 1]!);
    }

    get nonEngagedInCombat(): MonsterCard[] {
        return this.visible.map((monster, index) => (!this.canFlushIndex(index) ? -1 : monster)).filter(index => index !== -1);
    }

    /**
     * Gets all active Monster entities currently in play.
     * Filters out undefined values (empty slots or event slots).
     *
     * @returns Array of active Monster entities
     */
    get monsters(): Monster[] {
        return this._monstersInPlay.filter((m): m is Monster => m !== undefined);
    }

    /** Monsters not being attacked, nor dying (a dying monster stays in its slot till its death finishes). */
    get monstersNotBeingAttacked(): Monster[] {
        // A dying monster stays in its slot till its death finishes; it may have HP again meanwhile (e.g. The Collector,
        // +1 HP per counter, gets one as a player dies): moved, its card would be both in discard and a soul.
        return this.monsters.filter((m) => !m.isEngagedInCombat && m.currentHealthPoints > 0 && !m.isDead);
    }
}

/** A slot whose top card was taken off, with what was left on it (see takeTopUntilResolved). */
interface TakenTop { index: number; slot: readonly MonsterCard[]; top: MonsterCard | undefined }
