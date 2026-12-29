/**
 * How much of the official cards the effect catalogue can build (CUSTOM_CARDS_PLAN.md §4.3): each official ability is
 * read back into a catalogue tree, validated for its kind of card, and rendered; it counts when the rendered text is the
 * official text (case, dice symbols, "+" before numbers, spacing and layout aside: a line break after a cost, a period
 * at the end of a line).
 *
 *   bun scripts/effectCatalogueCoverage.ts [--list]     --list: print each ability that can't be built, with why
 */
import { readdirSync, readFileSync } from "fs";
import {
    ALL_LEAVES as LEAVES, cardKind, COSTS, renderAbility, TRIGGERS, validateAbility, validateCard,
    type AbilityNode, type CardKind, type Chosen, type EffectNode, type Leaf,
} from "../src/shared/effectCatalogue";

function normalize(text: string): string {
    return text.toLowerCase()
        .replace(/\[(tap|paid|curse) effect\] /g, "")
        .replaceAll("!", "")
        .replace(/[❶➀]/g, "1").replace(/[❷➁]/g, "2").replace(/[❸➂]/g, "3").replace(/[❹➃]/g, "4").replace(/[❺➄]/g, "5").replace(/[❻➅]/g, "6")
        .replace(/\+(?=\d)/g, "")
        .replace(/[’]/g, "'")
        .replace(/[ \t]+/g, " ")
        .replace(/ *\n */g, "\n")
        .replace(/ +([.,:])/g, "$1")
        .trim()
        .replace(/\.$/, "");
}

/** The same text but for layout: a line break after a cost's ":", a period at the end of a roll's or option's line. */
function layoutFree(text: string): string {
    return normalize(text).replace(/:\n/g, ": ").replace(/\.(?=\n)/g, "");
}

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
const isLine = (n: EffectNode): boolean => n.kind === "leaf" || (n.kind === "sequence" && n.parts.every((p, i) => p.kind === "leaf" || (i === n.parts.length - 1 && isLine(p))));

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
        const lines = t.slice(prefix.length).split("\n").map(line => /^(\d)(?:-(\d))?: (.*)$/.exec(line.trim()));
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
];
const wordingVariant = (text: string): string | undefined => WORDING_VARIANTS.find(([part]) => normalize(text).includes(part))?.[1];


interface Row { slug: string; kind: CardKind; text: string; built: boolean; why?: string }

const dir = "data/cards";
const rows: Row[] = [];
for (const file of readdirSync(dir).filter(f => f.endsWith(".json"))) {
    const card = JSON.parse(readFileSync(`${dir}/${file}`, "utf8"));
    if (card.type === "bsoul") continue; // custom cards don't have bonus souls
    const kind = cardKind({ type: card.type === "eternal" || card.type === "character" ? "treasure" : card.type, subtype: card.subtype, trinket: card.trinket });
    const abilities: string[] = card.effectOutcome ?? [];
    const cardRows = abilities.map((text): Row & { tree?: AbilityNode } => {
        // A curse's first line is its curse, read as a passive ability of the player it curses.
        const trees = readAbility(text, kind);
        const valid = trees.filter(tree => validateAbility(tree, kind).length === 0);
        const exact = valid.find(tree => layoutFree(renderAbility(tree)) === layoutFree(text));
        const why = exact ? undefined
            : trees.length === 0 ? "no reading in catalogue blocks"
            : valid.length === 0 ? `refused: ${[...new Set(trees.flatMap(t => validateAbility(t, kind).map(x => x.message)))].slice(0, 2).join(" / ")}`
            : `renders differently: ${JSON.stringify(renderAbility(valid[0]!)).slice(0, 120)}`;
        return { slug: card.slug, kind, text, built: exact !== undefined, why, tree: exact };
    });
    // What the abilities need from each other ("[LV4 Effect]" on a card that levels up), among those built.
    const built = cardRows.filter(r => r.tree);
    for (const issue of validateCard(built.map(r => r.tree!), kind)) {
        const row = built[issue.path[0] as number]!;
        row.built = false;
        row.why = `refused by the card: ${issue.message}`;
    }
    for (const { tree, ...row } of cardRows) { void tree; rows.push(row); }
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
for (const r of rows) if (!r.built) { const k = wordingVariant(r.text) ? "official typo or punctuation" : r.why!.replace(/:.*/, ""); reasons.set(k, (reasons.get(k) ?? 0) + 1); }
console.log("Not built:", Object.fromEntries(reasons));
const variants = rows.filter(r => !r.built && wordingVariant(r.text)).length;
console.log(`Without the official typos and punctuation variants: ${built} of ${rows.length - variants} (${(100 * built / (rows.length - variants)).toFixed(1)}%)`);
if (process.argv.includes("--list"))
    for (const r of rows.filter(r => !r.built)) console.log(`${r.slug} [${r.kind}] ${JSON.stringify(r.text).slice(0, 140)}\n    ${wordingVariant(r.text) ?? r.why}`);
