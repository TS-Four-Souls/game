import {
  BsoulCard,
  Card,
  CharacterCard,
  Deck,
  Hand,
  ItemCard,
  LoadDecks,
  LoadsCardSets,
  LootCard,
  MonsterCard,
  MonsterType,
  TreasureCard,
  type RoomCard,
  createCardFromJson,
  createEmptyDecksCollection,
  isDeckType,
  isSameSlug,
} from "@/models/cards";
import {
  selectEternalAmongX
} from "@/models/effects/activeEffect";
import { effectParser, syncEffectParser } from "@/models/effects/parsing/effectParser";
import { Entity } from "@/models/entities/entity";
import { Animated } from "@/models/entities/animated";
import { Monster } from "@/models/entities/monster";
import { Player } from "@/models/entities/player";
import type { DeckType, DeckTypeToCardType, DecksCollection, EffectType, TargetsSelector } from "@/models/types/cardTypes";
import { EffectData } from "@/models/types/cardTypes";
import { type OnItemGainedData, type OnSoulGainedOrRemovedData, type RechargeReason } from '@/models/types/eventTypes';
import { loadCards } from "@/utils/loadCards";
import { Effect, PassiveEffect } from '../effects/effects';
import { Game } from '../game';
import { GameError } from "@/models/GameError";
import { DeathOnStack, LootCardEffect } from '../stackElement';
import { type CounterType, type PendingSelectionReason, type SerializedTranslation } from "@/shared/api"
import { toSerializedTranslation } from "@/utils/translation";
import { bSoulEffectParser } from "../effects/bonusSoulEffects";
import { TargetBuilder } from "../targetBuilder";
import { makeZone, NOWHERE, ZoneArray } from "../zones";
import { CardType, MonsterCardSubtype, type GenericCardType, type MonsterCardType, type TreasureCardType } from "@/types/cardTypes";

/**
 * Official cards, loaded once and shared by every room. Never mutate them.
 * A room plays with its own list, `GameParameters.cards`: these cards plus the room's custom cards.
 */
export const BASE_CARDS: readonly GenericCardType[] = Object.freeze(await loadCards(process.cwd() + "/data/cards"));
export const {cardSets: BASE_CARD_SETS} = LoadsCardSets(BASE_CARDS);

/**
 * Where moveCard puts a card: a player's hand, play area or souls, the discard or the top or bottom of its deck (the
 * deck of what it is once out of its zone), or outside the game.
 */
export type CardDestination =
  | { kind: "hand" | "inplay" | "soul"; player: Player }
  | { kind: "discard" | "top" | "bottom" | "outside" };

export class CardHandler {
  private _game: Game;

  private _decks: DecksCollection;
  private _outsideGameCards: ZoneArray<Card> = ZoneArray.create(makeZone("outside", this));
  private _bonusSouls: BsoulCard[] | undefined = undefined;
  private _cardMapping: Map<number, Card> = new Map();
  private _nextCardGlobalId: number = 0;
  private _effectsAttached = new WeakSet<Card>();
  
  constructor(game: Game) {
      this._game = game;
      this._decks = createEmptyDecksCollection(this.game);
  }
////////////////////////////////////// Getters //////////////////////////////////////

  get game(): Game {
    return this._game;
  }
  get decks(): DecksCollection {
    return this._decks;
  }
  get outsideGameCards(): Card[] {
    return this._outsideGameCards;
  }
  putOutsideGame(card: Card): void {
    this._outsideGameCards.push(card);
  }
  get cardMapping(): ReadonlyMap<number, Card> {
    return this._cardMapping;
  }
  get targetableSoulsOwned(): Card[] {
    const souls: Card[] = [];
    for (const player of this.game.players) {
      souls.push(...player.targetableSouls);
    }
    return souls;
  }

  get inPlayItems(): { player: Player; card: ItemCard }[] {
    return this.game.players.flatMap(p => p.inPlay.map(c => ({player: p, card: c})));
  }

  get inPlayCurses(): { player: Player; card: MonsterCard }[] {this.game.players.flatMap(p => p.curses.map(c => ({player: p, card: c})));
    return this.game.players.flatMap(p => p.curses.map(c => ({player: p, card: c})));
  }

  /**
   * this.game function returns all visible treasure and trinkets: each players inPlay and the shop items.
   */
  get visibleItems(): ItemCard[] {
    const result: ItemCard[] = this.game.inPlayItems.map(({ card }) => card);
    result.push(
      ...this.game.shop.itemsInShop.filter((c): c is ItemCard => c instanceof ItemCard)
    );
    return result;
  }

  /**
   * Returns every card on the table: visible items (players' items, characters and shop items), curses, monsters in slots and active rooms.
   */
  get cardsInPlay(): Card[] {
    return [
      ...this.game.players.map(p => p.character),
      ...this.visibleItems,
      ...this.game.inPlayCurses.map(({ card }) => card),
      ...this.game.monsters.map(m => m.card),
      ...(this.game.rooms?.activeRooms ?? []),
    ];
  }

  /**
   * Reveals cards to players: each of them gets a selection with nothing to pick, only to see the cards.
   * Returns one promise per player, resolved once that player has seen the cards.
   * The promises must be awaited, but the caller may do other things first (e.g. let the issuer choose while the others look at the cards).
   */
  reveal(
    cards: readonly Card[],
    reason: PendingSelectionReason,
    players: Player[] = this.game.players,
    description: SerializedTranslation = toSerializedTranslation("pending.cardsRevealed"),
  ): Promise<void>[] {
    if (cards.length === 0) return [];
    return players.map(async player => {
      await this.game.selectMultiple([{
        player,
        min: 0,
        max: 0,
        options: [...cards],
        description,
        reason,
        canUseOnBoardSelection: false,
      }]);
    });
  }

  get deckNames(): DeckType[] {
    const names = ["loot", "treasure", "monster"] as DeckType[];
    if(this.game.rooms !== undefined)
      names.push("room");
    return names;
  }

  get bonusSouls(): BsoulCard[] | undefined {
    return this._bonusSouls;
  }

  /** Lists targetable in-play cards (excluding eternal/character). */
  inPlayTargetableCards(target: Player): ItemCard[] {
    return target.inPlay.filter(
      (card) =>
        card.type !== "eternal" &&
        card.type !== "character" && 
        card.eternal === false
    );
  }

  /**
   * @param player 
   * @returns the cards owned by a player (his hand and in-play, non-eternal cards), and game owned cards (shop and encounters).
   */
  playerCardsAndGameOwnedCards(player: Player): Card[] {
    // player's hand
    const cards: Card[] = [];
    cards.push(...player.hand._hand);
    // player's inPlay
    cards.push(...this.inPlayTargetableCards(player));
    // player's curses
    cards.push(...player.curses);
    // shop
    cards.push(...this.game.shop.itemsInShop.filter((c) => c !== undefined));
    // events and monsters not in combat
    cards.push(...this.game.encounters.nonEngagedInCombat);
    // rooms
    if(this.game.rooms !== undefined)
      cards.push(...this.game.rooms.activeRooms);
    return cards;
  }
  /**
   * Finds the owner of a soul or in-play item card.
   */
  getOwner(item: Card, type: "inplay" | "soul" | "any" = "any"): Player | null {
    // Who has it in play (an item, or their character) or as a soul they can lose (see Player.targetableSouls).
    const zone = item.zone;
    if ((type === "inplay" || type === "any") && (zone.kind === "inplay" || zone.kind === "character") && item instanceof ItemCard)
      return zone.holder as Player;
    if ((type === "soul" || type === "any") && zone.kind === "soul" && !item.eternal)
      return zone.holder as Player;
    return null;
  }

  getCardByGlobalId(globalId: number): Card | undefined {
    return this._cardMapping.get(globalId);
  }

  /**
   * An active effect goes on the stack immediately, a passive effect register a listener.
   * 
   * A loot card is always an active effect, as even trinket goes to the stack before becoming an item.
   * An event monster card is an active effect as it goes on the stack when drawn.
   * A monster card effect is passive.
   * @param outcome 
   * @param card 
   * @returns 
   */
  private getEffectTypeFromOutcome(outcome: string, card: Card): EffectType {
    const normalizedOutcome = outcome.trim();
    const lowerOutcome = normalizedOutcome.toLowerCase();
    let type: EffectType = "passive";
    // Explicit markers must be checked first: event monsters treat every other effect as active.
    if (normalizedOutcome.startsWith("[Paid Effect]") || lowerOutcome.startsWith("[paid effect]")) type = "paid";
    else if (
      lowerOutcome.startsWith("[tap effect]") ||
      (card.type === "loot" && (card as LootCard).trinket === false) ||
      (card instanceof MonsterCard &&
        card.encounterType === MonsterType.EVENT &&
        // After the event's effect (XL Floor), this line lasts beside it; alone (a custom event), it is the effect.
        (outcome !== "The active player may attack an additional time this turn." || card.effectOutcomes.length === 1))
    )
      type = "active";
    return type;
  }

////////////////////////////////////// Generic Card handler //////////////////////////////////////

  /**
   * Takes the first N cards of a typed deck to look at (see Deck.takeTopToLook): the discard is shuffled in under the
   * deck when it holds fewer than N; fewer cards are returned when there are still not enough.
   */
  getFirstCardsOfDeck<T extends DeckType>(deckName: T, number: number): DeckTypeToCardType[T][] {
    return this.decks[deckName]!.takeTopToLook(number) as DeckTypeToCardType[T][];
  }
  /** Inserts a card on top of a typed deck. */
  addTopPosition<T extends DeckType>(deckName: T, card: Card): void {
    this.game.assert.cardMatchesDeck(deckName, card);
    this.decks[deckName]!.addTopPosition(card as any);
  }
  /** Inserts a card at the bottom of a typed deck. */
  addBottomPosition<T extends DeckType>(deckName: T, card: Card): void {
    this.game.assert.cardMatchesDeck(deckName, card);
    this.decks[deckName]!.addBottomPosition(card as any);
  }

