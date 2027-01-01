
import {
  Card,
  ItemCard,
  LootCard
} from "@/models/cards";
import {
  stealShopItemRewardEffect,
  targetGetCoinRollEffect,
  targetGetLootRollEffect,
  targetGetTreasureRollEffect
} from "@/models/effects/activeEffect";
import { Animated } from "@/models/entities/animated";
import { Entity, type DamageDealer } from "@/models/entities/entity";
import { Monster } from "@/models/entities/monster";
import { Player } from "@/models/entities/player";
import { Game } from "@/models/game";
import { GameError, refusal, type Refusal } from "@/models/GameError";
import { DamageOnStack, DeathOnStack, DiceRoll } from "@/models/stackElement";
import { EffectData } from "@/models/types/cardTypes";
import { toSerializedTranslation } from "@/utils/translation";
import { AnimatedList } from "../entities/animated";
import { DeathPenaltyValues } from "../handlers/deathHandler";
import type { VisualEffectBox } from "@/shared/api";

/**
 *  Type representing sources of damage - either a card ability or a dice roll
 * */ 
export type CardAndBox = {card: Card, visualEffectBox: VisualEffectBox | undefined}
export type DamageSource = CardAndBox | DiceRoll;

/**
 * EntityHandler is responsible for the entities of a game.
 * It handles:
 *  - entities death
 *  - entities adders (e.g. addAtk, addHealth)
 *  - combats and health
 *  - players and animated registration (monsters registration is handled in encounters)
 */
export class EntityHandler {
  private _game: Game;
  private _players: Player[] = [];
  private _animatedList: AnimatedList = new AnimatedList();
  private _monsterDiedThisTurn: boolean = false;
  private _entitiesInCombat: Entity[] = [];

  constructor(game: Game) {
    this._game = game;
  }

////////////////////////////////////// Getters //////////////////////////////////////
  get game(): Game {
    return this._game;
  }
  /**
   * Returns the list of entities currently engaged in combat. 
   * CAREFULL IT ALSO INCLUDES ANIMATED ENTITIES.
   */
  get entitiesInCombat(): readonly Entity[] {
    return this._entitiesInCombat;
  }
  /**
   * Historically, entities only contains monsters and players.
   */
  get entities(): Entity[] {
    return this.playersAndMonsters.concat(this.animatedList.all);
  }

  get animatedList(): AnimatedList {
    return this._animatedList;
  }

  get attackableEntities(): Entity[] {
    return this.entities.filter(e => e.attackable === true);
  }
    
  get playersWithMostSouls(): Player[] {
    const maxSouls = Math.max(...this.players.map((player) => player.totalSouls));
    return this.players.filter((player) => player.totalSouls === maxSouls);
  }
  /**
   * Computes current monster attack after replacement/modifier effects.
   */
  getAttack(entity: Entity): number {
    const baseStat = [entity.attackPoints];
    if(entity instanceof Monster)
      this.game.emit(
        "on:get:monster:attackPoints",
        {
          eventIssuer: entity,
          stat: baseStat,
        },
        false
      );
    return baseStat[0]!;
  }

  /**
   * Computes current monster evasion/DC clamped to [1, 6].
   */
  getDC(entity: Entity): number {
    const baseStat = [entity.evasion];
    if(entity instanceof Monster)
      this.game.emit(
        "on:get:monster:evasion",
        {
          eventIssuer: entity,
          stat: baseStat,
        },
        false
      );
    return Math.max(1, Math.min(6, baseStat[0]!));
  }

  get players(): Player[] {
    return this._players;
  }
  get monsters(): Monster[] {
    return this.game.encounters.monsters;
  }
  get monsterDiedThisTurn(): boolean {
    return this._monsterDiedThisTurn;
  }
  set monsterDiedThisTurn(value: boolean) {
    this._monsterDiedThisTurn = value;
  }
  get playersAndMonsters(): Entity[] {
    return [
      ...this.players,
      ...this.monsters.filter((m): m is Monster => m !== undefined),
    ];
  }

