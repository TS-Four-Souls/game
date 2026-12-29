/**
 * How much of the official cards the effect catalogue can build (CUSTOM_CARDS_PLAN.md §4.3): each official ability is
 * read back into a catalogue tree, validated for its kind of card, and rendered; it counts when the rendered text is the
 * official text (case, dice symbols, "+" before numbers, spacing and layout aside: a line break after a cost, a period
 * at the end of a line).
 *
 *   bun scripts/effectCatalogueCoverage.ts [--list] [--trees=slug,…]
 *     --list: print each ability that can't be built, with why; --trees: the tree that builds each ability of these cards
 */
import { readdirSync, readFileSync } from "fs";
import { layoutFree, normalize } from "./effectCatalogueText";
import {
    ALL_LEAVES as LEAVES, cardKind, CONDITIONS, COSTS, renderAbility, SOUL_TEXT, TRIGGERS, validateAbility, validateCard,
    type AbilityNode, type CardKind, type Chosen, type EffectNode, type Leaf,
} from "../src/shared/effectCatalogue";
import { englishMessage } from "../src/utils/englishMessages";

/* Matching texts with numbers */

function escape(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A regex for a catalogue text: {i} is a number, the rest as written (normalized). */
function pattern(text: string): RegExp {
    const parts = normalize(text).replace(/\+(?=\{)/g, "").split(/(\{\d+\})/);
    return new RegExp(`^${parts.map(p => /^\{\d+\}$/.test(p) ? "(\\d+(?:st|nd|rd|th)?)" : escape(p)).join("")}$`);
}

const num = (s: string) => Number.parseInt(s, 10);
const leafPatterns = LEAVES.map(l => [l, pattern(l.text)] as const);
// "Remove 1 counter from this" (renderCost).
const costPatterns = COSTS.map(c => [c, new RegExp(pattern(c.text).source.replace("counters", "counters?"))] as const);

function matchLeaves(text: string): EffectNode[] {
    const t = normalize(text);
    const out: EffectNode[] = [];
    for (const [leaf, re] of leafPatterns) {
        const m = re.exec(t);
        if (m) out.push({ kind: "leaf", id: leaf.id, n: m.slice(1).map(num) });
    }
    return out;
}

function matchStatics(text: string): AbilityNode[] {
    return matchLeaves(text).flatMap(l => l.kind === "leaf" && (LEAVES.find(x => x.id === l.id) as Leaf).kind === "static" ? [{ kind: "static", id: l.id, n: l.n } as AbilityNode] : []);
}

/* Reading an effect back into trees (every reading, a few levels deep) */

const LIMIT = 40;

/** A leaf, or leaves one after the other, the last maybe two joined another way (as the validator allows). */
const isLine = (n: EffectNode): boolean => n.kind === "leaf" || n.kind === "becomesItem" || (n.kind === "sequence" && n.parts.every((p, i) => p.kind === "leaf" || (i === n.parts.length - 1 && isLine(p))));

/** The readings of an option or a roll's result: a leaf, or leaves one after the other (what the validator allows there). */
function readLine(text: string, depth: number): EffectNode[] {
    return readEffect(text, depth + 1).filter(isLine);
}

/** Every way to pick one reading per line, at most LIMIT of them. */
function product(lines: EffectNode[][]): EffectNode[][] {
    let out: EffectNode[][] = [[]];
    for (const readings of lines) out = out.flatMap(picked => readings.map(r => [...picked, r])).slice(0, LIMIT);
    return out;
}

function readEffect(text: string, depth = 0): EffectNode[] {
    const t = normalize(text);
    if (depth > 4) return [];
    const out: EffectNode[] = [...matchLeaves(t)];
    const more = (nodes: EffectNode[]) => { for (const n of nodes) if (out.length < LIMIT) out.push(n); };
    if (t.startsWith("you may ")) more(readEffect(t.slice(8), depth + 1).map(effect => ({ kind: "youMay", effect })));
    if (t.startsWith("choose one-\n")) {
        const options = t.slice(12).split("\n").map(l => readLine(l.replace(/\.$/, ""), depth));
        for (const picked of product(options)) more([{ kind: "chooseOne", options: picked }]);
    }
    const times = /^roll (\d) times-\n/.exec(t);
    for (const [prefix, by] of [["roll-\n", undefined], ["the active player rolls-\n", "activePlayer"], [times?.[0] ?? "-", undefined]] as const) {
        if (!t.startsWith(prefix)) continue;
        const n = prefix === times?.[0] ? num(times[1]!) : undefined;
        // "5-6: This becomes an item with "…"\nGain it.": the last line is the result's (Pills!).
        const texts: string[] = [];
        for (const line of t.slice(prefix.length).split("\n"))
            if (texts.length > 0 && /becomes an item with "[^"]*"$/.test(texts.at(-1)!) && /^gain it\.?$/.test(line.trim())) texts[texts.length - 1] += `\n${line}`;
            else texts.push(line);
        const lines = texts.map(line => /^(\d)(?:-(\d))?: ([\s\S]*)$/.exec(line.trim()));
        if (!lines.every(Boolean)) continue;
        const readings = lines.map(m => readLine(m![3]!.replace(/\.$/, ""), depth));
        for (const picked of product(readings))
            more([{ kind: "roll", by, ...(n ? { times: n } : {}), results: picked.map((effect, i) => ({ from: num(lines[i]![1]!), to: num(lines[i]![2] ?? lines[i]![1]!), effect })) }]);
    }
    const choices: [string, Chosen, "then" | "period"][] = [
        ["choose a player or monster, then ", "playerOrMonster", "then"], ["choose a player or monster. ", "playerOrMonster", "period"],
        ["choose a player, then ", "player", "then"], ["choose a player. ", "player", "period"], ["choose another player. ", "anotherPlayer", "period"],
    ];
    for (const [prefix, who, link] of choices) {
        if (!t.startsWith(prefix)) continue;
        const rest = t.slice(prefix.length);
        more(readEffect(rest, depth + 1).map(effect => ({ kind: "choose", who, link, effect })));
        if (rest.startsWith("they ")) more(matchLeaves(rest.slice(5).replace(/\bthey\b/g, "you")).map(effect => ({ kind: "choose", who, link, effect, they: true })));
    }
    // Texts that take all that follows them.
    for (const [prefix, played] of [["at the end of the turn, ", false], ["at the end of the turn this was played, ", true]] as const)
        if (t.startsWith(prefix)) more(readEffect(t.slice(prefix.length), depth + 1).map(effect => ({ kind: "atEndOfTurn", ...(played ? { played } : {}), effect })));
    const till = /^till end of turn, each time a player rolls an attack roll of (\d) or (\d), /.exec(t);
    if (till) more(readEffect(t.slice(till[0].length), depth + 1).map(effect => ({ kind: "tillEndOfTurn", n: [num(till[1]!), num(till[2]!)], effect })));
    for (const c of CONDITIONS)
        if (t.startsWith(c.text)) more(readEffect(t.slice(c.text.length), depth + 1).map(effect => ({ kind: "condition", id: c.id, effect })));
    // "This becomes an item with "…"", worded for a loot card, an event or a monster.
    const item = /^(this|it) becomes an item with "([^"]*)"([\s\S]*)$/.exec(t);
    if (item) {
        const [, pronoun, ability, tail] = item;
        const tails: [string, "loot" | "event" | "monster", boolean][] = [
            ["\ngain it", "loot", false], [" and loses all other abilities. gain it", "event", false],
            [" and loses all other abilities. the active player gains it", "monster", false], [" and loses all other abilities. the active player gains this", "monster", true],
        ];
        for (const [wording, card, it] of tails)
            if (tail === wording && (pronoun === "it") === it)
                more(readAbility(ability!, card === "loot" ? "trinket" : "item").map(a => ({ kind: "becomesItem", card, ability: a, ...(it ? { it } : {}) })));
    }
    for (const [sep, link] of [[". if you do, ", "ifYouDo"], [". otherwise, ", "otherwise"]] as const) {
        const i = t.indexOf(sep);
        if (i > 0) for (const first of readEffect(t.slice(0, i), depth + 1)) for (const second of readEffect(t.slice(i + sep.length), depth + 1))
            more([{ kind: "conditional", link, first, second }]);
    }
    for (const [sep, link] of [[", then ", "then"], [". ", "period"], [" and ", "and"]] as const) {
        let i = t.indexOf(sep);
        while (i > 0 && out.length < LIMIT) {
            const firsts = readEffect(t.slice(0, i), depth + 1).filter(n => link === "and" ? n.kind === "leaf" : n.kind !== "sequence" && n.kind !== "conditional");
            for (const first of firsts) for (const rest of readEffect(t.slice(i + sep.length), depth + 1)) {
                if (rest.kind === "conditional") continue;
                const parts = rest.kind === "sequence" && rest.link === link ? [first, ...rest.parts] : [first, rest];
                if (parts.length <= 4) more([{ kind: "sequence", link, parts }]);
            }
            i = t.indexOf(sep, i + 1);
        }
    }
    return out;
}

