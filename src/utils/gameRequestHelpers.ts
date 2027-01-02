import { RoomCard, type ItemCard, type LootCard, type MonsterCard } from "@/models/cards";
import { Player } from "@/models/entities/player";
import type { Game } from "@/models/game";
import { GameError } from "@/models/GameError";
import { TargetBuilder } from "@/models/targetBuilder";
import type { Requests, TargetSelectorResponse } from "@/shared/api";
import { toSerializedTranslation } from "./translation";
import { DiceRoll } from "@/models/stackElement";

export async function executeAttackMonsterRequest(
  game: Game,
  payload: Requests.AttackMonster,
  player: Player,
): Promise<void> {
  game.assert.startOfGameResolved();
  const monster =
    payload.card === "top" ? "topDeck" : game.attackableEntities.find(e => e.card.globalId === payload.card.globalId);

  if (!monster) {
    throw new GameError(`No monster at index ${payload.card}`,
      toSerializedTranslation("error.noMonsterAtIndex", { value: payload.card })
    );
  }

  const drawInIndex = payload.card === "top" ? payload.toCoverIndex : -1;
  await game.runRecordedRequest(
    { type: "AttackMonster", payload, issuer: player.id },
    async () => game.actions.declareAttackOnEntity(player, monster, drawInIndex),
  );
}

/**
 * Player whose in-play area the activation index refers to: the requester, or another player
 * whose items the requester may activate (e.g. Possession).
 */
function activationOwner(game: Game, payload: Requests.Activate | Requests.ActivateWithID, player: Player): Player {
  if (payload.ownerId === undefined || payload.ownerId === player.id)
    return player;
  const owner = game.entityHandler.getPlayerById(payload.ownerId);
  if (payload.type !== "inPlay" || !player.canActivateItemsOf(owner))
    throw new GameError("Player does not own the specified item.", toSerializedTranslation("error.playerDoesNotOwnItem"));
  return owner;
}

export async function executeActivateRequest(
  game: Game,
  payload: Requests.Activate,
  player: Player,
): Promise<TargetSelectorResponse> {
  game.assert.startOfGameResolved();
  const owner = activationOwner(game, payload, player);
  const card = TargetBuilder.getCard(game, owner, payload.index, payload.type);
  // const { effectId, choice } = card.getEffectIdAndChooseOneChoiceFromSeparatorId(payload.effectIndex);

  let partialChoices = payload.targetChoices === undefined ? [] : payload.targetChoices;
  // if(choice !== undefined) {
  //   partialChoices = [...TargetBuilder.convertToSelectionItems(choice), ...partialChoices];
  // }
  const choices: TargetSelectorResponse = TargetBuilder.getNextSelector(
    game,
    player,
    card,
    partialChoices,
    payload.effectIndex,
  );

  if (choices.complete) {
    const targets = TargetBuilder.buildTargets(
      game,
      player,
      card,
      partialChoices,
      payload.effectIndex,
    );
    // Paid effect costs (e.g. "discard a loot card") may open a selection while activating.
    await game.runRecordedRequest(
      { type: "Activate", payload, issuer: player.id },
      async () => game.actions.useCard(
        payload.type,
        player,
        payload.index,
        targets,
        payload.effectIndex,
        owner,
      ),
    );
  }
  return choices;
}

export async function executeActivateWithIdRequest(
  game: Game,
  payload: Requests.ActivateWithID,
  player: Player,
): Promise<TargetSelectorResponse> {
  game.assert.startOfGameResolved();
  const card = TargetBuilder.getCard(game, activationOwner(game, payload, player), payload.index, payload.type);
  const { effectId, choice } = card.getEffectIdAndChooseOneChoiceFromSeparatorId(payload.effectIndex);

  let partialChoices = payload.targetChoices === undefined ? [] : payload.targetChoices;
  if(choice !== undefined) {
    partialChoices = [...choice.map(c=>{return {type: "chooseOne" as const, payload: c}}), ...partialChoices];
  }
  const payloadActivate: Requests.Activate = payload;
  payloadActivate.effectIndex = effectId;
  payloadActivate.targetChoices = partialChoices;
  return executeActivateRequest(game, payload, player);
}


