import {
  ItemCard,
  MonsterCard
} from "@/models/cards";
import type { LootCard } from "@/models/cards";
import { Player } from "@/models/entities/player";
import { Game } from "@/models/game";
import { GameError } from "@/models/GameError";
import { TargetBuilder } from "@/models/targetBuilder";
// import type { DetailedState, IdentifierType, InPlayCard, InPlayMeCard, PendingSelection } from "@/shared/api";
import * as api from "@/shared/api";
import { toSerializedTranslation } from "@/utils/translation";
import { getMainTitle } from "./gameStats";
import { apiBox } from "@/utils/apiBox";

/** A temporary effect as the state sends it (the engine's box has the ability's text). */
const temporaryEffectJson = (t: api.TemporaryEffect): api.TemporaryEffect => ({ ...t, visualEffectBox: apiBox(t.visualEffectBox) });

export class GameStateSerializer {
  /**
   * The share of states checked against the API's schema (a mismatch is logged): all of them in tests (bun test), 1% on
   * the server (FOS_VALIDATE_STATE=rate to change it): checking was most of the time spent building a state, for each
   * player at each update. The state is sent as built: the fuzz makes sure it is plain data with nothing the schema
   * doesn't have (customSetFuzz.ts, beyondSchema), and checks it itself.
   */
  static validateRate = process.env.FOS_VALIDATE_STATE !== undefined ? Number(process.env.FOS_VALIDATE_STATE)
    : process.env.NODE_ENV === "test" ? 1 : 0.01;
  /**
   * A state that doesn't match the schema: a bug, reported once per game (the server's room manager saves the game's
   * logs and a bug report); with no reporter, logged as an error (the fuzz reports it).
   */
  static onSchemaMismatch: ((game: Game, issues: string) => void) | undefined;
  private static readonly _reported = new WeakSet<Game>();

  private game: Game;

  constructor(game: Game) {
    this.game = game;
  }