function readCost(text: string): ({ id: string; n: number[] })[] {
    const t = normalize(text);
    return costPatterns.flatMap(([c, re]) => { const m = re.exec(t); return m ? [{ id: c.id, n: m.slice(1).map(num) }] : []; });
}

function readAbility(raw: string, kind: CardKind): AbilityNode[] {
    const text = raw.replace(/\r/g, "");
    const lower = text.toLowerCase();
    if (lower.startsWith("[tap effect] ")) {
        const rest = text.slice(13);
        const firstLine = rest.split("\n")[0]!;
        if (firstLine.trim().endsWith(":")) {
            const body = rest.slice(firstLine.length + 1);
            return readCost(firstLine.trim().slice(0, -1)).flatMap(cost => readEffect(body).map(effect => ({ kind: "tap", cost, effect }) as AbilityNode));
        }
        return readEffect(rest).map(effect => ({ kind: "tap", effect }));
    }
    if (lower.startsWith("[paid effect] ")) {
        const rest = text.slice(14);
        const i = rest.indexOf(":");
        if (i < 0) return [];
        return readCost(rest.slice(0, i)).flatMap(cost => readEffect(rest.slice(i + 1)).map(effect => ({ kind: "paid", cost, effect }) as AbilityNode));
    }
    if (kind === "loot") return readEffect(text).map(effect => ({ kind: "play", effect }));
    if (kind === "event") return readEffect(text).map(effect => ({ kind: "event", effect }));
    // "[LV4 Effect] You have +1 [ATK].": a passive ability from that level on.
    const level = /^\[lv(\d+) effect\] /.exec(lower);
    if (level) return readAbility(text.slice(level[0].length), kind)
        .flatMap(ability => ability.kind === "static" || ability.kind === "trigger" ? [{ kind: "level", level: num(level[1]!), ability } as AbilityNode] : []);
    // "While you control this soul, …": a lasting ability or a trigger its controller has, as from an item.
    if (kind === "monster" && lower.startsWith(SOUL_TEXT)) return readAbility(text.slice(SOUL_TEXT.length), "item")
        .flatMap(ability => ability.kind === "static" || ability.kind === "trigger" ? [{ kind: "soul", ability } as AbilityNode] : []);
    const out: AbilityNode[] = matchStatics(text);
    const t = normalize(text);
    for (const trigger of TRIGGERS) {
        const prefix = normalize(trigger.text).replace(/[ ,]+$/, "");
        const re = new RegExp(`^${prefix.split(/(\{\d+\})/).map(p => /^\{\d+\}$/.test(p) ? "(\\d+)(?:st|nd|rd|th)?" : escape(p)).join("")}(?:,)? `);
        const m = re.exec(t);
        if (!m) continue;
        const rest = t.slice(m[0].length);
        // "They may …", "they must …": read as "you may …" (Trigger.theyMay).
        const readings = trigger.theyMay && /^(may|must) /.test(rest) ? readEffect(`you ${rest}`) : readEffect(rest);
        for (const effect of readings) out.push({ kind: "trigger", id: trigger.id, n: m.slice(1).map(num), effect });
    }
    return out;
}

