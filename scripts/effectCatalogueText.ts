/**
 * How an official ability's text is compared with the text the effect catalogue renders (CUSTOM_CARDS_PLAN.md §4.3):
 * case, dice symbols, "+" before numbers, spacing and layout aside. Used by scripts/effectCatalogueCoverage.ts and the
 * catalogue test (src/tests/catalogueRebuilt.ts).
 */

/** Lowercase, without what the parser ignores ("[Tap Effect] " in front, "!", "+" before a number, spacing). */
export function normalize(text: string): string {
    return text.toLowerCase()
        .replace(/^\[(tap|paid|curse) effect\] /, "")
        .replaceAll("!", "")
        .replace(/[❶➀]/g, "1").replace(/[❷➁]/g, "2").replace(/[❸➂]/g, "3").replace(/[❹➃]/g, "4").replace(/[❺➄]/g, "5").replace(/[❻➅]/g, "6")
        .replace(/\+(?=\d)/g, "")
        .replace(/[’]/g, "'")
        .replace(/[ \t]+/g, " ")
        .replace(/ *\n */g, "\n")
        .replace(/ +([.,:])/g, "$1")
        // Inside quotes ("becomes an item with "+1 [HP] ""): spacing, and a period at the end of the ability.
        .replace(/"([^"\n]*)"/g, (_, inside: string) => `"${inside.trim().replace(/\.$/, "")}"`)
        .trim()
        .replace(/\.$/, "");
}

/** The same text but for layout: a line break after a cost's ":", a period at the end of a roll's or option's line. */
export function layoutFree(text: string): string {
    return normalize(text).replace(/:\n/g, ": ").replace(/\.(?=\n)/g, "");
}