  /**
   * A capability check that answers even when it throws (a custom card's ability can be one the engine can't check):
   * a throw here would stop the state update of every player, and the action that caused it. The card just can't be
   * used now; an engine error is logged, a refusal is the answer.
   */
  private answer(check: () => api.Capability, what: string): api.Capability {
    try {
      return check();
    } catch (error) {
      if (error instanceof GameError) return error.translation ?? toSerializedTranslation("capability.cannotActivate");
      console.error(`Could not check whether ${what} can be used:`, error);
      return toSerializedTranslation("capability.cannotActivate");
    }
  }
  /**
   * Computes the detailed state of the game for a specific player.
   * @param player for whom the state is computed
   * @returns complete state of the game.
   */
  public detailedStateJSON(player: Player): api.DetailedState {
    // Rotate the array until the player is at the front
    const players = [...this.game.players];
    const playerIndex = players.findIndex(p => p.id === player.id);
    for (let i = 0; i < playerIndex; i++) {
      players.push(players.shift()!);
    }
    
    const otherPlayers = players.slice(1);
    const state: api.DetailedState = {
      me: this.serializedMePlayer(player),
      players: this.serializedOtherPlayers(player, otherPlayers),
      monsters: this.serializeEncounter(player),
      ...(this.serializedRoom(player)),
      bonusSouls: this.game.bonusSouls !== undefined ? this.game.bonusSouls.map((c) => c.bonusSoulJsonAPI) : undefined,
      loot: this.serializeLootDeck(player),
      treasure: this.serializeShop(player),
      turn: this.game.currentPlayer.id,
      round: this.game.gameParameters.timer.value > 0 ? this.game.gameParameters.timer.value + 1 - this.game.turnHandler.round : this.game.turnHandler.round,
      history: this.game.history,
      stack: this.game.stack.elements.map((el) => el.json).toReversed(),
      animations: player.animations(true),
      lastStackElementTimeStamp: this.game.assert.lastTimedAction,
      pendingSelections: Array.from(this.game.pendingMultipleSelections.values()).map(e => ({
        player: { name: e.playerId, color: players.find(p => p.id === e.playerId)!.color },
        reason: e.reason,
        description: e.description,
        requestId: e.requestId,
      })),
    };
    // Math.random, not the game's: a check must not change the game (its draws are replayed).
    if (GameStateSerializer.validateRate >= 1 || (GameStateSerializer.validateRate > 0 && Math.random() < GameStateSerializer.validateRate)) {
      const checked = api.detailedStateSchema.safeParse(state);
      if (!checked.success) {
        const issues = checked.error.issues.slice(0, 5).map(i => `${i.path.join(".")}: ${i.message}`).join("; ");
        console.error(`State schema mismatch for ${player.id}: ${issues}`);
        if (!GameStateSerializer._reported.has(this.game)) {
          GameStateSerializer._reported.add(this.game);
          try { GameStateSerializer.onSchemaMismatch?.(this.game, issues); }
          catch (error) { console.error("State schema mismatch report failed:", error); }
        }
      }
    }
    return state;
  }
  /**
   * Computes the serialized state of a specific player, including their hand, in-play cards, capabilities, and pending selection.
   * @param player 
   * @returns 
   */
  private serializedMePlayer(player: Player): api.PlayerMe {
    return {
      name: player.id,
      color: player.color,
      team: player.team,
      ...(this.game._playersWithRandomCharacter.includes(player) ? {} : {character: this.serializeMeCharacter(player, player.character)}),
      handSize: player.hand.cards.length,
      souls: player.totalSouls,
      soulCards: player.souls.map((c) => c.jsonAPI),
      coins: player.coins,
      attackRequirements: player.requirementListJSON(this.game),
      remainingLootPlay: player.remainingLootPlay,
      isEngagedInPurchase: player.isEngagedInPurchase,
      
      hand: player.hand.cards.map((c) => {return {...(c.jsonAPI), canBePlayed: TargetBuilder.validTargetExists(this.game, player, c, "tap")}})
        .concat(player.hand.freeCards.map(({ card: c, source }) => {
          const canPlay = this.answer(() => this.game.actions.canPlayCard(player, false, c), c.slug);
          return {...(c.jsonAPI), free: source.jsonAPI, canBePlayed: canPlay === true ? TargetBuilder.validTargetExists(this.game, player, c, "tap") : canPlay};
        })),
      inPlay: player.inPlay.map((c) => this.serializedMyInPlayItems(c, player)).concat(player.curses.map((c) => this.serializeCurse(player, c, player))),
      numberOfCardsOverMaxHandSize: Math.max(0, player.hand.cards.length - player.maxHandSize),
      pendingSelection: this.serializedPendingSelection(player.id),
      capabilities: {
        endTurn: this.game.actions.canEndTurn(player, false),
        declareAttack: this.game.actions.canDeclareAttack(player),
        declarePurchase: this.game.actions.canDeclarePurchase(player),
        rollDice: this.game.actions.canRollDice(player),
        buyTreasure: this.game.actions.canPurchase(player),
        useLoot: this.answer(() => this.game.actions.canPlayCard(player), "loot play"),
        resolve: this.game.actions.canResolve(player),
        canSwitchTo: this.game.actions.canSwitchTo(player, player),
        canDonateCoinsTo: toSerializedTranslation("capability.cannotGiveCoinToSelf"),
      }
    };
  }
 /**
  * Serializes the in-play items of a specific player, including their effects and capabilities.
  * @param item 
  * @param owner 
  * @returns 
  */
  public serializedMyInPlayItems(item: ItemCard, owner: Player): api.InPlayMeCard {
    return {
      ...this.serializeOtherInPlay(owner, item, owner),
      // validTargetExists always answers (a throw would stop every state update).
      effects: item.activeEffectList.filter(e => TargetBuilder.validTargetExists(this.game, owner, item, e.index, e.visualEffectBox.startIndex) === true),
    };
  }

  /**
   * Serializes the pending selection for a specific player, if any, including the request ID, options, and selection requirements.
   * @param playerId 
   * @returns 
   */
  public serializedPendingSelection(playerId: string): api.PendingSelection | undefined {
    for (const sel of this.game.pendingMultipleSelections.values()) {
      if (sel.playerId === playerId) {
        return {
          requestId: sel.requestId,
          options: TargetBuilder.convertToSelectionItems(sel.options),
          min: sel.min,
          max: sel.max,
          description: sel.description,
          reason: sel.reason,
          canUseOnBoardSelection: sel.canUseOnBoardSelection,
        };
      }
    }
    return undefined;
  }

  private serializeMeCharacter(
    me: Player,
    character: ItemCard
  ): api.InPlayWithStatsMeCard {

    return {
      ...this.serializedMyInPlayItems(character, me),
      counters: me.countersJson,
      stats: this.serializeEntityStats(me, me),
    };
  }

  private serializeCharacter(
    me: Player,
    character: ItemCard,
    owner: Player
  ): api.InPlayWithStatsCard {

    return {
      ...this.serializeOtherInPlay(me, character, owner),
      stats: this.serializeEntityStats(me, owner),
    };
  }

  private serializeEntityStats(
    me: Player,
    entity: NonNullable<ItemCard["entity"]>,
  ) {
    return {
      healthPoints: entity.currentHealthPoints,
      attackPoints: this.game.entityHandler.getAttack(entity),
      ...(this.game.attackableEntities.includes(entity) ? { evasionPoints: this.game.entityHandler.getDC(entity) }: {}),
      isEngagedInCombat: entity.isEngagedInCombat,
      capabilities: {
        targetable: this.game.actions.canDeclareAttackOnEntity(me, entity, false),
      },
      temporaryEffect: entity.temporaryEffects.map(temporaryEffectJson),
    };
  }