export function executeDeclareAttackRequest(
  game: Game,
  player: Player,
): void {
  game.assert.startOfGameResolved();
  game.actions.declareAttack(player);
  game.addToHistory({
    type: "DeclareAttack",
    issuer: player.id,
  });
}

export function executeAttackRollRequest(
  game: Game,
  player: Player,
): void {
  game.assert.startOfGameResolved();
  game.actions.attackRoll(player);
  game.addToHistory({
    type: "AttackRoll",
    issuer: player.id,
  });
}

export async function executeResolveRequest(
  game: Game,
  player: Player,
): Promise<void> {
  game.assert.startOfGameResolved();
  if(player.user !== game.currentPlayer.user)  {
    throw new GameError("Only the current player can resolve the stack",
      toSerializedTranslation("error.onlyCurrentPlayerCanResolveStack")
    );
  }
  // Validate before recording: a rejected Resolve (e.g. a selection is pending) must not reach the logs,
  // otherwise the replay (where prompts are auto-answered) would resolve an extra element.
  // The entry is still recorded before resolving, so SubmitSelection entries awaited during the resolution come after it.
  if (game.stack.isEmpty())
    return;
  if (game.isStarted) {
    game.actions.canResolve(player, true);
  } else {
    game.assert.noPendingSelection();
  }
  game.addToHistory({ type: "Resolve", issuer: player.id });
  await game.actions.resolveStack();
}

export function executeSubmitSelectionRequest(
  game: Game,
  payload: Requests.SubmitSelection,
  player: Player,
): void {
  game.submitSelection(
    player,
    payload.requestId,
    payload.selections,
  );
  game.addToHistory({
    type: "SubmitSelection",
    payload,
    issuer: player.id,
  });
}
export function executeInsertStackElementBeforeRequest(
  game: Game,
  payload: Requests.InsertStackElementBefore,
  player: Player,
): void {
  game.assert.startOfGameResolved();
  game.insertStackElementBefore(
    player,
    payload.elementToMoveStackId,
    payload.targetStackId,
  );
  game.addToHistory({
    type: "InsertStackElementBefore",
    payload,
    issuer: player.id,
  });
}
export function executeDeclarePurchaseRequest(
  game: Game,
  player: Player,
): void {
  game.assert.startOfGameResolved();
  game.actions.declarePurchase(player);
  game.addToHistory({
    type: "DeclarePurchase",
    issuer: player.id,
  });
}
export function executeCancelPurchaseRequest(
  game: Game,
  player: Player,
): void {
  game.assert.startOfGameResolved();
  game.actions.cancelPurchase(player);
  game.addToHistory({
    type: "CancelPurchase",
    issuer: player.id,
  });
}
export function executePurchaseRequest(
  game: Game,
  payload: Requests.Purchase,
  player: Player,
): void {
  game.assert.startOfGameResolved();
  game.actions.purchase(player, payload.index);
  game.addToHistory({
    type: "Purchase",
    payload,
    issuer: player.id,
  });
}
export async function executeEndTurnRequest(
  game: Game,
  player: Player,
): Promise<void> {
  game.assert.startOfGameResolved();
  game.actions.canEndTurn(player, true);
  game.addToHistory({ type: "EndTurn", issuer: player.id });
  await game.actions.nextTurn(player);
}
export async function executeGiveCoinsRequest(
  game: Game,
  payload: Requests.GiveCoins,
  player: Player,
): Promise<void> {
  game.assert.startOfGameResolved();
  game.assert.noPendingSelection();
  const target = game.entityHandler.getPlayerById(payload.target);
  if (target === player) {
    throw GameError.behavior("A player cannot give coins to themselves");
  }
  const amount = payload.coins;
  // The recipient is asked to accept: their answer must come after this entry in history,
  // and a declined gift must still be recorded, otherwise the answer is an orphan that desyncs replays.
  await game.runRecordedRequest(
    { type: "GiveCoins", payload, issuer: player.id },
    async () => game.giveCoins(player, target, amount),
  );
}
export function executeDebugLootTopRequest(
  game: Game,
  player: Player,
): void {
  game.assert.startOfGameResolved();
  const topCard = game.decks.loot.cards[0]?.jsonAPI;
  if (!topCard) {
    throw new GameError("Loot deck is empty",
      toSerializedTranslation("error.lootDeckIsEmpty")
    );
  }
  game.actions.debugLoot(player, [topCard], false);
  game.addToHistory({
    type: "DebugLootTop",
    issuer: player.id,
  });
}