  ////////////////////////////////////// Death Handler //////////////////////////////////////
  /** Shortcut to queue death for an entity from a given source. */
  kill(killer: DamageDealer, entity: Entity, source: DamageSource): void {
    this.game.assert.gameOngoing();
    if(this.game.assert.isAlive(entity, false) !== true
      || this.game.assert.entityIsInPlay(entity, false) !== true
    )
      return; // if the receiver is not alive or not in play anymore, do nothing.
    // Rules (Destroy and Kill): killing sets its HP to 0, then it dies; preventing that death heals it to 1 HP.
    entity.setCurrentHealthPoints(0);
    this.death(entity, killer, source);
  }
  /**
   * Applies all death penalties configured for a player.
   * It can be override by a specific passive effect.
   */
  async deathPenalty(player: Player, values: DeathPenaltyValues): Promise<void> {
    // Rules (Player Death): destroy an item, discard a loot card, lose 1¢, then deactivate. The choices are made first,
    // so replacement effects (on:death:penalty) see the whole penalty.
    let lootCardsToLose: LootCard[] = [];
    let itemsToLose: ItemCard[] = await this.game.deathPenaltyItems(player, values.nbItemsToLose);
    // If at least one item can be lost, ask the player to select one.
    
    // lose loot cards
    if (values.nbLootCardsToLose > 0 && player.hand.cards.length > 0) {
      lootCardsToLose = (
        await this.game.select(player, values.nbLootCardsToLose, values.nbLootCardsToLose, player.hand.cards, values.nbLootCardsToLose > 1
            ? toSerializedTranslation("pending.chooseLootCardsToLose")
            : toSerializedTranslation("pending.chooseLootCardToLose"), "death", true)
      ).selected;
    }
    const coinsToLose = this.game.coinsThatWouldBeLost(player, values.nbCoinsToLose, "death");

    const deathPenaltyData = {
      eventIssuer: player,
      coinsLost: coinsToLose,
      itemsLost: itemsToLose,
      lootCardsLost: lootCardsToLose,
    };
    this.game.emit("on:death:penalty", deathPenaltyData);

    // Replacement effects may alter the effective penalties during on:death:penalty emission.
    itemsToLose = deathPenaltyData.itemsLost;
    lootCardsToLose = deathPenaltyData.lootCardsLost;
    
    if (itemsToLose && itemsToLose.length > 0) {
      for (const item of itemsToLose) {
        if(!(item instanceof ItemCard))
          throw new GameError("Selected card is not an ItemCard.",
            toSerializedTranslation("error.chosenCardNotItemCard"));
        this.game.cardHandler.destroyCardsOrSouls([item]);
      }
    }
    if (lootCardsToLose && lootCardsToLose.length > 0) {
      for (const loot of lootCardsToLose) {
        this.game.cardHandler.discardFromHandAtIndex(player, player.hand._hand.indexOf(loot), "death");
      }
    }
    // The ¢ leave the player even if an ability gains them instead (it set coinsLost to 0 when it took them).
    if (coinsToLose > 0)
      this.game.loseCoins(player, coinsToLose, true, "death");
    // Deactivate each object they control with a tap ability.
    for (const item of player.inPlay)
      if (item.hasTapEffect()) item.charged = false;
    player.character.charged = false;
    this.game.dispatch();
  }

  /**
   * Queues a death resolution sequence for an entity.
   */
  death(receiver: Entity, from: DamageDealer, source: DamageSource): void {
    this.game.assert.gameOngoing();
    if(this.game.assert.entityIsInPlay(receiver, false) !== true) return;
    if (receiver.isDead) return;
    // An entity can only have one pending death; a cancelled death is removed from the stack, so it can die again later.
    if (this.game.stack.elements.some(e => e instanceof DeathOnStack && e.receiver === receiver)) return;

    this.game.addToStack(new DeathOnStack(receiver, from, source, this.game));
  }