  /**
   * Applies post-death monster card destination (soul or discard).
   */
  obtainMonsterSoulOrDiscard(monster: Monster, player: Player = this.game.currentPlayer): void {
    const card = monster.card;
    if(card.afterEffect === "handled" || card.afterEffect === "nothing") {
      // Card is already handled by its afterEffect, so do nothing here. That only applies to this death:
      // killed again later (e.g. Ballos back from the discard), it goes to the discard or souls as usual.
      card.resetAfterEffect();
      return;
    }
    this.gainAsSoulOrDiscard(card, player);
  }

  /**
   * Last step of a death (rules, Monster Death; attackable items and rooms too): with a soul in its reward box, the
   * player gains it as a soul, otherwise it goes to discard.
   */
  private gainAsSoulOrDiscard(card: Card, player: Player): void {
    card.counters.clear(); // it leaves play (its death triggers, which may read them, have resolved).
    const soul = card.json.rewards?.soul;
    if (soul !== undefined) {
      if (typeof soul !== "number")
        throw new GameError("Monster soul reward must be a number.", toSerializedTranslation("error.monsterSoulMustBeNumber"));
      card.soul = soul;
      this.game.addAnimation({
        id: this.game.nextAnimationId,
        type: "obtainMonsterSoul",
        card: card.jsonAPI,
        player: player.id,
      });
      this.addSoul(player, card);
    } else this.discard(card);
    this.game.dispatch();
  }

  /**
   * Look for a card outside the game.
   * @param slug 
   * @param globalId 
   * @returns corresponding card or undefined if not found.
   */
  obtainCardFromOutsideGame(slug: string, globalId?: number): Card | undefined {
    const card = this._outsideGameCards.find((c) =>
      c.slug === slug && (globalId === undefined || c.globalId === globalId)
    );
    if (card) {
      this._outsideGameCards.splice(this._outsideGameCards.indexOf(card), 1);
      return card;
    }
    return undefined;
  }
  /**
   * Finds and removes a card by slug from all reachable game zones.
   * If a global ID is provided, it is used to disambiguate duplicate slugs.
   * Otherwise, the first matching card found in the search order is removed and returned.
   * Note that the search order is: shop, encounters, decks, players' hands, players' in-play areas. 
   * this.game means that if there are multiple cards with the same slug, the one in the shop will be removed first, then the one in encounters, then in decks and finally in players' possession.
   * Only tests should not provide a global ID.
   */
  obtainCard(slug: string, globalId?: number, type?: DeckType): Card | undefined {
    // Search in all players' hands and in-play areas
    for (const player of this.game.players) {
      if(type === "loot")
      {
        const handCard = player.hand.cards.find((c) =>
          c.slug === slug && (globalId === undefined || c.globalId === globalId)
        );
        if (handCard) {
          this.removeCardFromHand(player, handCard);
          return handCard;
        }
      }

      const inPlayCard = player.inPlay.find((c) =>
        c.slug === slug && (globalId === undefined || c.globalId === globalId)
      );
      if (inPlayCard) {
        this.removeInPlay(player, inPlayCard);
        return inPlayCard;
      }
    }

    for (const slot of [this.game.shop, this.game.encounters, this.game.rooms]) {
        if(slot === undefined)
          continue;
        if(type !== undefined && type !== slot._deck._type)
          continue;
        const card = slot.obtainCard(slug, globalId);
        if (card) 
          {
            return card;
          }
    }
    // Search in all decks
    for (const deckKey in this.decks) {
        if(!isDeckType(deckKey))
          throw new GameError(`Invalid deck type: ${deckKey}`, toSerializedTranslation("error.invalidDeckType", {deckType: deckKey}));
        if(type !== undefined && type !== deckKey)
          continue;
        const deck = this.decks[deckKey]!;
        const card = deck.getCardFromSlug(slug, globalId);
        if (card) return card;
    }
    return undefined;
  }

  /**
   * Sends a card to its owner deck discard pile.
   * @param heldByStandIn the card a stand-in held (discardStandIn): what was in play is the stand-in, so the card's own
   * Eternal doesn't keep it (an Eternal monster card turned into an item as it dies, still in its slot till its death ends).
   */
  discard(card: Card, heldByStandIn: boolean = false): void {
    if (card.eternal && !heldByStandIn && this.isInPlay(card))
      return; // Eternal: can't be put into discard (it only works in play).
    if (card.standsFor !== undefined)
      return this.discardStandIn(card);
    if(!card.canBeDiscarded) {
      // A copy made at setup (e.g. a starting item) has no discard pile: once out of every zone (e.g. Is You
      // that became a soul, then the soul was destroyed), it goes outside the game instead of vanishing.
      // A card kept where it is (e.g. a room till its goals are met) stays. Copies of loot cards (e.g. played with
      // Strange Marble) are left alone: their effect may still move them (Sticky Nickel: "give this to ...").
      if (card.type === "eternal" && !this.isInPlay(card) && !this._outsideGameCards.includes(card))
        this.putOutsideGame(card);
      return;
    }
    const eventData = { eventIssuer: null, card };
    this.game.emit("on:card:discarded:before", eventData);
    if(eventData.card === null)
      return;
    // A new object in the discard (rules, Game Zones): the cards that were under it are no longer under it; they stay
    // outside the game (e.g. a loot card put under a ? Card that copied Rusty Spoons' ability).
    delete card.tags.underThis;
    // The top card of a shop or monster slot goes to discard before the slot is refilled (rules, Refilling
    // Slots): with an empty deck, the refill reshuffles it back. (obtainCard would refill first.) Rooms are
    // left out on purpose: the last room's slot stays empty till the next turn starts (see Rooms.draw).
    for (const slot of [this.game.shop, this.game.encounters]) {
      let index = (slot?.cardsOnTop as (Card | undefined)[] | undefined)?.indexOf(card) ?? -1;
      // A monster card can show in two slots (Ballos back in play while its dead copy's death finishes): the live one is meant.
      if (slot === this.game.encounters && index >= 0 && card instanceof MonsterCard && this.game.encounters.flushableIndexOf(card) >= 0)
        index = this.game.encounters.flushableIndexOf(card);
      if (slot && index >= 0) {
        slot.discardTop(index);
        return;
      }
    }
    if (card.isIn("discard")) return; // already there: it stays where it is in the discard
    // A player's character never leaves play (it isn't destroyed either: destroyAndGetDestroyed).
    if (card.isIn("character")) return;
    this.takeFromZone(card);
    // The discard of what it is once out of its zone: a copy of another card (becomesCopyOf) ends as it leaves play.
    const deck: Deck<Card> = this.decks[card.type];
    deck.addDiscardTop(card);
  }

  /**
   * Takes a card out of the zone it is in (see Card.zone), as the game does: leaving play, a hand, souls, curses or a slot
   * has its effects (its abilities end, the slot is refilled...). The first step of moving a card: it is then in no zone
   * until it is put somewhere. A player's character stays (a player always has one), and so does a card in no zone.
   * @returns whether the card left a zone.
   */
  takeFromZone(card: Card): boolean {
    const zone = card.zone;
    switch (zone.kind) {
      case "hand":
        this.removeCardFromHand(zone.holder as Player, card as LootCard);
        break;
      case "inplay":
        this.removeInPlay(zone.holder as Player, card as ItemCard);
        break;
      case "soul":
        this.removeSoul(zone.holder as Player, card);
        break;
      case "curse":
        this.removeCurse(zone.holder as Player, card as MonsterCard);
        break;
      case "slot":
        (zone.holder as { removeCard(card: Card): boolean }).removeCard(card);
        break;
      case "deck": {
        // Drawn from where it is: an empty deck gets its discard shuffled in, as when drawing.
        const deck = zone.holder as Deck<Card>;
        deck.getCard(c => c === card);
        break;
      }
      case "discard":
        (zone.holder as Deck<Card>).getFromDiscard(card);
        break;
      case "outside":
        this.obtainCardFromOutsideGame(card.slug, card.globalId);
        break;
      case "bsoul":
      case "stack": // its effect stays on the stack (see EffectData.itMoved)
        card.zoneMarker.leave(zone);
        break;
      default:
        return false;
    }
    return card.zone === NOWHERE;
  }

  /**
   * Moves a card, as the game does: taken out of the zone it is in (takeFromZone), then put where `to` says by the method
   * that puts a card there (addCardToHand, addInPlay, addSoul, discard, the top or bottom of its deck, putOutsideGame),
   * with their effects. Put into another player's play area or souls, a card in a player's play area or souls changes
   * control instead (give). (A curse is added with addCurse, which is async.)
   * @returns whether the card was moved: a player's character stays where it is, and so does a card already there.
   */
  moveCard(card: Card, to: CardDestination): boolean {
    if (to.kind === "discard") {
      if (card.isIn("discard")) return false;
      this.discard(card);
      return card.isIn("discard");
    }
    if (to.kind === "inplay" || to.kind === "soul") {
      const from = card.heldBy(to.kind);
      if (from === to.player) return false;
      if (from !== undefined) return this.give(from, to.player, card);
    }
    if (to.kind === "hand" && card.isIn("hand", to.player)) return false;
    if (card.zone !== NOWHERE && !this.takeFromZone(card)) return false;
    switch (to.kind) {
      case "hand": this.addCardToHand(to.player, card as LootCard); break;
      case "inplay": this.addInPlay(to.player, card as ItemCard); break;
      case "soul": this.addSoul(to.player, card); break;
      case "top": this.addTopPosition(card.type, card); break;
      case "bottom": this.addBottomPosition(card.type, card); break;
      case "outside": this.putOutsideGame(card); break;
    }
    return true;
  }