  /**
   * Serializes the state of other players in the game, including the number of cards in their hands, in-play cards, and capabilities.
   * @param me player who will receive the serialized state
   * @param otherPlayers 
   * @returns 
   */
  public serializedOtherPlayers(me: Player, otherPlayers: Player[]): api.Player[] {
    return otherPlayers
        .map((p) => ({
          name: p.id,
          color: p.color,
          team: p.team,
          ...(this.game._playersWithRandomCharacter.includes(p) ? {} : {character: this.serializeCharacter(me, p.character, p)}),
          handSize: p.hand.cards.length,
          hand: p.handRevealed ? p.hand.cards.map((c) => c.jsonAPI) : undefined,
          inPlay: p.inPlay.map((c) => this.serializeOtherInPlay(me, c, p)).concat(p.curses.map((c) => this.serializeCurse(me, c, p))),
          souls: p.totalSouls,
          soulCards: p.souls.map((c) => c.jsonAPI),
          coins: p.coins,
          remainingLootPlay: p.remainingLootPlay,
          isEngagedInPurchase: p.isEngagedInPurchase,
          attackRequirements: p.requirementListJSON(this.game),
          pendingSelection: 
          [this.game.pendingMultipleSelections.values().find(sel => sel.playerId === p.id)].map(e => 
            e === undefined 
            ? undefined
            : {reason: e.reason, description: e.description, requestId: e.requestId}
          )[0]!,
          capabilities: {
            canSwitchTo: this.game.actions.canSwitchTo(me, p),
            canDonateCoinsTo: this.game.gameParameters.allowCoinDonation.value ? true : toSerializedTranslation("capability.forbidenBartering"),
          },
        }));
  }

  /**
   * Serializes in-play items. It exludes the effects list of the item.
   * @param me 
   * @param item 
   * @param owner 
   * @returns 
   */
  public serializeOtherInPlay(me: Player, item: ItemCard, owner: Player): api.InPlayCard {
    // While me may activate owner's items (e.g. Possession), describe the item from my point of view.
    const borrowed = me !== owner && me.canActivateItemsOf(owner) && owner.inPlay.includes(item);
    return {
     ... (item.jsonAPI),
      charged: item.charged || !item.activeEffectList.some(e => e.index === "tap"),
      capabilities: {
        activate: borrowed
          ? this.answer(() => this.game.actions.canActivate(item, owner, me), item.slug)
          : this.answer(() => this.game.actions.canActivate(item, owner), item.slug),
      },
      ...(borrowed ? {
        effects: item.activeEffectList.filter(e => TargetBuilder.validTargetExists(this.game, me, item, e.index, e.visualEffectBox.startIndex) === true),
      } : {}),
      counters: item.counters.json,
      eternal: item.eternal,
      ...(item.entity ? {
        stats: {
          healthPoints: item.entity.currentHealthPoints,
          attackPoints: this.game.entityHandler.getAttack(item.entity),
          evasionPoints: this.game.entityHandler.getDC(item.entity),
          isEngagedInCombat: item.entity.isEngagedInCombat,
          capabilities: {
            targetable: this.game.actions.canDeclareAttackOnEntity(me, item.entity, false),
          },
          temporaryEffect: item.entity.temporaryEffects.map(temporaryEffectJson),
        }
      } : {})
    };
  }

  /**
   * Serializes a curse card in play.
   * @param me 
   * @param curse 
   * @param owner 
   * @returns 
   */
  public serializeCurse(me: Player, curse: MonsterCard, owner: Player): api.InPlayMeCard {
    return {
      ... (curse.jsonAPI),
      charged: true,
      counters: undefined,
      eternal: false,
      // Another player's in-play cards only carry effects the viewer may activate (e.g. Possession), never curses.
      ...(me === owner ? { effects: curse.activeEffectList } : {}),
      capabilities: {
        activate: this.answer(() => this.game.actions.canActivate(curse, owner), curse.slug),
      },
      ...(curse.entity ? {
              stats: {
                healthPoints: curse.entity.currentHealthPoints,
                attackPoints: this.game.entityHandler.getAttack(curse.entity),
                evasionPoints: this.game.entityHandler.getDC(curse.entity),
                isEngagedInCombat: curse.entity.isEngagedInCombat,
                capabilities: {
                  targetable: this.game.actions.canDeclareAttackOnEntity(me, curse.entity, false),
                },
                temporaryEffect: curse.entity.temporaryEffects.map(temporaryEffectJson),
              }
            } : {})
    };
  }
  /**
   * Serializes the state of the shop, including the discard pile, deck size, items in play, and the top deck and shop price.
   * @param player is required to compute their shop price.
   * @returns 
   */
  public serializeShop(player: Player): api.Shop {
    return {
      discard: this.game.decks["treasure"]!.discard.map((c) => c.jsonAPI).toReversed(),
      deckSize: this.game.decks["treasure"]!.cards.length,
      inPlay: this.game.shop.itemsInShop.flatMap((c) => c ? [{ ...c.jsonAPI, price: this.game.shop.shopItemPrice(player) }] : []),
      topDeckPrice: this.game.shop.topTreasurePrice,
      firstCardTreasureDeck: player.canSeeTopOfTreasureDeck && this.game.decks["treasure"]?.cards[0] !== undefined ? this.game.decks["treasure"]?.cards[0]?.jsonAPI : undefined,
    };
  }