  /**
   * Resolves the death on top of the stack, after its replacement effects (rules, Replacement Effects): one that prevents
   * it removes it from the stack.
   */
  async resolveDeathOnStack(): Promise<void> {
    const elem = this.game.stack.peek();
    if (!(elem instanceof DeathOnStack)) return;
    const stackIds = this.game.stack.currentStackIds;
    await this.game.emitReplaceable("on:death:would-death", {
      eventIssuer: elem.receiver,
      target: elem.from,
      source: elem.source,
      deathOnStack: elem,
      replacements: [],
    }, () => this.game.stack.elements.includes(elem));
    await this.game.executeWhenStackSubset(stackIds, async () => {
      if (this.game.stack.peek() !== elem) return;
      this.game.stack.resolve();
      await elem.onResolve();
      this.game.addToHistory(elem.json);
      this.game.dispatch();
      await this.game.resolveCallbacks();
    });
  }
  /** Cancels previous death entry for a player and stabilizes at 1 HP if needed. */
  preventDeath(entity: Entity): boolean {
    const cancelled = this.game.stack.cancelPreviousDeath(entity);
    if (entity.currentHealthPoints === 0) this.heal(entity, 1);
    return cancelled;
  }
  /**
   * Grants a monster's (or attackable object's) rewards to a player, the active player by default.
   * Gaining rewards doesn't use the stack: only roll rewards do (a dice roll), and the rewards are gained
   * (on:death:rewards) once they have resolved; then `afterRewards` runs (e.g. the soul/discard step).
   * @returns a promise to await before going on (it doesn't wait for the roll rewards: afterRewards does).
   */
  async entityRewards(entity: Monster | Animated, player: Player | null = null, half: boolean = false, reason: "kill" | "other" | "double" = "kill",
    afterRewards?: () => Promise<void>): Promise<void> {
    const gainer = player ?? this.game.currentPlayer;
    const stackIds = this.game.stack.currentStackIds; // the roll rewards are put on top of these
    const rewards = entity.rewards;
    if(rewards === undefined) {
      await afterRewards?.();
      return;
    }

    const adders =  {
      "coin": (player: Player, amount: number): string => this.game.gainCoins(player, amount, entity.card),
      "loot": (player: Player, amount: number): void => this.game.loot(player, amount),
      "treasure": (player: Player, amount: number): void => this.game.gainTreasure(player, amount),
    }
    const onDice = {
      "coin": targetGetCoinRollEffect(this.game, half),
      "loot": targetGetLootRollEffect(this.game, half),
      "treasure": targetGetTreasureRollEffect(this.game, half),
    }
    for(const rewardType of ["coin", "loot", "treasure"] as const)
      if(rewards[rewardType] !== undefined)
      {
        const allPlayers = rewards[rewardType] instanceof Object && "all" in rewards[rewardType] && rewards[rewardType].all
        let amount = (rewards[rewardType] instanceof Object && "all" in rewards[rewardType]) ? rewards[rewardType].count : rewards[rewardType] as number | "roll" | "counters";
        if (amount === "counters")
          amount = entity.card.counters.value("normal");
        // Each player already gained an "each player gains" reward: sharing it (e.g. Lollypop) must not grant it again.
        if (allPlayers && reason === "other")
          continue;
        const receivers = allPlayers ? this.players : [gainer];
        for(const receiver of receivers)
        {
          if (amount === "roll") {
            const roll = this.game.rollDice(receiver, entity.card);
            roll.attachEffect(onDice[rewardType], entity.card, [
              receiver,
            ]);
          } else if (typeof amount === "number") {
            adders[rewardType](receiver, half ? Math.floor(amount / 2) : amount);
          }
        }
      }
      const shopItems = half ? Math.floor((rewards.shopItem ?? 0) / 2) : rewards.shopItem ?? 0;
      const finish = async (): Promise<void> => {
        // Gaining a shop item reward isn't an ability: it can't be cancelled.
        if (shopItems > 0)
          await stealShopItemRewardEffect(this.game, shopItems)(new EffectData(entity.card, () => gainer, []));
        this.game.emit("on:death:rewards", {
          entity: entity,
          eventIssuer: gainer,
          half: half,
          reason: reason
        });
        await afterRewards?.();
      };
      const rollsPushed = this.game.stack.elements.some(e => !stackIds.includes(e.stackId));
      if (rollsPushed) // after the roll rewards resolved; not cancellable: the rewards are being gained.
        await this.game.executeWhenStackSubset(stackIds, finish, false);
      else
        await finish();
  }

  /**
   * Monster death steps 2-6 (rules, Monster Death), once its death was emitted: its "when this dies" triggers resolve,
   * the rewards are gained (by `gainer()`, read then), `afterRewards()` emits the "after gaining rewards" triggers, they
   * resolve, then `lastStep()` (soul or discard, refill). Not cancellable (e.g. Pitfall!): it is dead.
   */
  private async deathSteps(entity: Monster | Animated, stackIds: number[], gainer: () => Player, afterRewards: () => void,
    lastStep: () => void): Promise<void> {
    const fail = (error: unknown): void => console.error("Failed to finish death resolution", error);
    await this.game.executeWhenStackSubset(stackIds, async () => {
      await this.entityRewards(entity, gainer(), false, "kill", async () => {
        afterRewards();
        await this.game.executeWhenStackSubset(stackIds, async () => {
          lastStep();
          await this.game.resolveCallbacks();
        }, false).catch(fail);
      });
    }, false).catch(fail);
  }