  /**
   * A treasure revealed in a shop slot enters play (rules, Game Zones: shop items are in play). No player controls it,
   * so only its "enters play" abilities apply (e.g. Keeper's Box, "this enters play deactivated"), controlled by the game.
   */
  shopItemEntersPlay(card: TreasureCard): void {
    this.ensureEffectsAttached(card);
    card.owner = "shop";
    card.runEnterPlayAbilities(() => this.game.currentPlayer);
  }

  /** Whether a card is in play: a player's item (not their character), soul or curse, a monster on top of its slot, or an active room. */
  isInPlay(card: Card): boolean {
    const zone = card.zone;
    switch (zone.kind) {
      case "inplay": case "soul": case "curse": return true;
      case "slot": {
        if (zone.holder !== this.game.encounters && (zone.holder === undefined || zone.holder !== this.game.rooms)) return false;
        const slot = (zone.holder as { _slots: Card[][] })._slots[zone.index!];
        return slot !== undefined && slot[slot.length - 1] === card;
      }
      default: return false;
    }
  }

  /**
   * An effect or roll of an event being resolved is cancelled: the event, still in its slot, is discarded.
   * Not a curse a player has, whose own ability was cancelled, nor the card revealed again since the ability was made
   * (a new object): `encounter` is the card's encounter when the cancelled element was made (Card.tags.eventEncounter).
   */
  discardCancelledEvent(card: Card, encounter: unknown): void {
    if(card instanceof MonsterCard && (card.isEvent || card.isCurse) && this.game.encounters.visible.includes(card)
      && encounter !== undefined && card.tags.eventEncounter === encounter
      && !card.heldBy("curse"))
      this.discard(card);
  }

  /** A copy standing in for another card (see Card.standsFor) leaves play: the original card goes to its own discard. */
  discardStandIn(standIn: Card): void {
    const original = standIn.standsFor!;
    standIn.standsFor = undefined;
    original.cleanup();
    this.discard(original, true);
  }

  /**
   * Transfers a card between players.
   */
  give(from: Player, to: Player, card: Card): boolean {
    if (from.targetableSouls.includes(card)) {
      this.removeSoul(from, card);
      this.addSoul(to, card, true);
      return true;
    }
    
    if (card instanceof ItemCard) 
      if (from.inPlay.includes(card)) {
        this.removeInPlay(from, card, false, true);
        this.addInPlay(to, card, true);
        return true;
      }
      // loot card must be looked at the end, as it can be a trinket in play, or a soul.
    if (card instanceof LootCard) {
      return this.giveCard(from, to, card);
    }
    return false;
  }

  putXUnderY(Y: Card, X: Card): void {
    if (X.standsFor !== undefined)
      return this.discardStandIn(X); // it leaves play: the card it stands for (e.g. an ambush) goes to its own discard
    this.putOutsideGame(X);
    // A card in a deck or a discard can't have cards under it (e.g. a ? Card that copied Rusty Spoons' ability, already
    // discarded as the copy resolves): X is outside the game, under nothing; a later object of that card doesn't see it.
    const deck: Deck<Card> | undefined = isDeckType(Y.type) ? this.decks[Y.type] : undefined;
    if (deck !== undefined && (Y.isIn("discard", deck) || Y.isIn("deck", deck)))
      return;
    if(Y.tags.underThis === undefined)
      Y.tags.underThis = [];
    Y.tags.underThis.push(X);
  }

  addFreeCard(player: Player, card: LootCard, source: Card): () => void {
    return player.hand.addFreeCard(card, source);
  }
    


  private registerCard(card: Card): void {
    if (this._cardMapping.has(card.globalId)) {
      throw new GameError(`Duplicate global card id detected: ${card.globalId}.`, toSerializedTranslation("error.behaviorError", {error: `Duplicate global card id detected: ${card.globalId}.`}));
    }
    this._cardMapping.set(card.globalId, card);
    this._nextCardGlobalId = Math.max(this._nextCardGlobalId, card.globalId + 1);
  }
////////////////////////////////////// Inplay and Curse handler //////////////////////////////////////

  /**
   * Swaps two in-play items between their owners.
   */
  swapItems(item1: ItemCard, item2: ItemCard): boolean {
    // A player's character stays their character (a custom character's "swap this with …").
    if ([item1, item2].some(item => item instanceof CharacterCard && this.game.players.some(p => p.hasCharacter && p.character === item))) return false;
    // In play only: an item that became a soul since (destroyed while its swap was on the stack, "If this would be
    // destroyed, it becomes a soul instead") is no longer an item to swap.
    const owner1 = this.game.getOwner(item1, "inplay");
    const owner2 = this.game.getOwner(item2, "inplay");
    if (owner1 === owner2) return false; // nothing to swap (e.g. Placebo copying Decoy while another player controls it targets itself)
    if (owner1 && owner2) {
      this.removeInPlay(owner1, item1, false, true);
      this.removeInPlay(owner2, item2, false, true);
      this.addInPlay(owner1, item2, true);
      this.addInPlay(owner2, item1, true);
      return true;
    }
    return false;
  }

  /**
   * Turns a monster card into an item with the given effects and adds it in play.
   * Similarly to ambush, a copy of the monster card is parsed as a treasure card; the monster card itself is left untouched.
   */
  turnMonsterIntoItem(player: Player, monster: MonsterCard, effectOutcomes: string[]): ItemCard {
    const itemJson = { ...monster.json, type: CardType.Treasure, effectOutcome: effectOutcomes } as TreasureCardType;
    const itemTMP = createCardFromJson(this.decks.treasure._set.length, this.allocateCardGlobalId(), itemJson);
    const item = this.copyCard(itemTMP, player) as ItemCard;
    monster.afterEffect = "nothing"; // the monster card is the item now: it goes to discard when the item leaves play.
    item.standsFor = monster;
    this.addInPlay(player, item);
    return item;
  }

  /**
   * Adds an item to a player's play area and emits the enter-play events.
   * @param changeOfControl the item was another player's (steal, give, swap): it doesn't enter play, so its "enters
   * play" abilities don't apply again. Same for a shop item (in play already: rules, Game Zones), bought or stolen.
   */
  addInPlay(player: Player, card: ItemCard, changeOfControl: boolean = false): void {
    // A player's character is never an item in an area too ("give this to another player" said by a custom character): it
    // stays where it is.
    if (card instanceof CharacterCard && this.game.players.some(p => p.hasCharacter && p.character === card)) return;
    const entersPlay = !changeOfControl && !card.inShop;
    this.ensureEffectsAttached(card);
    this.game.emit("on:enter:play", { eventIssuer: player, card: card });
    // Ensure the card knows its current owner and its effects are subscribed to that owner.
    if (entersPlay)
      card.onAddInPlay(() => player);
    else {
      card.resubscribe(() => player);
      if (changeOfControl)
        for (const copied of (card.tags.copiedCards as ItemCard[] | undefined) ?? [])
          if (copied.tags.lastingGain) copied.resubscribe(() => player);
    }
    // Kept through the change of control but not taken back by its abilities (lost meanwhile): it ends now.
    for (const c of [card, ...((card.tags.copiedCards as ItemCard[] | undefined) ?? [])]) {
      const notKept = c.tags.controlChangeCleanup as (() => void) | undefined;
      if (notKept !== undefined) { delete c.tags.controlChangeCleanup; notKept(); }
    }
    player.addInPlay(card);
    this.game.emit("on:enter:play:after", {
      eventIssuer: player,
      card: card,
      changeOfControl,
    });
    player.stats.nbItemGained++;
    this.game.dispatch();
  }

  /**
   * Adds a curse card to a player.
   */
  async addCurse(player: Player, card: MonsterCard): Promise<void> {
    this.ensureEffectsAttached(card);
    card.counters.clear();
    player.addCurse(card);
    await card.onPlay(player, []);
    this.game.dispatch();
  }

  /**
   * Removes a curse card from a player and runs cleanup.
   */
    removeCurse(player: Player, card: MonsterCard): void {
    card.cleanup();
    card.counters.clear();
    player.removeCurse(card);
    this.game.dispatch();
  }

  /**
   * Activates a specific item and pushes resulting effect to stack.
   */
  async activateItem(
    player: Player,
    item: ItemCard,
    targets: any[] = [],
    effectId: number | "tap" = "tap"
  ): Promise<boolean> {
    const effectOnStack = await player.activateItem(item, targets, effectId);
    this.game.addAnimation({
      id: this.game.nextAnimationId,
      type: "activateInPlay",
      card: item.jsonAPI,
    })
    this.game.addToStack(effectOnStack);
    if (effectId === "tap" && item !== player.character) {
      this.game.emit("on:item:activated", {
        eventIssuer: player,
        item: item,
      });
    }
    player.countActivation();
    this.game.emit("on:card:activated", {
      eventIssuer: player,
      item: item,
      effectId,
    });
    return true;
  }

  /** Draws treasure cards and puts them directly in play for the player. */
  gainTreasure(player: Player, nb: number = 1): void {
    this.game.assert.gameOngoing();
    this.game.assert.positiveNumber(nb);
    const eventData: OnItemGainedData = { eventIssuer: player, amount: nb, replacements: [] };
    this.game.emitGain("on:item:gained", eventData);

    for (let i = 0; i < eventData.amount; i++) {
      const treasureDeck = this.decks["treasure"]!;
      const drawnCard: TreasureCard = treasureDeck.draw()!;
      this.addInPlay(player, drawnCard);
      this.game.emit("on:item:gained:after", { eventIssuer: player, card: drawnCard });
    }
  }

  shouldUseDiceWillRoll(): boolean{
    for(const player of this.game.players){
      for(const item of player.inPlay)
        if(item.requiresDiceWillRoll)
          return true;
    }
    return false;
  }