  /**
   * @returns Serializes the Loot deck.
   */
  public serializeLootDeck(player: Player): api.LootDeck {
    const topCard = this.game.decks["loot"]?.cards[0];
    return {
      discard: this.game.decks["loot"]!.discard.map((c) => c.jsonAPI).toReversed(),
      deckSize: this.game.decks["loot"]!.cards.length,
      ...(player.canSeeTopOfLootDeck && topCard !== undefined ? { firstCardLootDeck: { ...topCard.jsonAPI, canBePlayed: this.canPlayTopLootCard(player, topCard) } } : {}),
    };
  }

  private canPlayTopLootCard(player: Player, card: LootCard): api.Capability {
    if (!player.canPlayTopOfLootDeck) return toSerializedTranslation("error.cannotPlayTopCardOfLootDeck");
    // The top card hasn't been drawn, so its effects may not be attached yet.
    this.game.cardHandler.ensureEffectsAttached(card);
    const canPlay = this.answer(() => this.game.actions.canPlayCard(player), card.slug);
    return canPlay === true ? TargetBuilder.validTargetExists(this.game, player, card, "tap") : canPlay;
  }

  /**
   * @returns Serializes the Room slots.
   */
  public serializedRoom(player: Player): api.RoomSlot | {} {
  return this.game.rooms ? { room: {
      discard: this.game.decks["room"]!.discard.map((c) => c.jsonAPI).toReversed(),
      deckSize: this.game.decks["room"]!.cards.length,
      inPlay: this.game.rooms!.activeRooms.map((c) => this.serializedMyInPlayItems(c, player)),
      }
    } : {}
  }

  /**
   * Serializes the state of the encounter, including the discard pile, deck size, and monsters in play with their stats and capabilities.
   * @param player 
   * @returns 
   */
  public serializeEncounter(player: Player): api.Encounter {
    return {
        discard: this.game.decks["monster"]!.discard.map((c) => c.jsonAPI).toReversed(),
        deckSize: this.game.decks["monster"]!.cards.length,
        capabilities: {
          targetableDeck: this.game.actions.canDeclareAttackOnEntity(player, "topDeck", false),
        },
        inPlay: this.game.encounters._slots.filter(s => s.length > 0).map((m, index) => (
          { card: m[m.length - 1]!, 
            monster: this.game.encounters.monsterIn(index), 
            covered: this.game.encounters._slots[index]!.slice(0, -1).map(c => c.jsonAPI) })).map((m) => ({

          top: {
            ... (m.card.jsonAPI),
            ...(m.monster ? {
              ...(m.monster.card.counters.json !== undefined ? {counters: m.monster.card.counters.json} : {}),
              stats: {
                healthPoints: m.monster.currentHealthPoints,
                attackPoints: this.game.entityHandler.getAttack(m.monster),
                evasionPoints: this.game.entityHandler.getDC(m.monster),
                isEngagedInCombat: m.monster.isEngagedInCombat,
                capabilities: {
                  targetable: this.game.actions.canDeclareAttackOnEntity(player, m.monster, false),
                },
                temporaryEffect: m.monster.temporaryEffects.map(temporaryEffectJson),
              },
              indomitable: m.card.indomitable,
            } : {})
          },
          covered: m.covered,
        })),
      };
    }

    public serializeEndGame(winnerTeam: api.Team | null): api.GameOverBroadcast {
      const titles = getMainTitle(this.game.players);
      return {
        type: "gameOver",
        data: this.game.players.map((p) => ({
          player: this.serializedOtherPlayers(p, [p])[0]!,
          playerStats: p.stats,
          type: p.team === winnerTeam ? "win" : "lose",
          title: titles[p.id]!,
        })),
      };
    }
}