  /**
   * Resolves a pending death and its before/after trigger windows.
   * Should only be called by DeathOnStack objects.
   */
  async resolveDeath(receiver: Entity, from: DamageDealer, source: DamageSource): Promise<void> {
    if(this.game.assert.isAlive(receiver, false) !== true
      || this.game.assert.entityIsInPlay(receiver, false) !== true)
      return;// if the receiver is not alive or not in play anymore, do nothing.
    const activePlayerDies = this.game.timerIsUsed && receiver === this.game.currentPlayer;
    if (receiver instanceof Player) {
      // Rules (Player Death): the dying player's purchase and attack declarations stop and their attack is cancelled
      // before anything else, death triggers included.
      if (receiver.isEngagedInCombat)
        this.endCombat();
      receiver.clearAttackRequirement();
      this.game.actions.cancelPurchase(receiver, true);
    }
    const stackIds = this.game.stack.currentStackIds;
    const values: DeathPenaltyValues = new DeathPenaltyValues(this.game.gameParameters);
    const turnId = this.game.turnHandler.numberOfTurnsSinceBeginning;

    this.game.emit("on:death:before-penalty", {
      eventIssuer: receiver,
      target: from,
      source: source,
      values: values,
    });
    
    receiver.die();
    await this.game.executeWhenStackSubset(stackIds, async () => {
      const stackIds = this.game.stack.currentStackIds;
      // The death happened (it can't be cancelled anymore): the active player's death costs a round of the timer.
      if (activePlayerDies) {
        this.game.gameParameters.timer.value -= 1;
        this.game.verifyTimerLosingCondition();
      }
      if(from instanceof Player)
      {
        if(from === receiver)
          from.stats.nbSuicides++;
        else if(receiver instanceof Player)
          from.stats.nbPlayerKilled++;
        else if(receiver instanceof Monster)
          from.stats.nbMobKilled++;
      }
      if(receiver instanceof Player)
        receiver.stats.nbDeaths++;
      if (receiver.isEngagedInCombat) {
        this.endCombat();
      }
      for (const player of this.players) {
        player.clearAttackRequirement(receiver);
      }
      if (receiver instanceof Player) {
        receiver.clearAttackRequirement(); // a requirement added by a death trigger meanwhile
        if (values.paysPenalty)
          await this.deathPenalty(receiver, values);
      } else if (receiver instanceof Monster) {
        // Clear any forced attack constraints on this.game monster
        const eventData = {
          eventIssuer: receiver,
          target: from,
          source: source,
          rewardGainer: this.game.currentPlayer
        };
        this.game.emit("on:death:monster", eventData);
        this.monsterDiedThisTurn = true;
        await this.deathSteps(receiver, stackIds, () => eventData.rewardGainer,
          () => this.game.emit("on:death:monster:after-rewards", eventData),
          () => {
            // Soul or discard, then refill: with an empty monster deck, the refill can reshuffle it back.
            // Its card put in a deck or a discard pile meanwhile has left play: it isn't gained as a soul.
            const card = receiver.card;
            const leftPlay = card.isIn("deck") || card.isIn("discard");
            const slotIndex = this.game.encounters.takeKilled(receiver);
            if (leftPlay) card.resetAfterEffect();
            else if (card.entity === receiver) this.game.cardHandler.obtainMonsterSoulOrDiscard(receiver);
            else receiver.card.resetAfterEffect(); // back in play as a new monster meanwhile: it stays there
            this.game.encounters.refillAfterDeath(slotIndex);
          });
      }else if (receiver instanceof Animated) {
        // An attackable item or room follows the monster death steps too (rules, Death), e.g. Gus becomes a soul.
        this.game.emit("on:death:animated", {
          eventIssuer: receiver,
          target: from,
          source: source,
        });
        await this.deathSteps(receiver, stackIds, () => this.game.currentPlayer, () => {},
          () => this.game.cardHandler.obtainAttackableSoulOrDiscard(receiver.card));
      }
      this.game.emit("on:death:after-penalty", {
        eventIssuer: receiver,
        target: from,
        source: source,
      });
      this.game.dispatch();
      // Not cancellable: the death already happened, so "cancel everything" afterwards (e.g. with the
      // rest of an "each player takes damage" still on the stack) must not keep the dead player's turn going.
      if(receiver instanceof Player && this.game.currentPlayer === receiver && !this.game.isEndPhase)
        await this.game.executeWhenStackSubset([], async () => {
          if (this.game.turnHandler.numberOfTurnsSinceBeginning !== turnId || this.game.isEndPhase) return;
          receiver.clearAttackRequirement(); // forced attacks are "if able": the turn ends
          await this.game.endTurn();
        }, false);
    }, true, () => {
      // Cancelled before paying penalties (e.g. "cancel everything"): no penalty, no rewards, no after-death triggers.
      receiver.undoDeath();
      // The dying active player's turn still ends (End step), once what is left resolves.
      if (receiver instanceof Player && this.game.currentPlayer === receiver)
        this.game.scheduleWhenStackEmpty(async () => {
          if (this.game.turnHandler.numberOfTurnsSinceBeginning !== turnId || this.game.isEndPhase) return;
          receiver.clearAttackRequirement(); // e.g. added by I Am Error meanwhile: forced attacks are "if able", the turn ends
          await this.game.endTurn();
        });
    }).catch((error) => {
      console.error("Failed to resolve death follow-up", error);
    });
    await this.game.resolveCallbacks();
  }

////////////////////////////////////// Combat and Health Handler //////////////////////////////////////

