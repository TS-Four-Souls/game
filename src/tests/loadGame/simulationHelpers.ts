import { ActionType } from "@/models/bots";
import type { Player } from "@/models/entities/player";
import type { Game } from "@/models/game";
import { TargetBuilder } from "@/models/targetBuilder";
import * as helper from "@/utils/gameRequestHelpers";

/** Random play through the request helpers, as the server does (used by the rollback simulation and the replay fuzz). */

// Let chained timers (e.g. the loot step's setTimeout) drain, as when players take time between requests.
export const idle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

/** Sends one request through the same helpers as the socket endpoints. Requests that may wait for a selection are not awaited. */
export async function sendRandomRequest(
  game: Game,
  me: Player,
  action: any,
  rng: () => number,
  pick: <T>(array: T[]) => T,
  sharedUser: boolean,
  ignoreRejection: (promise: Promise<unknown>) => void,
): Promise<void> {
  // FUZZ_CHEATS: probability of a cheat request instead (cheat options are on by default).
  const cheatRate = Number(process.env.FUZZ_CHEATS ?? 0);
  if (cheatRate > 0 && rng() < cheatRate) {
    await sendRandomCheat(game, me, rng, pick);
    return;
  }
  const extra = rng();
  if (extra < 0.04 && game.stack.elements.length >= 2) {
    const element = pick(game.stack.elements);
    const target = rng() < 0.3 ? "start" : pick(game.stack.elements).stackId;
    helper.executeInsertStackElementBeforeRequest(game, { elementToMoveStackId: element.stackId, targetStackId: target }, me);
    return;
  }
  if (extra < 0.06) {
    const target = pick(game.players.filter((player) => player !== me));
    ignoreRejection(helper.executeGiveCoinsRequest(game, { target: target.id, coins: 1 }, me));
    return;
  }
  if (extra < 0.1) {
    // The character card or an active room, which the bots never activate.
    const rooms = game.rooms?.activeRooms ?? [];
    const roomIndex = Math.floor(rng() * rooms.length);
    const useRoom = rooms.length > 0 && rng() < 0.5;
    const card = useRoom ? rooms[roomIndex]! : me.character;
    const targets = TargetBuilder.buildRandomValidTargets(game, me, card, "inPlay");
    if (typeof targets === "string") return;
    ignoreRejection(helper.executeActivateRequest(
      game,
      { type: useRoom ? "room" : "character", index: useRoom ? roomIndex : 0, effectIndex: targets.index, targetChoices: TargetBuilder.convertToSelectionItems(targets.targets) },
      me,
    ));
    return;
  }

  switch (action.type) {
    case ActionType.RESOLVE_STACK: {
      const issuer = sharedUser && rng() < 0.5
        ? pick(game.players.filter((player) => player.user === game.currentPlayer.user))
        : me;
      ignoreRejection(helper.executeResolveRequest(game, issuer));
      return;
    }
    case ActionType.END_TURN:
      ignoreRejection(helper.executeEndTurnRequest(game, me));
      return;
    case ActionType.DECLARE_ATTACK:
      helper.executeDeclareAttackRequest(game, me);
      return;
    case ActionType.ROLL:
      helper.executeAttackRollRequest(game, me);
      return;
    case ActionType.DECLARE_PURCHASE:
      helper.executeDeclarePurchaseRequest(game, me);
      return;
    case ActionType.CANCEL_PURCHASE:
      helper.executeCancelPurchaseRequest(game, me);
      return;
    case ActionType.PURCHASE: {
      const index = rng() < 0.3 ? "top" : Math.floor(rng() * game.shop._slots.length);
      helper.executePurchaseRequest(game, { index }, me);
      return;
    }
    case ActionType.ATTACK: {
      const target = action._target;
      const payload = target === "topDeck"
        ? { card: "top" as const, toCoverIndex: Math.floor(rng() * game.encounters.slots.length) }
        : { card: { globalId: target.card.globalId } as any };
      ignoreRejection(helper.executeAttackMonsterRequest(game, payload, me));
      return;
    }
    case ActionType.PLAY_LOOT:
    case ActionType.USE_ITEM: {
      const where = action.type === ActionType.PLAY_LOOT ? "hand" : "inPlay";
      const card = where === "hand" ? me.hand.cards[action._index] : action.item;
      const targets = TargetBuilder.buildRandomValidTargets(game, me, card, where);
      if (typeof targets === "string") return;
      const index = where === "hand" ? action._index : me.inPlay.indexOf(card);
      ignoreRejection(helper.executeActivateRequest(
        game,
        { type: where, index, effectIndex: targets.index, targetChoices: TargetBuilder.convertToSelectionItems(targets.targets) },
        me,
      ));
      return;
    }
  }
}

/** A random cheat request, through the same helpers as the socket endpoints. */
function sendRandomCheat(game: Game, me: Player, rng: () => number, pick: <T>(array: T[]) => T): Promise<void> | void {
  const card = <T>(array: T[]): T | undefined => (array.length === 0 ? undefined : pick(array));
  switch (Math.floor(rng() * 9)) {
    case 0: return helper.executeDebugLootTopRequest(game, me);
    case 1: return helper.executeDebugGainTreasureTopRequest(game, me);
    case 2: {
      const loot = card(game.decks.loot.cards);
      if (loot) helper.executeDebugLootRequest(game, { cards: [loot.jsonAPI] } as never, me);
      return;
    }
    case 3: {
      const treasure = card(game.decks.treasure.cards);
      if (treasure) helper.executeDebugGainTreasureRequest(game, { cards: [treasure.jsonAPI] } as never, me);
      return;
    }
    case 4: return helper.executeDebugGainCoinsRequest(game, { coins: 1 + Math.floor(rng() * 5) } as never, me);
    case 5: {
      const removed = card(game.playerCardsAndGameOwnedCards(me));
      if (removed) return helper.executeDebugRemoveCardsRequest(game, { cards: [removed.jsonAPI] } as never, me);
      return;
    }
    case 6: {
      const monster = card(game.decks.monster.cards);
      const covers = game.encounters.nonAttackedSlots;
      if (monster) return helper.executeDebugPutMonsterCardInSlotRequest(game, { card: monster.jsonAPI, toCover: rng() < 0.3 || covers.length === 0 ? "top" : pick(covers).jsonAPI } as never, me);
      return;
    }
    case 7: {
      const dice = card(game.stack.elements.filter((e) => e.constructor.name === "DiceRoll"));
      if (dice) helper.executeDebugChangeDiceResultRequest(game, { dice: { id: dice.stackId }, value: 1 + Math.floor(rng() * 6) } as never, me);
      return;
    }
    default: {
      const room = card(game.decks.room?.cards ?? []);
      const active = game.rooms?.activeRooms ?? [];
      if (room && active.length > 0) return helper.executeDebugPutRoomRequest(game, { card: room.jsonAPI, toCover: pick(active).jsonAPI } as never, me);
    }
  }
}