export function executeDebugGainTreasureTopRequest(
  game: Game,
  player: Player,
): void {
  game.assert.startOfGameResolved();
  const topCard = game.decks.treasure.cards[0]?.jsonAPI;
  if (!topCard) {
    throw new GameError("Treasure deck is empty",
      toSerializedTranslation("error.treasureDeckIsEmpty")
    );
  }
  game.actions.debugGainTreasures(player, [topCard], true);
  game.addToHistory({
    type: "DebugGainTreasureTop",
    issuer: player.id,
  });
}
export function executeDebugLootRequest(
  game: Game,
  payload: Requests.DebugLoot,
  player: Player,
): void {
  game.assert.startOfGameResolved();
  const cards = payload.cards;
  if (cards && cards.length > 0) {
    const lootDeck = game.decks["loot"];
    if (!lootDeck) {
      throw new GameError("Loot deck not available",
        toSerializedTranslation("error.lootDeckNotAvailable")
      );
    }
    game.actions.debugLoot(player, cards);
  }
  game.addToHistory({
    type: "DebugLoot",
    payload,
    issuer: player.id,
  });
}

export function executeDebugRemoveCardsRequest(
  game: Game,
  payload: Requests.DebugRemoveCards,
  player: Player,
): Promise<void> {
  game.assert.startOfGameResolved();
if (payload.cards !== undefined) {
  const cardsToRemove = game
    .playerCardsAndGameOwnedCards(player)
    .filter((c) =>
      payload.cards
        .map((card) => card.globalId)!
        .includes(c.globalId),
    );
  game.actions.debugRemoveCards(player, cardsToRemove);
}
game.addToHistory({
  type: "DebugRemoveCards",
  payload,
  issuer: player.id,
});
  // Cleanups (a covered or removed card's) may have taken elements off the stack: what waited for them goes on (the rest
  // of the end of a turn), as after any request. Checked synchronously, refused with nothing changed: the rest is awaited.
  return game.resolveCallbacks();
}
export function executeDebugGainTreasureRequest(
  game: Game,
  payload: Requests.DebugGainTreasure,
  player: Player,
): void {
  game.assert.startOfGameResolved();
  const cards = payload.cards;
  if (cards && cards.length > 0) {
    const treasureDeck = game.decks["treasure"];
    if (!treasureDeck) {
      throw new GameError("Treasure deck not available",
        toSerializedTranslation("error.treasureDeckNotAvailable")
      );
    }
    game.actions.debugGainTreasures(player, cards, false);
  }
  game.addToHistory({
    type: "DebugGainTreasure",
    payload,
    issuer: player.id,
  });
}
export function executeDebugGainCoinsRequest(
  game: Game,
  payload: Requests.DebugGainCoins,
  player: Player,
): void {
  game.assert.startOfGameResolved();
  game.actions.debugGainCoins(player, payload.coins);
  game.addToHistory({
    type: "DebugGainCoins",
    payload,
    issuer: player.id,
  });
}