  /** Removes curse cards from players and marks them destroyed. */
  destroyCurse(cards: MonsterCard[]): boolean {
    this.game.players.forEach((player) => {
      player.curses.slice().forEach((card) => {
        if (cards.includes(card)) {
          this.removeCurse(player, card);
          this.discard(card);
        }
      })
    });
    this.game.dispatch();
    return true;
  }

  /** Destroys cards by removing them from in-play/soul zones and shop and tracks destruction.
   * Note that loot cards can not be destroyed.
   */
  destroyCardsOrSouls(cards: Card[]): boolean {
    return this.destroyAndGetDestroyed(cards) !== null;
  }

  /**
   * Destroys cards (see destroyCardsOrSouls).
   * @returns the cards actually destroyed: a replacement effect (e.g. "if this would be destroyed, ... instead") may
   * have saved some. null if the destruction is invalid.
   */
  destroyAndGetDestroyed(cards: Card[]): Card[] | null {
    // Characters can't be destroyed (they aren't Eternal, but they never leave play this way).
    if (cards.length === 0 || cards.some((card) => card === undefined) || cards.some((card) => card.eternal === true || card instanceof CharacterCard) || cards.some((card) => card.type === "loot" && card.soul === 0 && (card as LootCard).trinket === false))
      return null;
    // You can not destroy a card that is already destroyed, or dying (e.g. Punching Bag: its death is on the stack).
    for(const card of cards)
      if(card.isIn("discard", this.decks[card.type])
        || this.game.stack.elements.some((e) => e instanceof DeathOnStack && e.receiver === card.entity))
        return null;
    // console.log("Destroying cards:", cards.map(c => c.name));
    const eventData = { eventIssuer: null, cards };
    this.game.emit("on:item:destroyed", eventData);
    cards = eventData.cards;
    if(cards.length === 0)
      return [];
    // Rules (Destroy and Kill): destroying an object with an HP stat sets it to 0 HP: it dies (its death gives its
    // rewards, then puts it into discard or makes it a soul). E.g. destroying Punching Bag.
    const attackable = cards.filter((card) => card.entity instanceof Animated && !card.entity.isDead
      && this.game.entityHandler.entities.includes(card.entity));
    for (const card of attackable)
      this.game.entityHandler.kill("game", card.entity!, { card, visualEffectBox: undefined });
    cards = cards.filter((card) => !attackable.includes(card));
    if(cards.length === 0)
      return attackable;
    // Who controlled each item, for "each time an item you control is destroyed" once it is gone.
    const controllers = cards.map((card) => this.game.players.find((p) => card.isIn("inplay", p)));
    // A shop item on top of its slot goes to discard before the slot refills (rules, Refilling Slots): with an empty
    // treasure deck, the refill shuffles it back. discard() below does both; taking it out here would refill first.
    const onTopOfShopSlot = (card: Card) => (this.game.shop?.cardsOnTop as (Card | undefined)[] | undefined)?.includes(card) === true;
    cards.forEach((card) => {
      if(card instanceof ItemCard && !onTopOfShopSlot(card))
        this.game.shop.removeCard(card);
      });
      cards.forEach((card) => {
      if (!onTopOfShopSlot(card))
        this.game.obtainCard(card.slug, card.globalId, card.type);
    });
    cards.forEach((card) => {
      this.game.players.forEach((player) => {
        this.removeSoul(player, card);
        // A curse's own "destroy this" (a custom curse): it leaves its player's curses, as destroyCurse does.
        if (card instanceof MonsterCard && player.curses.includes(card))
          this.removeCurse(player, card);
      });
    });
    
    cards.forEach((card) => {
      this.discard(card);
      card.cleanup();
    });
    cards.forEach((card, i) => {
      const controller = controllers[i];
      if (controller) this.game.emit("on:item:destroyed:after", { eventIssuer: controller, card });
    });

    this.game.dispatch();
    return [...attackable, ...cards];
  }

  /**
   * Last step of the death of an attackable item or room (e.g. Gus becomes a soul): taken out of its zone, not destroyed
   * again (no "destroyed" triggers). An Eternal one stays in play.
   */
  obtainAttackableSoulOrDiscard(card: Card, player: Player = this.game.currentPlayer): void {
    if (card.eternal) return;
    this.game.obtainCard(card.slug, card.globalId, card.type); // out of its zone: in play, a room slot (refilled)
    card.cleanup();
    this.gainAsSoulOrDiscard(card, player);
  }

  /**
   * Removes an in-play card from player and runs cleanup triggers.
   * @param changeOfControl - the card stays in play for another player (addInPlay follows): only its abilities are
   * unsubscribed, its copy state (e.g. a transformed Modeling Clay) is kept.
   */
  removeInPlay(player: Player, card: ItemCard, removeCounter=true, changeOfControl=false): boolean {
    if (changeOfControl) {
      // A loss of all its abilities (loseAllAbilities, e.g. Cow on a Trash Farm) lasts: only its abilities are unsubscribed.
      // What stays as the item changes control (an attackable item's entity) is kept till addInPlay (controlChangeCleanup).
      card.tags.changingControl = true;
      try { card.unsubscribeOwnAbilities(); }
      finally { delete card.tags.changingControl; }
      // Abilities it gained for a while (gainAbilities, lasting: Glitch) stay: addInPlay subscribes them again for the new controller.
      // What they keep through the change of control is kept the same way (an attackable item's entity, which may be
      // in a combat: Glitch gaining the abilities of an item that can be attacked).
      for (const copied of (card.tags.copiedCards as ItemCard[] | undefined) ?? [])
        if (copied.tags.lastingGain) {
          copied.tags.changingControl = true;
          try { copied.unsubscribeAbilities(); }
          finally { delete copied.tags.changingControl; }
        }
    }
    else {
      // Leaving play: what its cleanup starts again sees it as gone (an Isaac room's D6s, one of them the other's source).
      card.tags.leavingPlay = true;
      try { card.cleanup(); }
      finally { delete card.tags.leavingPlay; }
      card.startingCountersGiven = false; // it starts with its counters again if it re-enters play.
      card.abilityUses.clear(); // a new object: its "first time each turn" abilities are unused
      card.clearAbilityMemory(); // and remember nothing ("the same result twice in a row")
      delete card.tags.underThis; // and has no cards under it: those stay outside the game
    }
    if(removeCounter) {
      for(const counterType of card.counters.counterOwned)
        this.addToCounter(this.game.currentPlayer, card, counterType, -(card.counters.getIfDefined(counterType) || 0));
      card.counters.clear();
    }
    const removed = player.removeInPlay(card);
    if (removed)
      this.game.emit("on:item:removed:after", { eventIssuer: player, card, changeOfControl }, false);
    return removed;
  }

  /** Destroys an owned item and replaces it by gaining treasure. */
  reroll(card: Card): void {
    const owner = this.game.getOwner(card, "inplay");
    if (!(card instanceof ItemCard)) {
      throw new GameError("Can only reroll item cards.", toSerializedTranslation("error.canOnlyRerollItemCards"));
    }
    if (owner && !owner.inPlay.includes(card)) {
      throw new GameError("Owner does not have the specified card in play.", toSerializedTranslation("error.ownerDoesNotHaveCardInPlay"));
    }
    // "Destroy it and, if you do, gain +1 treasure": nothing if a replacement effect saved it.
    const success = this.game.getOwner(card, "soul") ? false : (this.destroyAndGetDestroyed([card])?.includes(card) ?? false);
    if(owner && success)
      {
        // owner.removeInPlay(card);
        this.game.gainTreasure(owner);
    }
  }

/** Attempts to steal an item from shop or another player's in-play area. */
  stealItemAnywhere(player: Player, target: ItemCard): boolean {
    this.game.assert.gameOngoing();

    if (this.game.shop.removeCard(target)) {
      this.addInPlay(player, target);
      return true;
    }
    for (const p of this.game.players) {
      if (p !== player) {
        if (p.inPlay.includes(target)) {
          if(this.removeInPlay(p, target, false, true)) {
            this.addInPlay(player, target, true);
            return true;
          }
        }
      }
    }
    return false;
  }

  addToCounter(issuer: Entity, receiver: Card | Player, type: CounterType, value: number): void {
    const oldValue = receiver.counters.value(type);
    receiver.counters.addToCounter(value, type);
    this.game.emit("on:counter:modified", { eventIssuer: issuer, receiver, counterName: type, previousValue: oldValue, newValue: receiver.counters.value(type) });
  }

  /**
   * Recharges every in-play item for a player.
   */
  rechargeMultiple(player: Player, reason: RechargeReason = "other", items: ItemCard[] | undefined = undefined): void {
    if(items === undefined)
      items = player.unchargedItems;
    for (const card of items) {
      this.recharge(card, reason);
    }
  }

  /**
   * Recharges a single item.
   */
  recharge(item: ItemCard, reason: RechargeReason = "other"): void {
    const data = { eventIssuer: null, card: item, reason, shouldRecharge: true};
    this.game.emit("on:recharge", data);
    if(data.shouldRecharge)
      item.recharge();
  }

  /**
   * Deactivates a single item.
   */
  deactivateItem(item: ItemCard): void {
    item.deactivate();
    this.game.dispatch();
  }
  flip(entity: Entity, card: Card): void {
    this.game.assert.gameOngoing();
    if (entity instanceof Player && !(this.game.getOwner(card) === entity)) {
      return;
    }
    if (card.flipData === undefined) {
      return;
    }
    card.flip();
    this.game.emit("on:card:flipped", { eventIssuer: entity, card, recto: card.flipped });
  }

////////////////////////////////////// Game initialisation Handler //////////////////////////////////////

