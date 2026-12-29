/**
 * A card's text regions: the parts of its abilities the game highlights, each with a box on the card's image. An ability
 * is one region; a "roll-" ability has one per result line (and the next region number after it is skipped, as on
 * official cards), a "choose one-" ability one per option. Box i of a card is for region i.
 *
 * Shared between the game server (Card) and the client (the card maker), like api.ts: keep the copy in
 * front-astro/src/shared/ identical. It has no dependencies (but api.ts's types).
 */
import type { SerializedTranslation } from "./api";

export interface TextRegion {
  startIndex: number;
  endIndex: number;
  /** The text the region is for: an ability, a roll's results, an option. */
  description: string;
}

/**
 * The regions of each ability, or why the text can't be cut into regions (a line break the engine doesn't read): `error`
 * in English, for the engine's errors and logs, and `issue`, the same as a message for authors (customIssues, rendered by
 * the client with translateError).
 */
export function cardTextRegions(effectOutcomes: readonly string[]): { ranges: TextRegion[][] } | { error: string; issue: SerializedTranslation } {
  let id = 0;
  const ranges: TextRegion[][] = [];
  for (const effect of effectOutcomes) {
    if (!effect.includes("\n")) {
      ranges.push([{ startIndex: id, endIndex: id, description: effect }]);
      id++;
      continue;
    }
    const lines = effect.split("\n");
    const lower = effect.toLowerCase();
    // "Roll 3 times!-" (QWOP), "roll 3 times-" (the catalogue)
    if (lower.includes("roll-") || lower.includes("rolls-") || lower.includes("instead-") || /times!?-\n/.test(lower)) {
      // A line break separates "roll-" from its first result, without a separator.
      if (lines.length === 2) ranges.push([{ startIndex: id, endIndex: id, description: lines[0]! }]);
      else ranges.push([{ startIndex: id, endIndex: id + lines.length - 2, description: effect }]);
      id += lines.length;
    } else if (lower.includes("choose one-")) {
      const options: TextRegion[] = [];
      // The options follow the "choose one-" line (the cost may be on its own line before it).
      for (let i = lines.findIndex((l) => l.toLowerCase().includes("choose one-")) + 1; i < lines.length; i++) {
        options.push({ startIndex: id, endIndex: id, description: lines[i]! });
        id++;
      }
      ranges.push(options);
    } else if (effect.includes("-\n") && !effect.includes("whiff-\n") && !/rolls \d+ times-\n/.test(effect)) {
      // Any number of times: Magic Marker can change it.
      return {
        error: `Effect outcome "${effect}" has a newline but is not a roll or choose one effect.`,
        issue: { key: "customIssues.textRegions.newline", interpolates: { effect } },
      };
    } else {
      ranges.push([{ startIndex: id, endIndex: id, description: effect }]);
      id++;
    }
  }
  return { ranges };
}

/** How many boxes the card has: one per region number, the skipped ones included. */
export function textRegionCount(ranges: readonly TextRegion[][]): number {
  const ends = ranges.flat().map((range) => range.endIndex);
  return ends.length === 0 ? 0 : Math.max(...ends) + 1;
}