  makePlayerAttackable(player: Player, evasion: number, reason: CardAndBox): void {
    player.addAttackableReason(reason, evasion);
  }

  makePlayerUnattackable(player: Player, reason: CardAndBox): void {
    player.removeAttackableReason(reason);
  }

  /** Adds or refreshes a forced-attack requirement for a player. */
  playerMustAttack(player: Player, target: (Entity[] | "topDeck" | "any"), source: Card, checkRemainingAttack: boolean): void {
    // Check if player is dead - constraint doesn't apply
    if (player.isDead) {
      player.clearAttackRequirement();
      return;
    }

    const mustAttackEntity = player.mustAttackEntity;

    for (const req of [...mustAttackEntity]) {
      if (req.targets === "topDeck") continue;
      if (req.targets === "any") continue;
      if(req.targets.every(m => !(this.game.attackableEntities.includes(m)) || m.attackable === false)) {
        player.removeAttackRequirement(req);
      }
    }
    player.mustAttack(target, source, checkRemainingAttack);
    this.game.dispatch();
  }

  /**
   * Why the player may not end their turn yet, if so: an attack they must make, and can, is left. A requirement that can't
   * be met any more is cleared here.
   */
  whyForcedAttackUnsatisfied(player: Player): Refusal | undefined {
    const canDeclareAttack = this.game.actions.canDeclareAttack(player, false);
    // Check if there's a forced attack constraint
    if (!player.hasAttackRequirement) {
      return undefined; // No constraint, all good
    }

    // Check if player is dead - constraint doesn't apply
    if (player.isDead) {
      player.clearAttackRequirement();
      return undefined;
    }

    const requirement = player.mustAttackEntity!;

    // Filter monsters that are still in play
    const validMonsters = requirement.filter(
      (req) => 
        // (req.checkAttackRemaining === false || player.attackThisTurn > 0) &&
        (req.targets === "topDeck" || req.targets === "any" || req.targets.some(target => this.game.attackableEntities.includes(target)))
    );

    if (validMonsters.length === 0) {
      player.clearAttackRequirement(); // All monsters gone, constraint lifted
      return undefined;
    }

    if (validMonsters.every(req => (req.checkAttackRemaining === true && player.attackThisTurn <= 0)))
      return undefined;

    // Forced attacks only apply "if able": a player who cannot attack any required target must not be stuck (e.g. Krampus).
    if (canDeclareAttack !== true)
      return undefined;
    if (!validMonsters.some(req => req.targets === "topDeck" || req.targets === "any" || req.targets.some(target => player.canAttackThisEntity(target) === true)))
      return undefined;

    // At least one monster constraint remains - must be satisfied
    return refusal("You must attack the required monster(s).", toSerializedTranslation("error.mustAttackRequiredMonsters"));
  }