  /**
   * Creates decks and attaches parsed effects to all cards.
   */
  setupDecks(): void {
    if(this._decks["character"]._order!.length !== 0)
      return;
    this._decks = LoadDecks(
      this.game.gameParameters.cards,
      this.game.players.length,
      this.game.gameParameters,
      this.game
    );
    this.rebuildCardMapping();
    this.moveOutsideCards();
  }
  /**
   * Outside cards start in their respective deck, they are move to the outside of the game here.
   * e.g. The Harbingers starts in the monster deck.
   */
  moveOutsideCards(): void {
    for (const key in this.decks) {
      const deck = this.decks[key as DeckType]!;
      for (const card of deck.cards) {
        if (card.outsideGame) {
          const obtainedCard = deck.getCardFromSlug(card.slug);
          if(!obtainedCard)
            throw new GameError(`Card with slug ${card.slug} not found in deck.`, toSerializedTranslation("error.cardWithSlugNotFoundInDeck", {slug: card.slug}));
          this.putOutsideGame(obtainedCard);
        }
      }
    }
  }

  /**
   * Note that any character card taken is duplicated with its eternal item if it has one. 
   * That allows several players to have the same character.
   * @param slugs set of character card slugs or "random" in the players order.
   * @returns set of character cards in the same order
   */
  getCharactersFromSlugs(slugs: string[]): CharacterCard[] {
    this.setupDecks();
    const characters: CharacterCard[] = [];
    for (const slug of slugs) {
      const isRandomPlaceholder = slug === "random";
      let cardFromSet: CharacterCard | undefined;
      if(isRandomPlaceholder)
      {
        // Use a valid in-set template while the mulligan is pending. The
        // template must also have an eternal card available in this setup.
        cardFromSet = this._decks.character._set.cards.find((candidate) =>
          candidate.slug === "b2-eden" &&
          (!candidate.eternalCard || this._decks.eternal._set.cards.some((eternal) => eternal.slug === candidate.eternalCard))
        ) ?? this._decks.character._set.cards.find((candidate) =>
          !candidate.eternalCard || this._decks.eternal._set.cards.some((eternal) => eternal.slug === candidate.eternalCard)
        );
        if (!cardFromSet)
          throw new GameError("No valid character is available for a random-character placeholder.", toSerializedTranslation("error.behaviorError", {error: "No valid character is available for a random-character placeholder."}));
      }
      else
        cardFromSet = this._decks["character"]._set.cards.find(c => c.slug === slug);
      if(!cardFromSet)
        throw new GameError(`Card with slug ${slug} not found in deck.`, toSerializedTranslation("error.cardWithSlugNotFoundInDeck", {slug: slug}));
      const card = this.copyCard(cardFromSet) as CharacterCard;
      if (card) {
        if (!isRandomPlaceholder)
          this.addBottomPosition("character", card);
        if(card.eternalCard !== null)
        {
          const eternalCardFromSet = this._decks["eternal"]._set.cards.find(c => c.slug === card.eternalCard) as ItemCard;
          if (!eternalCardFromSet)
            throw new GameError("No eternal card with slug " + card.eternalCard + " found", toSerializedTranslation("error.noEternalCardWithSlug", {card: card.eternalCard}));
          const eternalCard = this.copyCard(eternalCardFromSet) as ItemCard;
          this.addBottomPosition("eternal", eternalCard);
        }
        characters.push(card);
      }
    }
    return characters;
  }

  /**
   * Draws random character cards and assigns them to players.
   */
  assignRandomCharacterToPlayers(): void {
    this.setupDecks();
    const characterDeck = this.decks["character"];
    if (!characterDeck) {
      throw new GameError("No character deck found", toSerializedTranslation("error.behaviorError", {error: "No character deck found"}));
    }
    
    const characters: CharacterCard[] = characterDeck.drawSeveral(
      this.game.players.length
    );
    this.assignCharactersToPlayers(characters);
  }

  /**
   * Assigns provided character cards (and matching eternals) to players.
   */
  assignCharactersToPlayers(characters: CharacterCard[]): void {
    const characterDeck = this.decks["character"];
    if (!characterDeck) {
      throw new GameError("No character deck found", toSerializedTranslation("error.behaviorError", {error: "No character deck found"}));
    }
    if (characters.length !== this.game.players.length) {
      throw new GameError("Number of characters does not match number of players", toSerializedTranslation("error.numberOfCharaNEQnbPlayers"));
    }
    this.game.players.forEach((player, index) => {
      const character = characters[index]!;
      this.setCharacter(player, character);
      const eternalDeck = this.decks["eternal"];
      if (!eternalDeck) {
        throw new GameError("No eternal deck found", toSerializedTranslation("error.behaviorError", {error: "No eternal deck found"}));
      }
      if (character.eternalCard) {
        const cardName = character.eternalCard;
        const card = eternalDeck.getCard((card: Card) =>
          isSameSlug(cardName, card)
        );
        if (!card) {
          eternalDeck?.cards.forEach((card) => {
            console.log("Available eternal card:", card.slug);
          });
          throw new GameError("No eternal card with slug " + cardName + " found", toSerializedTranslation("error.noEternalCardWithSlug", {card: cardName}));
        }
        if (card.slug !== cardName) {
          throw new GameError(
            "Eternal card slug mismatch: expected " +
            cardName +
            ", got " +
            card.slug,
            toSerializedTranslation("error.eternalCardSlugMismatch", {expected: cardName, actual: card.slug})
          );
        }
        this.addInPlay(player, card);
        player.startingItem = card as ItemCard;
      }
    });
  }

  private rebuildCardMapping(): void {
    this._cardMapping.clear();
    this._nextCardGlobalId = 0;
      Object.values(this.decks).forEach((deck) => deck.cards.forEach((card: Card): void => this.registerCard(card)));
  }

  /**
   * Draws and initializes the three bonus soul cards.
   */
  initializeBonusSouls(): void {
    if(this.decks["bsoul"]._order!.length !== 0 && this.game.gameParameters.playWithBonusSouls.value) {
      this._bonusSouls = this.decks["bsoul"]!.drawSeveral(Math.min(3, this.decks["bsoul"]._order!.length));
      const bonusSoulZone = makeZone("bsoul", this);
      for (const soul of this._bonusSouls) {
        soul.zoneMarker.enter(bonusSoulZone);
        soul.cleanup = bSoulEffectParser(soul, this.game);
      }
    }
  }
////////////////////////////////////// Loot card Handler //////////////////////////////////////

  /** Draws loot cards for a player and emits pre/post loot triggers. */
  loot(player: Player, number: number = 1, reason: "lootStep" | "other" = "other"): void {
    this.game.assert.gameOngoing();
    this.game.assert.positiveNumber(number);
    // Refused before a card is drawn: drawn for no player, it would be lost.
    if (!(player instanceof Player))
      throw new GameError("Only a player can loot.", toSerializedTranslation("error.behaviorError", { error: "Only a player can loot." }));

    const n = [number];
    const lootDeck = this.decks["loot"]!;
    this.game.emitGain("on:loot:would", { eventIssuer: player, numberOfCards: n, reason, replacements: [] });
    const toLoot = n[0]!;
    this.game.addAnimation({
      id: this.game.nextAnimationId,
      type: "drawLoot",
      nb: toLoot,
      player: player.id,
    })
    if (toLoot > 0)
      for (let i = 0; i < toLoot; i++) {
        const drawnCard: LootCard = lootDeck.draw()!;
        this.addCardToHand(player, drawnCard);
      }
    this.game.emit("on:loot:after", {
      eventIssuer: player,
      numberOfCards: toLoot,
    });
    this.game.dispatch();
  }

  /**
   * Deals loot cards to a player (setup). Dealing is not looting: no "loot" ability triggers.
   */
  dealLoot(player: Player, number: number): void {
    const lootDeck = this.decks["loot"]!;
    this.game.addAnimation({
      id: this.game.nextAnimationId,
      type: "drawLoot",
      nb: number,
      player: player.id,
    })
    for (let i = 0; i < number; i++)
      this.addCardToHand(player, lootDeck.draw()!);
    this.game.dispatch();
  }

  /** A played loot card put into the loot deck, a hand, play or souls while its effect resolves: it is another card now. */
  movedSincePlayed(card: LootCard): boolean {
    const kind = card.zone.kind;
    return (kind === "deck" && card.zone.holder === this.game.decks.loot) || kind === "hand" || kind === "inplay" || kind === "soul";
  }

  /**
   * Add a card to a player's hand and emit the appropriate event.
   * this.game is the centralized method for all hand additions.
   */
  addCardToHand(player: Player, card: LootCard): void {
    this.ensureEffectsAttached(card);
    card.owner = player;
    player.hand.addToHand(card);
    player.stats.nbLootGained++;

    this.game.dispatch();
    this.game.emit("on:loot:added:after", { eventIssuer: player, card });
    this.game.dispatch();
  }

  /**
   * Remove a card from a player's hand and emit the appropriate event.
   * this.game is the centralized method for all hand removals.
   */
  removeCardFromHand(player: Player, card: LootCard, playIt: boolean=false): void {
    player.hand.removeCard(card, playIt);
    this.game.dispatch();
    this.game.emit("on:loot:removed:after", { eventIssuer: player, card });
    this.game.dispatch();
  }

  /** Removes and returns a specific loot card from issuer hand. */
  getCardFromHand(player: Player, card: LootCard): LootCard {
    this.game.assert.gameOngoing();
    const lootCard = card;
    const position = player.hand.cards.indexOf(lootCard);
    this.game.assert.positiveNumber(position);

    if (position < 0 || position > player.hand.cards.length) {
      throw new GameError("Invalid card position.", toSerializedTranslation("error.invalidCardPosition"));
    }

    this.removeCardFromHand(player, card);
    return card;
  }

