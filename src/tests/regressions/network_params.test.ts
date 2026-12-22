import { describe, expect, it } from "bun:test";
import { Game } from "@/models/game";
import { GameParameters } from "@/models/gameParameters";
import type { DeckConfigPatch } from "@/shared/api";

const counts = (p: GameParameters, deck: "character" | "loot" | "monster") =>
  Object.fromEntries(p[deck].json().map((c) => [c.slug, c.count]));

describe("game parameter handoff / validation", () => {
  it("character deck custom counts survive the room -> game copy (sequential clamp)", () => {
    const params = new GameParameters(() => {});
    const chars = params.character.cardsParam;
    // Host: keep only the first 5 characters, and put 60 copies of the first one.
    const patch = chars.slice(5).map((c) => ({ slug: c.card.slug, count: 0 }));
    params.setParameterByKey("decksConfig", { character: patch } as DeckConfigPatch);
    params.setParameterByKey("decksConfig", {
      character: [{ slug: chars[0]!.card.slug, count: 60 }],
    } as DeckConfigPatch);
    const roomCounts = counts(params, "character");
    expect(params.character.count).toBe(64); // legal: <= 100

    const game = new Game("x", params);
    const gameCounts = counts(game.gameParameters, "character");
    expect(gameCounts[chars[0]!.card.slug]).toBe(roomCounts[chars[0]!.card.slug]);
    expect(game.gameParameters.character.count).toBe(64);
  });

  it("saved settings with a custom deck survive another player joining", () => {
    const room = new GameParameters(() => {});
    const slug = room.monster.cardsParam[0]!.card.slug;
    room.setParameterByKey("decksConfig", { monster: [{ slug, count: 7 }] } as DeckConfigPatch);
    room.setPlayerCount(1);
    expect(counts(room, "monster")[slug]).toBe(7);
    const saved = JSON.stringify(room.toJson());

    // Later, another room: host loads the saved settings (startStep "loadGameParameters"), then a player joins.
    const room2 = new GameParameters(() => {});
    room2.setPlayerCount(1);
    room2.loadSavedSettings(JSON.parse(saved));
    expect(counts(room2, "monster")[slug]).toBe(7);
    room2.setPlayerCount(2); // updatePlayerCount() on join
    expect(counts(room2, "monster")[slug]).toBe(7);
  });

  it("toggling an expansion off then on re-adds cards excluded by the player-count restriction", () => {
    const params = new GameParameters(() => {});
    params.setPlayerCount(2);
    const restricted = () =>
      params.loot.cardsParam
        .concat(params.monster.cardsParam, params.treasure.cardsParam)
        .filter((c) => c.card.minimumPlayers > 2 && c.param.value > 0).length;
    expect(restricted()).toBe(0);
    params.setParameterByKey("decksConfig", { useB2Cards: { text: "", value: false } } as DeckConfigPatch);
    params.setParameterByKey("decksConfig", { useB2Cards: { text: "", value: true } } as DeckConfigPatch);
    expect(restricted()).toBe(0);
  });
});