/* Official cards */

/**
 * Official texts that differ from what the parser reads canonically by a typo or punctuation: counted apart. The
 * parser accepts some of them as written (it was made to); a custom card is written the canonical way.
 */
const WORDING_VARIANTS: [string, string][] = [
    ["expand monsters slots", "typo: \"monsters slots\""],
    ["expands monster slots", "typo: \"expands\""],
    ["\n3. loot 3.", "typo: \"3.\" for \"3:\""],
    ["4-5; you heal", "typo: \"4-5;\" for \"4-5:\""],
    ["at the start of your turn roll-", "no comma after the trigger"],
    ["when this enters play put", "no comma after the trigger"],
    ["at the start of your turn each player", "no comma after the trigger"],
    ["treasure deck, you may put it on the bottom", "a comma for a period"],
    ["gain 1 treasure, put a counter on this, then", "a list with commas: \"A, B, then C\""],
    ["each time you would deal damage while you control this soul", "word order: \"while you control this soul\" inside the trigger"],
];
const wordingVariant = (text: string): string | undefined => WORDING_VARIANTS.find(([part]) => normalize(text).includes(part))?.[1];

/** Official abilities the catalogue leaves out by decision (CUSTOM_CARDS_PLAN.md §4.3): counted apart. */
const DROPPED: [string, string][] = [
    ["named ", "names an official card"],
    ["in its name", "a word in a card's name"],
];
const dropped = (text: string): string | undefined => DROPPED.find(([part]) => normalize(text).includes(part))?.[1];

