import { describe, expect, it } from "bun:test";
import { GameParameters } from "@/models/gameParameters";
import type { DeckConfigPatch } from "@/shared/api";
import { jsonLosses } from "../loadGame/jsonLoss";

const seedrandom = require("seedrandom");

/**
 * Saved settings are the room's toJson() sent to the client as JSON text, and loaded back with loadGameParameters
 * (loadSavedSettings). With random settings, the file must hold no value JSON changes, and loading it into a new room
 * must give the same settings. (Saved games: see the replay fuzzers, whose loads go through JSON text too.)
 */
describe("saved settings survive their JSON file", () => {
  it("random settings: toJson -> JSON text -> loadSavedSettings gives the same settings", () => {
    for (let seed = 0; seed < 60; seed++) {
      const rng: () => number = seedrandom(`settings-${seed}`);
      const nbPlayers = 1 + Math.floor(rng() * 4);
      const room = new GameParameters(() => {});
      room.setPlayerCount(nbPlayers);
      for (const [key, entry] of Object.entries(room.toJson() as Record<string, any>)) {
        if (key === "decksConfig" || !entry || typeof entry !== "object") continue;
        const value = typeof entry.value === "boolean" ? rng() < 0.5 : typeof entry.value === "number" ? Math.floor(rng() * 21) : undefined;
        if (value === undefined) continue;
        try { room.setParameterByKey(key as any, value as any); } catch { /* out of range: refused */ }
      }
      for (const flag of ["useBonusSouls", "useRooms", "useB2Cards", "useRCards", "useBOXCards", "useRWZCards"])
        if (rng() < 0.3) room.setParameterByKey("decksConfig", { [flag]: { text: "", value: rng() < 0.5 } } as DeckConfigPatch);
      for (const deck of ["character", "monster", "treasure", "loot"] as const) {
        const cards = room[deck].cardsParam;
        const patch = Array.from({ length: 3 }, () => ({ slug: cards[Math.floor(rng() * cards.length)]!.card.slug, count: Math.floor(rng() * 4) }));
        try { room.setParameterByKey("decksConfig", { [deck]: patch } as DeckConfigPatch); } catch { /* refused */ }
      }

      const saved = room.toJson();
      const defaults = new GameParameters(() => {});
      defaults.setPlayerCount(nbPlayers);
      const changed = Object.keys(saved).filter((key) => JSON.stringify((saved as any)[key]) !== JSON.stringify((defaults.toJson() as any)[key]));
      expect(changed.length).toBeGreaterThan(3); // the random settings were applied (not all refused)
      expect(jsonLosses(saved)).toEqual([]);
      const room2 = new GameParameters(() => {});
      room2.setPlayerCount(nbPlayers);
      room2.loadSavedSettings(JSON.parse(JSON.stringify(saved)));
      expect({ seed, settings: room2.toJson() }).toEqual({ seed, settings: saved });
    }
  });
});