export function executeDebugPutMonsterCardInSlotRequest(
  game: Game,
  payload: Requests.DebugPutMonsterCardInSlot,
  player: Player,
): Promise<void> {
  game.assert.startOfGameResolved();
  // Resolve the slot before obtainCard, which removes the card from its zone.
  const index = 
  payload.toCover === "top" 
  ? "top" 
  : game.encounters._slots
    .map((slot) => slot[slot.length - 1]?.globalId)
    .indexOf(payload.toCover.globalId);
  // Taken from that slot, the card would leave it to refill (maybe revealing an event), then cover what was revealed.
  if (payload.toCover !== "top" && payload.toCover.globalId === payload.card.globalId)
    throw new GameError("A monster can't cover itself.", toSerializedTranslation("error.invalidMonsterPosition"));
  if (index === -1) {
    throw new GameError(
      "Monster to cover not found in any slot.",
      toSerializedTranslation("error.invalidMonsterPosition")
    );
  }
  // Checked before obtainCard, which removes the card from its zone (e.g. Grubfather, a monster become an item).
  const found = game.getCardByGlobalId(payload.card.globalId);
  if (found) game.assert.cardMatchesDeck("monster", found);
  // An event in a slot is resolving, a dying monster stays in its slot till its death finishes: covering or moving them
  // would reveal the event again while its effect is on the stack, or leave the death without its monster.
  const resolving = game.encounters.visible.filter((c, i) => c?.isEvent || game.encounters.monsterIn(i)?.isDead);
  if (resolving.some((c) => c === found || (index !== "top" && c === game.encounters.visible[index])))
    throw new GameError("An event being resolved or a dying monster can't be moved or covered.", toSerializedTranslation("error.invalidMonsterPosition"));
  const card = game.obtainCard(
    payload.card.slug,
    payload.card.globalId,
  ) as MonsterCard;
  if (!card) {
    throw new GameError(
      "Card not found in the game.",
      toSerializedTranslation("error.cardNotFoundInCardSet")
    );
  }
  game.actions.debugPutMonsterCardInSlot(player, card, index);
  game.addToHistory({
    type: "DebugPutMonsterCardInSlot",
    payload,
    issuer: player.id,
  });
  // Cleanups (a covered or removed card's) may have taken elements off the stack: what waited for them goes on (the rest
  // of the end of a turn), as after any request. Checked synchronously, refused with nothing changed: the rest is awaited.
  return game.resolveCallbacks();
}

export function executeDebugChangeDiceResultRequest(
  game: Game,
  payload: Requests.DebugChangeDiceResult,
  player: Player,
): void {
  game.assert.startOfGameResolved();
  const dice = game.stack.elements.find(e => e.stackId === payload.dice.id);
  if( dice === undefined || dice instanceof DiceRoll === false)
    return;
  game.addToHistory({
    type: "DebugChangeDiceResult",
    payload,
    issuer: player.id,
  });
  game.actions.debugChangeDiceResult(player, dice, payload.value);

}

export function executeDebugPutRoomRequest(
  game: Game,
  payload: Requests.DebugPutRoom,
  player: Player,
): Promise<void> {
  game.assert.startOfGameResolved();
  if(game.rooms === undefined)
    return Promise.resolve();
  // Validate the slot before obtainCard, which removes the card from its zone.
  const idx =  game.rooms.activeRooms
    .map((slot) => slot.globalId)
    .indexOf(payload.toCover.globalId);
  if(idx < 0 || idx >= game.rooms.activeRooms.length)
    throw new GameError("", toSerializedTranslation("error.invalidCardPosition"));
  if (payload.card.globalId === payload.toCover.globalId)
    throw new GameError("A room can't cover itself.", toSerializedTranslation("error.invalidCardPosition"));
  // Checked before obtainCard, which removes the card from its zone: another card would be lost.
  const found = game.getCardByGlobalId(payload.card.globalId);
  if (found) game.assert.cardMatchesDeck("room", found);
  const room = game.obtainCard(payload.card.slug, payload.card.globalId);
  if(room === undefined || room instanceof RoomCard === false)
    return Promise.resolve();

  game.addToHistory({
    type: "DebugPutRoom",
    payload,
    issuer: player.id,
  });
  game.rooms?.forceRoomAtSlot(idx, room);
  game.dispatch();
  // Cleanups (a covered or removed card's) may have taken elements off the stack: what waited for them goes on (the rest
  // of the end of a turn), as after any request. Checked synchronously, refused with nothing changed: the rest is awaited.
  return game.resolveCallbacks();
}