  /** Whether an ability (or the death penalty, per reason) can make the player discard a loot card (e.g. Rib of Greed). */
  canBeMadeToDiscardLoot(player: Player, reason: "death" | "effect" | "paiement" | "overload" | "other"): boolean {
    const eventData = { eventIssuer: player, indice: [0], reason };
    this.game.emit("on:loot:discard:before", eventData, false); // a check: no dispatch.
    return eventData.indice[0] !== -1;
  }

  /** Discards one hand card by index to the loot discard pile. 
   * @return true if the discard was successful.
  */
  discardFromHandAtIndex(player: Player, position: number, reason: "death" | "effect" | "paiement" | "overload" | "other"= "other"): boolean {
    this.game.assert.gameOngoing();
    this.game.assert.positiveNumber(position);
    const hand = player.hand;
    const eventData = { eventIssuer: player, indice: [position], reason };
    this.game.emit("on:loot:discard:before", eventData);
    position = eventData.indice[0]!;
    if (position < 0 || position > hand.cards.length - 1) {
      return false;
    }
    
    const discardedCard: LootCard = hand.cards[position]!;
    this.removeCardFromHand(player, discardedCard);
    const lootDeck = this.decks["loot"]!;
    this.game.addAnimation({
      id: this.game.nextAnimationId,
      type: "discardLoot",
      player: player.id,
      card: discardedCard.jsonAPI,
    })
    lootDeck.addDiscardTop(discardedCard);
    this.game.emit("on:loot:discarded", { eventIssuer: player, card: discardedCard });

    return true;
  }
  /** Steals one specific loot card from target player's hand. */
  stealLootCard(player: Player, target: Player, card: LootCard): string {
    this.game.assert.gameOngoing();

    const position = target.hand.cards.indexOf(card);
    this.game.assert.positiveNumber(position);

    if (position < 0 || position > target.hand.cards.length) {
      throw new GameError("Invalid card position.",  toSerializedTranslation("error.invalidCardPosition"));
    }

    this.removeCardFromHand(target, card);
    this.addCardToHand(player, card);

    return `You have stolen the card: ${card.name} from ${target.id}.\n`;
  }

  /**
   * Transfers a loot card from one hand to another.
   */
  giveCard(from: Player, to: Player, card: LootCard): boolean {
    if (!from.hand.cards.includes(card)) {
      return false;
    }
    this.game.addAnimation({
      id: this.game.nextAnimationId,
      type: "transferLoot",
      sender: from.id,
      recipient: to.id,
    });

    this.removeCardFromHand(from, card);
    this.addCardToHand(to, card);
    return true;
  }

  /** The loot card becomes a monster on top of the slot of `slot`: returns that monster. */
  ambush(slot: MonsterCard, loot: LootCard): Monster | undefined {
    // A card can show in two slots (Ballos back in play while its dead copy's death finishes): the coverable one is meant.
    const index = this.game.encounters.flushableIndexOf(slot);
    if(!slot || !(slot instanceof MonsterCard) || this.game.encounters.coverableSlots.includes(slot) === false || index === -1)
        throw new GameError("No target monster for ambushEffect", toSerializedTranslation("error.behaviorError", { error: "No target monster for ambushEffect"}));
    // parse a copy of the loot card as a monster card and add it to the encounter slot.
    const monsterCard = { ...loot.json, type: CardType.Monster, subtype: MonsterCardSubtype.BasicMonster } as MonsterCardType;
    const monsterTMP = createCardFromJson(this.decks.monster._set.length, this.allocateCardGlobalId(), monsterCard) as MonsterCard;
    const monster = this.copyCard(monsterTMP) as MonsterCard;
    this.game.decks.monster.addTopPosition(monster);
    const slotIndex = this.game.encounters.drawAndGetSlot(index);
    monster.standsFor = loot; // when the monster leaves its slot (killed, discarded...), the loot card goes to the loot discard.
    monster.afterEffect = "discard"; // killed, it is discarded like any monster (redirected to the loot card).
    return this.game.encounters.monsterIn(slotIndex);
  }

  handleLootCardEffectResolution(elem: LootCardEffect): void {
    try {
      if(elem.card.isIn("discard", this.decks.loot))
        return;
      if(elem.card.afterEffect === "discard")
      {
        this.discard(elem.card);
      }
      if(elem.card.afterEffect === "addInPlay")
      {
        if(!(elem.card.owner instanceof Player))
          throw new GameError("Trinket can only be owned by a player", toSerializedTranslation("error.trinketOwnerByPlayer"));
        this.addInPlay(elem.card.owner, elem.card);
      }
      if(elem.card.afterEffect === "discardNextTime")
        elem.card.afterEffect = "discard";
    } finally {
      elem.leaveStack(); // put nowhere ("nothing": its effect moves it, or a copy), it is no longer on the stack
    }
  }

  /**
   * Returns all player hands paired with their owner.
   */
  allHands(): { player: Player; hand: Hand }[] {
    return this.game.players.map((player) => ({ player, hand: player.hand }));
  }

  /** Replaces a player's hand and returns the previous one. */
  setHand(player: Player, hand: Hand): Hand {
    return player.setHand(hand);
  }
  
////////////////////////////////////// Soul Handler //////////////////////////////////////

  /**
   * Gives a soul card to a player.
   * @param given the soul is given or stolen, not gained (see OnSoulGainedOrRemovedData.given).
   */
  addSoul(player: Player, soulCard: Card, given: boolean = false): void {
    // Souls are never eternal here; the card gets its Eternal back when it stops being a soul (removeSoul).
    soulCard.eternalOutsideSoul ??= soulCard.eternal;
    soulCard.setEternal(false);
    const eventData: OnSoulGainedOrRemovedData = { eventIssuer: player, soul: soulCard, given };
    this.game.emit("on:soul:gained:before", eventData);
    if(eventData.soul === null) {
      soulCard.restoreEternalOutsideSoul();
      // A prevented bonus soul stays available; any other prevented soul is discarded instead of leaving the game.
      if (eventData.prevented && !(soulCard instanceof BsoulCard))
        this.discard(soulCard);
      return;
    }
    if (soulCard instanceof BsoulCard && soulCard.granted === false)
    {
      soulCard.granted = true;
      this.game.addAnimation({
        id: this.game.nextAnimationId,
        type: "obtainBonusSoul",
        card: soulCard.jsonAPI,
        player: player.id,
      });
    }
    player.addSoul(soulCard);
    this.game.emit("on:soul:gained", eventData);
    this.game.dispatch();
  }

  /**
   * Transfers a soul card from a target player to another player.
   */
  stealSoul(player: Player, target: Player, soul: Card): void {
    if (!target.targetableSouls.includes(soul)) {
      throw new GameError("Target player does not have the specified soul.", toSerializedTranslation("error.targetPlayerDoesNotHaveSoul"));
    }
    this.removeSoul(target, soul);
    this.addSoul(player, soul, true); // stealing is the target giving it
  }
  /** Removes a soul card from player and runs cleanup triggers. */
  removeSoul(player: Player, card: Card): boolean {
    const result = player.removeSoul(card);
    if(result)
      {
        card.restoreEternalOutsideSoul();
        card.cleanup();
        this.game.emit("on:soul:removed", { eventIssuer: player, soul: card });
      }
    return result;
  }

////////////////////////////////////// Card Effect Manipulation //////////////////////////////////////

  attachFlipEffectsToCard(card: Card): void {
    if(card.flipData === undefined)
      throw new GameError("attachFlipEffectsToCard should only be called on cards with flip data.", toSerializedTranslation("error.behaviorError", {error: "attachFlipEffectsToCard should only be called on cards with flip data."}));
    // A copy of another card has that card's abilities and stats in place of its own sides (rules, Copying): flipping
    // it changes neither, and its own sides come back when the copy ends.
    if(card.isCopyOfAnotherCard)
      return;

    if(card.flipData.rewards !== undefined)
    {
      const originalRewards = card.json.rewards;
      const flippedRewards = card.flipData.rewards;
      card.addFlipEffect(() => {
          card.json.rewards = card.flipped ? flippedRewards : originalRewards;
      });
    }
    if(card.flipData.stats !== undefined && card.json.stats !== undefined) // Entity changes stats.
      {
        const originalStats = card.json.stats;
        const flippedStats = card.flipData.stats;
        const differenceHP = (flippedStats.healthPoints ?? 0) - (originalStats.healthPoints ?? 0); 
        const differenceAttack = (flippedStats.attackPoints ?? 0) - (originalStats.attackPoints ?? 0);
        const differenceEvasion = (flippedStats.evasionPoints ?? 0) - (originalStats.evasionPoints ?? 0);
        if((flippedStats.evasionPoints === undefined) !== (originalStats.evasionPoints === undefined))
          throw new GameError("Cards adding or removing evasion as a stat not supported.", toSerializedTranslation("error.behaviorError", {error: "Cards adding or removing evasion as a stat not supported."}));

        card.addFlipEffect(() => {
          if(!card.flipped)
          {
            this.game.entityHandler.addHealth(card.owner, -differenceHP, "flip");
            this.game.entityHandler.addAttack(card.owner, -differenceAttack, "flip");
            if(flippedStats.evasionPoints !== undefined && card.owner instanceof Monster)
              this.game.entityHandler.addDC(card.owner, -differenceEvasion, "flip"); 
          }
            else
            {
              this.game.entityHandler.addHealth(card.owner, differenceHP, "flip");
              this.game.entityHandler.addAttack(card.owner, differenceAttack, "flip");
              if(flippedStats.evasionPoints !== undefined && card.owner instanceof Monster)
                this.game.entityHandler.addDC(card.owner, differenceEvasion, "flip");
            }
        });
      }
      else if(card.flipData.stats !== undefined || card.json.stats !== undefined)// create animated entity.
      {
        const frontStats = card.json.stats;
        card.addFlipEffect(() => {
          if(!card.flipped)
          {
            card.json.stats = frontStats; // e.g. Anima Sola: no stats once The Revenant flips back
          }
          else
          {
            card.json.stats = card.flipData!.stats!;
          }
        });
      }
    const originalEffects = card.json.effectOutcome || [];
    const newEffects = card.flipData!.effectOutcome;
    const flipData = card.flipData;
    // The card may already be flipped (e.g. it becomes a copy of itself while flipped): its current text is then
    // the back's, and the other side is the front.
    const currentEffects = card.effectOutcomes;
    card.flipData = undefined; // to avoid confusion, as the json is not updated on flip after initialization.
    card.swapEffectInterfaces();
    card.effectOutcomes = card.flipped ? originalEffects : newEffects;
    this.attachEffectsToCard(card);
    card.effectOutcomes = currentEffects;
    card.flipData = flipData;
    card.swapEffectInterfaces();
    card.addFlipEffect(() => {
      card.effectOutcomes = card.flipped ? newEffects : originalEffects;
      // It stays in play: a copy it is (e.g. Magic Marker's) goes on, and so does a loss of all its abilities.
      card.unsubscribeOwnAbilities();
      card.swapSidesEffectInterfaces();
      card.resubscribe(() => card.owner!); // flipping isn't entering play
    });
  }