interface Row { slug: string; kind: CardKind; text: string; built: boolean; why?: string; tree?: AbilityNode }

const ENTERS_AS_ITEM = normalize(renderAbility({ kind: "entersAsItem" }));
const dir = "data/cards";
const rows: Row[] = [];
for (const file of readdirSync(dir).filter(f => f.endsWith(".json"))) {
    const card = JSON.parse(readFileSync(`${dir}/${file}`, "utf8"));
    if (card.type === "bsoul") continue; // custom cards don't have bonus souls
    const kind = cardKind({ type: card.type === "eternal" || card.type === "character" ? "treasure" : card.type, subtype: card.subtype, trinket: card.trinket });
    const abilities: string[] = card.effectOutcome ?? [];
    // An event that becomes an item as it enters play (Golden Idol): its other abilities are the item's (abilityKind).
    const entersAsItem = kind === "event" && abilities.some(text => normalize(text) === ENTERS_AS_ITEM);
    const cardRows = abilities.map((text): Row => {
        // A curse's first line is its curse, read as a passive ability of the player it curses.
        const own = entersAsItem && normalize(text) !== ENTERS_AS_ITEM ? "item" : kind;
        const trees = entersAsItem && own === kind ? [{ kind: "entersAsItem" } as AbilityNode] : readAbility(text, own);
        const valid = trees.filter(tree => validateAbility(tree, own).length === 0);
        const exact = valid.find(tree => layoutFree(renderAbility(tree)) === layoutFree(text));
        const why = exact ? undefined
            : trees.length === 0 ? "no reading in catalogue blocks"
            : valid.length === 0 ? `refused: ${[...new Set(trees.flatMap(t => validateAbility(t, own).map(x => englishMessage(x.message))))].slice(0, 2).join(" / ")}`
            : `renders differently: ${JSON.stringify(renderAbility(valid[0]!)).slice(0, 120)}`;
        return { slug: card.slug, kind, text, built: exact !== undefined, why, tree: exact };
    });
    // What the abilities need from each other ("[LV4 Effect]" on a card that levels up), among those built.
    const built = cardRows.filter(r => r.tree);
    for (const issue of validateCard(built.map(r => r.tree!), kind)) {
        const row = built[issue.path[0] as number]!;
        row.built = false;
        row.why = `refused by the card: ${englishMessage(issue.message)}`;
    }
    rows.push(...cardRows);
}

const byKind = new Map<CardKind, [number, number]>();
for (const r of rows) {
    const [b, t] = byKind.get(r.kind) ?? [0, 0];
    byKind.set(r.kind, [b + (r.built ? 1 : 0), t + 1]);
}
const built = rows.filter(r => r.built).length;
console.log(`${built} of ${rows.length} official abilities can be built (the same text but for layout, ${(100 * built / rows.length).toFixed(1)}%)`);
for (const [kind, [b, t]] of [...byKind].sort()) console.log(`  ${kind.padEnd(8)} ${b}/${t}`);
const reasons = new Map<string, number>();
const apart = (r: Row): string | undefined => wordingVariant(r.text) ? "official typo, punctuation or word order" : dropped(r.text) ? "dropped by decision" : undefined;
for (const r of rows) if (!r.built) { const k = apart(r) ?? r.why!.replace(/:.*/, ""); reasons.set(k, (reasons.get(k) ?? 0) + 1); }
console.log("Not built:", Object.fromEntries(reasons));
const variants = rows.filter(r => !r.built && wordingVariant(r.text)).length;
console.log(`Without the official typos, punctuation and word order variants: ${built} of ${rows.length - variants} (${(100 * built / (rows.length - variants)).toFixed(1)}%)`);
const decided = rows.filter(r => !r.built && apart(r)).length;
console.log(`Without them and the abilities dropped by decision: ${built} of ${rows.length - decided} (${(100 * built / (rows.length - decided)).toFixed(1)}%)`);
if (process.argv.includes("--list"))
    for (const r of rows.filter(r => !r.built)) console.log(`${r.slug} [${r.kind}] ${JSON.stringify(r.text).slice(0, 140)}\n    ${wordingVariant(r.text) ?? (dropped(r.text) ? `dropped: ${dropped(r.text)}` : r.why)}`);
// --trees=slug,slug: the tree that builds each ability of these cards (null where none does).
const treesOf = process.argv.find(a => a.startsWith("--trees="))?.slice("--trees=".length).split(",");
if (treesOf)
    for (const slug of treesOf) console.log(slug, JSON.stringify(rows.filter(r => r.slug === slug).map(r => r.built ? r.tree : null)));