  /** Adds an entity to the combat list (idempotent). */
  addEntityInCombat(entity: Entity): void {
    if (!this._entitiesInCombat.includes(entity)) {
      this._entitiesInCombat.push(entity);
    }
  }
  /**
   * Queues combat damage on the stack. Its "deals combat damage" triggers fire when it is dealt (resolveDamageOnStack),
   * not if it is prevented or removed from the stack.
   */
  dealCombatDamage(
    dealer: Entity,
    receiver: Entity,
    source: DamageSource,
    damage: number
  ): void {
    if (damage <= 0 || receiver.isDead) return;
    if(this.entities.includes(receiver) === false || this.entities.includes(dealer) === false)
    {
      this.endCombat();
      return;
    }
    const damageOnStack = this.dealDamage(dealer, receiver, source, damage);
    if (damageOnStack)
      damageOnStack.combat = true;
  }
  /**
   * Pushes damage on stack and opens the "would take damage" window.
   */
  dealDamage(
    dealer: DamageDealer,
    receiver: Entity,
    source: DamageSource,
    damage: number,
    callback?: (data: EffectData) => boolean,
    callbackTargets: any[] = []
  ): DamageOnStack | undefined {
    if (damage <= 0) return undefined;
    // Not a player or a monster (an ability's "them" read a trigger's number, e.g. coins gained): no one takes it.
    if (!(receiver instanceof Entity)) return undefined;

    const damageArray = [damage];

    const damageOnStack = new DamageOnStack(
      dealer,
      receiver,
      damageArray,
      source,
      this.game
    );
    if (callback) {
      damageOnStack.attachEffect(callback, source, callbackTargets);
    }
    this.game.addToStack(damageOnStack);
    return damageOnStack;
  }

  /**
   * "X takes damage": the game deals it (rules, Damage), unlike "deal x damage", dealt by the ability's controller.
   * The callback (e.g. "take x damage and gain x¢") is the receiver's.
   */
  takeDamage(receiver: Entity, source: DamageSource, damage: number, callback?: (data: EffectData) => boolean): void {
    const damageOnStack = this.dealDamage("game", receiver, source, damage, callback);
    if (damageOnStack)
      damageOnStack.effectIssuer = receiver;
  }

  // on health loss trigger can be added here. Be careful, in case of pay HP to verify that all the HP are actually lost.
  /**
   * Applies raw damage to an entity's health pool.
   */
  healthLoss(
    dealer: DamageDealer,
    receiver: Entity,
    source: DamageSource,
    damage: number,
    checkDeath: boolean = true,
    isDamage: boolean = true
  ): boolean {
    const damageReceived = receiver.receiveDamage(damage, dealer, source, isDamage);
    if (checkDeath && receiver.currentHealthPoints <= 0) {
      this.death(receiver, dealer, source);
    }
    return damageReceived;
  }

  /**
   * Resolves queued damage and emits taken-damage/death triggers.
   */
  async resolveDamageOnStack(): Promise<void> {
    const elem = this.game.stack.peek() as DamageOnStack;
    if (!elem || !(elem instanceof DamageOnStack)) return;

    const dealer: DamageDealer = elem.from;
    const receiver: Entity = elem.receiver;
    const source: DamageSource = elem._source;
    const stackIds = this.game.stack.currentStackIds;
    if ((elem._source instanceof DiceRoll && (elem.receiver.isEngagedInCombat === false && (elem.from === "game" || elem.from.isEngagedInCombat === false)))
      || !this.entities.includes(receiver)
    ) 
      {
        this.game.stack.resolve();
        this.game.dispatch();
        await this.game.resolveCallbacks();
        return;
      }
    // An instance of damage, even if it is prevented (Mom's Heels: "the first instance of damage you would take each turn").
    if ((elem.damage[0] ?? 0) > 0)
      receiver.noteDamageInstance(source);
    await this.game.emitReplaceable("on:damage:would-take", {
      eventIssuer: elem.receiver,
      target: elem.from,
      source: elem._source,
      damageArray: elem.damage,
      replacements: [],
    });
    // console.log(`Resolving damage on stack: ${elem.damage[0]} damage from ${dealer instanceof Player ? `Player ${dealer.id}` : dealer instanceof Monster ? `Monster ${dealer.card.name}` : "Animated"} to ${receiver instanceof Player ? `Player ${receiver.id}` : receiver instanceof Monster ? `Monster ${receiver.card.name}` : "Animated"}.`);
    await this.game.executeWhenStackSubset(stackIds, async () => {
      // The damage left the stack meanwhile (e.g. the attack ended while a "would take damage" roll was
      // resolving): it isn't dealt, and the top of the stack is something else that mustn't be resolved here.
      if (this.game.stack.peek() !== elem) {
        this.game.dispatch();
        return;
      }
      const damage = elem.damage[0]!;
      this.game.stack.resolve();
      this.healthLoss(dealer, receiver, source, damage, false);

      if (receiver.currentHealthPoints <= 0) {
        this.death(receiver, dealer, source);
      }
      if(damage > 0){
        await elem.onResolve();
        // Add to history
        this.game.addToHistory(elem.json);
        this.game.dispatch();
        await this.game.resolveCallbacks();
        if (receiver.damageTakenThisTurn.length === 1)
          this.game.emit("on:damage:taken:first-time-each-turn", {
        eventIssuer: receiver,
          target: dealer,
          source: source,
          damage: damage,
        });
        
        this.game.emit("on:damage:taken", {
          eventIssuer: receiver,
          target: dealer,
          source: source,
          damage: damage,
        });
        if (elem.combat) {
          // Combat damage is dealt when it resolves (rules, Attacking), unless it was prevented.
          const content = { eventIssuer: dealer, target: receiver, source, damage };
          this.game.emit("on:combatdamage:dealt", content);
          if (receiver instanceof Player)
            this.game.emit("on:combatdamage:dealt:to-player", content);
          else if (receiver instanceof Monster)
            this.game.emit("on:combatdamage:dealt:to-monster", content);
        }
        if(receiver instanceof Player)
          receiver.stats.nbDamageTaken += damage;
        if(dealer instanceof Player)
          dealer.stats.nbDamageDealt += damage;
      }

      await this.game.resolveCallbacks();
    });
    await this.game.resolveCallbacks();
  }