  /**
   * Parses and attaches all effects from a card's effect outcomes.
   * @param card - The card to attach effects to
   * @param attachFlip - Whether to attach flip effects. Set to false only by parsing flipped cards.
   * @param strict - Throw when a passive ability can't be parsed, instead of skipping it (custom set validation).
   */
  attachEffectsToCard(card: Card, force: boolean = false, strict: boolean = false): void {
    if (!force && this._effectsAttached.has(card))
      return;
    const flipped = card.flipped;
    // Events that become an item: other abilities belong to the item, not to the event.
    const becomesItem = card instanceof MonsterCard && card.isEvent && card.effectOutcomes.some(o => o.includes("becomes an item"));
    for (let idx = 0; idx < card.effectOutcomes.length; idx++) {
      let outcome = card.effectOutcomes[idx]!;
      if (becomesItem && !outcome.includes("becomes an item"))
        continue;
      if(card.subtype === "curse" && !outcome.startsWith("[Curse]") && idx === 0)
        outcome = "[Curse] " + outcome;
      const effectType = this.getEffectTypeFromOutcome(outcome, card);
      // "cost: effect" (rules, Costs): a $ ability, or a ↷ ability whose first line is a cost (not a roll's results).
      const tag = /^\[(paid|tap) effect\]\s*/i.exec(outcome);
      const s2 = tag ? outcome.substring(tag[0].length).trim() : outcome;
      const tapWithCost = tag?.[1]!.toLowerCase() === "tap" && s2.split("\n")[0]!.trim().endsWith(":");
      if (effectType === "paid" || tapWithCost) {
        const idxSplit = s2.indexOf(":");

        if (idxSplit === -1) {
          throw new GameError(
            `Invalid paid effect format (missing ':'): ${outcome}`,
            toSerializedTranslation("error.parsingError", {error: `Invalid paid effect format (missing ':'): ${outcome}`})
          );
        }

        const paymentString = s2.substring(0, idxSplit).trim();
        const effectString = s2.substring(idxSplit + 1).trim();

        const paymentParsed = effectParser(paymentString, this.game);
        const effectParsed = effectParser(effectString, this.game);

        // Loot cards with a cost to play are written as paid effects, but they are played as their active effect.
        const isPlayableLoot = card instanceof LootCard && card.trinket === false;
        const effect: Effect = new Effect(
          outcome,
          isPlayableLoot ? "active" : effectType,
          card,
          effectParsed.effectFunction,
          effectParsed.targetSelectors,
          card.getEffectRange(idx),
          paymentParsed.effectFunction,
          paymentParsed.targetSelectors,
        );
        card.addEffect(effect);
      } else if(effectType === "active") {
        // Regular effects (passive/active)
        const parsed = effectParser(outcome, this.game, card instanceof MonsterCard);
        const effect: Effect = new Effect(
          outcome,
          effectType,
          card,
          parsed.effectFunction,
          parsed.targetSelectors,
          card.getEffectRange(idx),
        );
        card.addEffect(effect);
      }
      else
      {
        const parsed = syncEffectParser(outcome, this.game);
        if(parsed === null)
        {
          if (strict)
            throw new GameError(`Could not parse effect: "${outcome}"`, toSerializedTranslation("error.parsingError", {error: `Could not parse effect: "${outcome}"`}));
          console.log(`Effect parsing failed for card ${card.name} (slug: ${card.slug}) with outcome: ${outcome}`);
          return;
        }
        const effect: Effect = new PassiveEffect(
          outcome,
          effectType,
          card,
          parsed.effectFunction,
          parsed.targetSelectors,
          card.getEffectRange(idx),
        );
        card.addEffect(effect);
      }
    }
    
    if(card.flipData !== undefined)
      this.attachFlipEffectsToCard(card);

    this._effectsAttached.add(card);
  }

  /** Attach a card's effects once, at the point where it becomes usable. */
  ensureEffectsAttached(card: Card): void {
    // Bonus souls use their own event-listener parser and must never be sent
    // through the ordinary card effect parser.
    if (card instanceof BsoulCard)
      return;
    if (!this._effectsAttached.has(card))
      this.attachEffectsToCard(card);
  }

  /**
   * Single entry point to put a character in play for a player (game start or replacement).
   * Cleans up the previous character, if any, and emits "on:character:set".
   * Character souls are not "gained": they only change the soul count.
   */
  setCharacter(player: Player, character: CharacterCard): void {
    const previousCharacter = player.hasCharacter ? player.character : null;
    const oldMax = player.healthPoints;
    const oldCurrent = player.currentHealthPoints;
    this.ensureEffectsAttached(character);
    // Add the new character before cleaning the old one, so health never drops to 0 in between.
    character.onAddInPlay(() => player);
    previousCharacter?.cleanup();
    player.character = character;
    if (previousCharacter !== null && oldCurrent > 0) {
      // Marked damage stays with the player (rules, Damage); if the max HP is lower, empty HP are lost first.
      const newMax = player.healthPoints;
      player.setCurrentHealthPoints(newMax >= oldMax ? newMax - (oldMax - oldCurrent) : Math.min(oldCurrent, newMax));
    }
    this.game.emit("on:character:set", { eventIssuer: player, previousCharacter });
    this.game.dispatch();
  }

  async replaceCharacter(player: Player, newCharacter: CharacterCard, triggerFindNewEternalIfUndefined: boolean = true): Promise<void> {
    // Remove the starting item, if the player still has it (eternal, so we cannot use removeInPlay()). The character is handled by setCharacter().
    const oldStartingItem = player.startingItem;
    player.startingItem = undefined;
    this.setCharacter(player, this.copyCard(newCharacter) as CharacterCard);
    if(oldStartingItem !== undefined && player.inPlay.includes(oldStartingItem))
    {
      player.removeInPlay(oldStartingItem);
      oldStartingItem.cleanup();
      // It goes outside the game, like starting items not in play (rules, Outside the Game). Starting items are
      // copies made at setup (canBeDiscarded is false), so that flag must not decide it: the item would vanish.
      this.putOutsideGame(oldStartingItem);
    }

    const newStartingItemSlug = newCharacter.eternalCard;
    const eternalTemplate = newStartingItemSlug === null
      ? undefined
      : this._decks.eternal._set.cards.find((card) => card.slug === newStartingItemSlug);
    const newStartingItem = eternalTemplate === undefined
      ? undefined
      : this.copyCard(eternalTemplate) as ItemCard;

    if(newStartingItem === undefined)
    {
      if(triggerFindNewEternalIfUndefined)
        await selectEternalAmongX(this.game, 3)(new EffectData(newCharacter, () => player, []));
    }
    else{
      newStartingItem.onAddInPlay(() => player);
      player.addInPlay(newStartingItem, true);
      player.startingItem = newStartingItem;
    }
  }

