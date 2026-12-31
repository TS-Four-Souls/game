/**
 * What a fuzz problem is about, the same for every game it happens in (scripts/fuzzNight.ts groups problems by it).
 * Left out: what changes from game to game (the card's text, card ids, players, numbers) and the lines of the stack
 * (they move as the code changes): the message, and the function and file it was thrown from.
 */
export function problemSignature(problem: string): string {
    const [message = "", ...stack] = problem.split(" <- ");
    const text = message
        .replace(/"(?:[^"\\]|\\.)*"/g, "\"…\"") // a card's text, a value
        .replace(/\bcustom-fuzz\d+-c\d+/g, "c#") // a set's card by its slug (the set's seed in it)
        .replace(/\bc\d+\b/g, "c#") // a set's card
        .replace(/\b(Player|player) \d+\b/g, "player #")
        .replace(/\b\d+(\.\d+)?\b/g, "#")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 200);
    const frame = stack.map(l => /at (?:async )?([^\s(]+)? ?\(?[^()]*?([\w.-]+\.ts)/.exec(l)).find(m => m !== null);
    return frame ? `${text} @ ${frame[1] ?? "?"} (${frame[2]})` : text;
}