  /**
  * Heals an entity by a fixed amount.
  */
  heal(receiver: Entity, amount: number | "full" = "full"): void {
    if (receiver.isDead) return; // dead players can't be healed by abilities or effects (rules, Player Death)
    receiver.heal(amount);
  }
  /** Everyone heals to full at the end of the turn, dead players included (not an ability). */
  healEveryone(): void {
    this.players.forEach((p) => p.heal());
    this.game.monsters.filter((m) => !m.isDead).forEach((m) => m.heal()); // a dying monster stays dead till its death finishes
    this.animatedList.all.forEach((a) => a.heal());
  }
/** Removes an entity from the combat list if present. */
  removeEntityInCombat(entity: Entity): void {
    const idx = this._entitiesInCombat.indexOf(entity);
    if (idx !== -1) {
      this._entitiesInCombat.splice(idx, 1);
    }
  }
  /**
   * Ends combat for all currently engaged entities.
   */
  endCombat(): void {
    // console.log("Ending combat for entities:", this.entitiesInCombat.map(e => e instanceof Player ? `Player ${e.id}` : e instanceof Monster ? `Monster ${e.card.name}` : "Animated"));
    const engagedEntities = this.entitiesInCombat;
    for (const entity of engagedEntities) {
      if (entity.isEngagedInCombat) {
        entity.combatEnded();
      }
    }
    this._entitiesInCombat = [];
    this.game.stack.clearCombatEffects();
    this.game.emit("on:combat:end", { eventIssuer: engagedEntities.filter(e => e instanceof Player)[0] });
    this.game.dispatch();
  }


  /** Set while an attack declaration spent the attack but its target is not in combat yet (e.g. drawing the top monster). */
  declaringAttack: boolean = false;

  endCombatIfInvalid(player: Player): void
  {
    if(this.declaringAttack)
      return;
    // Out of play, it is out of the combat (the monster attacked put into discard mid-attack: "put each monster into discard").
    if (this._entitiesInCombat.length > 0) {
      const inPlay = new Set<Entity>(this.entities);
      for (const entity of this._entitiesInCombat.filter(e => !inPlay.has(e))) {
        if (entity.isEngagedInCombat) entity.combatEnded();
        this.removeEntityInCombat(entity);
      }
    }
    if(player.isEngagedInCombat && player.clearOutdatedAttackRequirements(this.game.attackableEntities) && this.entitiesInCombat.length === 1)
      {
        this.endCombat();
      }
  }

  ////////////////////////////////////// Entity Adders //////////////////////////////////////

  /** Adds a temporary/permanent attack modifier to an entity. */
  addAttack(e: Entity, value: number, source: Card | "flip" | "other" = "other"): void {
    // console.log(`Adding ${value} attack points to entity ${e.id}. Current attack points: ${e.attackPoints}. source is ${source instanceof Card ? source.jsonAPI.name : source}, id ${source instanceof Card ? source.jsonAPI.globalId : "N/A"}.`);
    e.addAttackPoints(value); // never below 0 as seen (Entity.attackPoints), whatever the order of the modifiers
  }