  /**
   * Returns a reference to the copied card.
   * Use removeGainedAbilities(copied) to remove a single copy before the gainer leaves play.
   * @param issuer 
   * @param gainer 
   * @param toCopy 
   * @returns 
   */
  // lasting: the gain is a continuous effect of a resolved ability (Glitch, till end of turn): it is kept when the
  // gainer changes control, and its abilities move to the new controller. Otherwise (a static ability such as Golden
  // Trinket's) the gaining ability itself is subscribed again for the new controller, so the gain is made again.
  /**
   * @param counters the copy's counters, when it is the same gain made again (Golden Trinket changing control): it
   * doesn't start with its counters ("starts at level X") again.
   */
  gainAbilities(issuer: Player, gainer: ItemCard, toCopy: ItemCard, lasting: boolean = false, counters?: Map<CounterType, number>): ItemCard {
    // Implementation for gaining abilities
    if(gainer.tags.copiedCards === undefined)
        gainer.tags.copiedCards = [];
    // Stats gained from copies: the last gained copy still present wins; the gainer's own stats come back once all are removed.
    if(gainer.tags.gainedStats === undefined)
        gainer.tags.gainedStats = [];
    const gainedStats = gainer.tags.gainedStats as { toCopy: ItemCard, stats: NonNullable<ItemCard["json"]["stats"]> }[];
    if(toCopy.json.stats !== undefined) {
      if(gainedStats.length === 0)
        gainer.tags.statsBeforeGain = gainer.json.stats;
      gainedStats.push({ toCopy, stats: toCopy.json.stats });
      gainer.json.stats = toCopy.json.stats;
    }
    // console.log("Gaining abilities from ", toCopy.name, " to ", gainer.name);
    const copiedSelector: TargetsSelector = {
        description: toSerializedTranslation("selector.cardGranted"),
        selector: (player: Player) => ((gainer.tags.copiedCards as ItemCard[]).filter((c) => c.activeEffectList.length > 0)),
        min: 1,
        max: 1,
    };
    // Create an active effect selecting one of the copied cards and one of its effects.
    if(!(gainer.hasTapEffect()))
    {
      gainer.canBeActivated = true;
      // The next free text box: its own may hold paid abilities (e.g. Is You become Bag of Crafting as Glitch's trigger resolves).
      const box = Math.max(-1, ...gainer.activeEffectList.map(e => e.visualEffectBox.endIndex)) + 1;
        const grantedAbility = new Effect("Choose a card to use its effect.",
            "active",
            gainer,
            async (effectData: EffectData) => {
              const effectIssuer = effectData.issuer;
                if(effectIssuer instanceof Player === false)
                    throw new GameError("Effect issuer must be a player.", toSerializedTranslation("error.effectIssuerMustBePlayer"));
                const card = effectData.next;
                if(!(card instanceof ItemCard)) {
                    throw new GameError("gainAbilitiesUntilEffect target must be an ItemCard.", toSerializedTranslation("error.behaviorError", {error: "gainAbilitiesUntilEffect target must be an ItemCard."}));
                }
                card.owner = effectIssuer;
                const effectsWithValidTargets = card.activeEffectList.filter(e => {
                    if(TargetBuilder.validTargetExists(this.game, effectIssuer, card, e.index, e.visualEffectBox.startIndex) !== true) return false;
                    // A ↷ ability may have a cost too ("[Tap Effect] Discard 2 loot cards: …").
                    return TargetBuilder.verifyPaiementCanBeMade(this.game, effectIssuer, card, e.description) === true;
                });
                if(effectsWithValidTargets.length === 0)
                    return false;
                const effect = (await effectData.selectAndRecord(this.game, effectIssuer, 1, 1, effectsWithValidTargets.map(e => {return {...(e), card: card}}), toSerializedTranslation("pending.effect"), effectData.serializedCardAndBox, true)).selected[0]!;
                const effectType = effect?.index;
                if(effectType === undefined) {
                    throw new GameError(`Selected effect "${effect.description}" not found on the card ${card.name}.`, toSerializedTranslation("error.behaviorError", {error: `Selected effect "${effect.description}" not found on the card ${card.name}.`}));
                }
                const { effectId, choice } = card.getEffectIdAndChooseOneChoiceFromSeparatorId(effect.visualEffectBox.startIndex);

                let partialChoices: any[] = [];
                if(choice !== undefined) {
                  partialChoices = [...choice.map(c=>{return {type: "chooseOne" as const, payload: c}})];
                }
                // The cards granted before the chosen ability is activated: its cost can move this card ("Give another
                // non-eternal item you control to another player": this one), which grants it new copies.
                const grantedBefore = [...copiedSelector.selector(issuer, gainer) as ItemCard[]];
                const targets =  await TargetBuilder.buildTargetsOnResolve(this.game, effectIssuer, card, effectId, partialChoices);
                card.recharge();
                const effectOnStack = await card.tryActivateEffect(targets, effectId);
                this.game.addToStack(effectOnStack);

                // triger all tap effects.
                if(effect.index === "tap")
                  for(const activeItem of copiedSelector.selector(issuer, gainer) as ItemCard[])
                    if(card !== activeItem && grantedBefore.includes(activeItem) && activeItem.hasTapEffect() && TargetBuilder.validTargetExists(this.game, effectIssuer, activeItem, "tap") === true
                      && TargetBuilder.verifyPaiementCanBeMade(this.game, effectIssuer, activeItem, activeItem.activeEffectList.find(e => e.index === "tap")?.description ?? "") === true)
                    {
                      const targets =  await TargetBuilder.buildTargetsOnResolve(this.game, effectIssuer, activeItem, effectId);
                      activeItem.recharge();
                      // Paid and used by who activates this, as the chosen card's (its copy's owner may be whoever had
                      // this when it was granted: their items paid the cost, or the cost was refused).
                      const effectOnStack = await activeItem.tryActivateEffect(targets, effectId, undefined, effectIssuer);
                      this.game.addToStack(effectOnStack);
                    }
                return true;
            }
        ,[copiedSelector], [{startIndex: box, endIndex: box, description: "Choose a card to use its effect."}]
    );
        // The chosen card only models "this has the abilities of that card": it is not a target, so the ability
        // doesn't fizzle if the card is no longer granted when it resolves (it was checked on activation).
        grantedAbility.checksTargetsOnResolve = false;
        gainer.addEffect(grantedAbility);
    }
    const copied = this.copyCard(toCopy, issuer) as ItemCard;
    // The abilities the item has now, not its printed ones: e.g. a loot card that became an item (Pills: "This becomes
    // an item with ..."), or a number changed till end of turn (Magic Marker).
    if (JSON.stringify(copied.effectOutcomes) !== JSON.stringify(toCopy.effectOutcomes)) {
      copied.resetEffects();
      copied.effectOutcomes = [...toCopy.effectOutcomes];
      if (toCopy instanceof LootCard && copied instanceof LootCard)
        copied.trinket = toCopy.trinket;
      this.attachEffectsToCard(copied, true);
    }
    copied.parentCard = gainer.slug;
    copied.setEternal(gainer.eternal);
    copied.tags.copiedFrom = toCopy;
    copied.tags.grantedTo = gainer; // "this" in its abilities is the gainer (e.g. Friendly Ball's "under this")
    if (counters !== undefined) {
      copied.startingCountersGiven = true;
      for (const [counterType, value] of counters)
        copied.counters.addToCounter(value - copied.counters.value(counterType), counterType);
    }
    gainer.tags.copiedCards.push(copied);
    copied.resubscribe(() => issuer); // gaining abilities isn't entering play
    gainer.entity = copied.entity;
    for (const counterType of copied.counters.counterOwned) {
      gainer.counters.addToCounter(copied.counters.value(counterType), counterType);
    }
    const offCopiedCounterChange = this.game.emitter.on("on:counter:modified", ({ receiver, counterName, newValue, previousValue }) => {
      if (receiver !== copied) return;
      this.addToCounter(issuer, gainer, counterName, newValue - previousValue);
    });
    let removed = false;
    const teardown = (): void => {
      if (removed) return;
      removed = true;
      offCopiedCounterChange();
      for (const counterType of copied.counters.counterOwned) {
        this.addToCounter(issuer, gainer, counterType, -copied.counters.value(counterType));
      }
      if (gainer.entity === copied.entity) gainer.entity = undefined;
      // parentCard is nulled so the copy's own cleaner doesn't destroy the gainer.
      copied.parentCard = null;
      copied.cleanup();
      // Kept for a change of control under way (an attackable item's entity): it ends with the gain.
      const pending = copied.tags.controlChangeCleanup as (() => void) | undefined;
      if (pending !== undefined) { delete copied.tags.controlChangeCleanup; pending(); }
      copied.parentCard = gainer.slug;
      gainer.tags.copiedCards = (gainer.tags.copiedCards as ItemCard[]).filter(c => c !== copied);
      const statsIdx = gainedStats.findIndex(e => e.toCopy === toCopy);
      if (statsIdx >= 0) {
        gainedStats.splice(statsIdx, 1);
        const stats = gainedStats.length > 0 ? gainedStats[gainedStats.length - 1]!.stats : gainer.tags.statsBeforeGain;
        if (stats === undefined) delete gainer.json.stats;
        else gainer.json.stats = stats;
      }
    };
    // A lasting gain survives a change of control (rules, continuous effects: it lasts till its own end point);
    // removeInPlay/addInPlay move its abilities to the new controller. Leaving play ends it.
    copied.tags.lastingGain = lasting;
    if (lasting) gainer.pushCopyCleaner(teardown);
    else gainer.cleaners.push(teardown);
    copied.tags.removeGainedAbilities = (): void => {
      teardown();
      const idx = gainer.cleaners.indexOf(teardown);
      if (idx < 0) return;
      // Cleaners before the last becomesCopyOf restore point are addressed by index: keep their positions.
      const lastRestoreIdx = gainer.tags.lastCopiedRestoreOriginalStateIndex as number | undefined;
      if (lastRestoreIdx === undefined || idx > lastRestoreIdx) gainer.cleaners.splice(idx, 1);
      else gainer.cleaners[idx] = () => {};
    };
    
    // Kept when a lasting copy's abilities move to another controller (unsubscribeAbilities), like the teardown above.
    const destroyGainer = (): void => {
        if(copied.parentCard === gainer.slug)
          this.game.cardHandler.destroyCardsOrSouls([gainer]);
    };
    if (lasting) copied.pushCopyCleaner(destroyGainer);
    else copied.cleaners.push(destroyGainer);
    return copied;
  }

  /**
   * Removes one copy created by gainAbilities: cleans the copy and the gainer-side state (counters, listeners, stats).
   */
  removeGainedAbilities(copied: ItemCard): void {
    (copied.tags.removeGainedAbilities as (() => void) | undefined)?.();
  }

  /**
   * Creates a copy of a card by reconstructing it from its JSON definition.
   * The copy is built from scratch with all effects parsed and attached.
   * @param card - The card to copy
   * @returns A new card instance with the same properties and effects
   */
  copyCard(card: Card, owner: Player | null = null): Card {
    const json = card.json;

    // Create the appropriate card type using the helper function
    this.decks[card.type]._set.addCard(json, this.allocateCardGlobalId());
    const copiedCard = this.decks[card.type]._set.get(this.decks[card.type]._set.length - 1);
    // Parse and attach effects to the copied card
    this.attachEffectsToCard(copiedCard);
    this.registerCard(copiedCard);
    if(owner) {
      copiedCard.owner = owner;
    }
    copiedCard.canBeDiscarded = false;
    return copiedCard;
  }

  private allocateCardGlobalId(): number {
    return this._nextCardGlobalId++;
  }
}