  /** Increases the number of attacks available this.game turn for a player. 
   * If the player is engaged in combat, but has not yet chosen a target, and this.game would set its remaining attacks to 0, it will be set to 1 instead.
  */
  addAttackThisTurn(e: Entity, value: number = 1, source: Card | "flip" | "other" = "other"): void {
    if (e instanceof Player) {
      if(e.attackThisTurn + value === 0 && e.isEngagedInCombat && this.entities.every((entity) => entity === e || entity.isEngagedInCombat === false))
      {
        e.addAttackThisTurn(value + 1);
      }
      else
        e.addAttackThisTurn(value);
      this.game.dispatch();
    }
  }

  /** Adds max/current health points to an entity according to entity logic. */
  addHealth(e: Entity, value: number, source: Card | "flip" | "other" = "other"): void {
    e.addHealthPoints(value);
  }

  /** Applies a global attack modifier to encounter monsters. */
  addAttackToEachMonster(e: Entity, value: number, source: Card | "flip" | "other" = "other"): void {
    this.game.addMonsterModifier("attack", value);
  }

  /** Applies a global evasion/DC modifier to encounter monsters. */
  addDCToEachMonster(e: Entity, value: number, source: Card | "flip" | "other" = "other"): void {
    this.game.addMonsterModifier("dc", value);
  }

  /** Applies a global evasion/DC modifier to encounter monsters. */
  reduceDCOfEachMonster(e: Entity, value: number, source: Card | "flip" | "other" = "other"): void {
    this.game.addMonsterModifier("dc", -value);
  }

  /** Adds an evasion/DC modifier to a monster entity. */
  addDC(e: Entity, value: number, source: Card | "flip" | "other" = "other"): void {
    if (!(e instanceof Monster))
      throw new GameError("Evasion modifier can only be added to monsters.",
        toSerializedTranslation("error.dcModifierOnlyForMonsters"));
    e.addEvasion(value);
  }

  /** Grants extra loot plays this.game turn. */
  addLootPlay(e: Entity, value: number, source: Card | "flip" | "other" = "other"): void {
    // A monster plays no loot cards: nothing happens (a loot card that ambushed first, its "play 1 additional loot
    // card this turn" then said by the monster it became).
    if(!(e instanceof Player))
      return;
    e.addLootPlay(value);
  }

  /** Toggles/updates permission to see the treasure deck top card. */
  addCanSeeTopOfTreasureDeck(e: Player, value: number, source: Card | "flip" | "other" = "other"): void {
    e.addCanSeeTopOfTreasureDeck(value);
  }

  /** Applies attack-roll specific dice modifier to an entity. */
  addAttackDiceModifier(e: Entity, value: number, source: Card | "flip" | "other" = "other"): void {
    e.addAttackDiceModifier(value);
  }

  /** Applies generic dice modifier to a player. */
  addDiceModifier(e: Entity, value: number, source: Card | "flip" | "other" = "other"): void {
    if (!(e instanceof Player))
      throw new GameError("Dice modifier can only be added to players.",
        toSerializedTranslation("error.diceModifierOnlyForPlayers"));
    e.addDiceModifier(value);
  }

  /** Grants additional purchases for the current turn. */
  addPurchaseThisTurn(p: Player, value: number, source: Card | "flip" | "other" = "other"): void {
    p.remainingPurchaseThisTurn += value;
  }


  /** Applies the current turn player's loot/activation restriction to all other players. */
  applyLootOrActivateRestrictionForCurrentTurn(player: Player, value: number = 1): void {
    for (const p of this.players) {
      if(p !== player)
      {
        p.addToCanIActivateThisTurn(value);
        p.addToCanIUseLootThisTurn(value);
      }
    }
    this.game.dispatch();
  }

////////////////////////////////////// Entity registration //////////////////////////////////////

  addAnimated(animated: Animated): void {
    this._animatedList.add(animated);
  }
  removeAnimated(animated: Animated): void {
    this._animatedList.remove(animated);
    if(animated !== undefined && animated.isEngagedInCombat)
      this.endCombat();
  }  

  /**
   * Adds a new player before game start.
   */
  addPlayer(newPlayer: Player): void {
    this.game.assert.playerIdAvailable(newPlayer.id);
    this.game.assert.gameNotStarted();
    newPlayer.maxHandSize = this.game.gameParameters.maxHandSize.value;
    this.players.push(newPlayer);
    this.game.dispatch();
  }

  /** Finds a player by id or throws. */
  getPlayerById(id: string): Player {
    for (const p of this.players) {
      if (p.id === id) {
        return p;
      }
    }
    throw new GameError(`Player with id ${id} not found.`,
      toSerializedTranslation("error.playerNotFound", {player: id}));
  }

}