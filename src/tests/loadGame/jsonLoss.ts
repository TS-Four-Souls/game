/**
 * A save is sent to the client as JSON text (saveGame: JSON.stringify) and loaded from it (loadGame: JSON.parse).
 * Lists the values of a log that do not survive that trip unchanged, as paths: undefined in an array (becomes null),
 * NaN and ±Infinity (become null), functions and symbols (dropped), bigints and cycles (JSON.stringify throws),
 * and objects that are not plain (Map, Set, Date, class instances: they lose their prototype or their content).
 * A property whose value is undefined is dropped too: listed only with keepUndefinedProperties false.
 */
export function jsonLosses(value: unknown, keepUndefinedProperties = true, path = "$", out: string[] = [], seen = new Set<object>(), max = 10): string[] {
    if (out.length >= max) return out;
    switch (typeof value) {
        case "number":
            if (!Number.isFinite(value)) out.push(`${path}: ${value}`);
            return out;
        case "bigint": case "function": case "symbol":
            out.push(`${path}: ${typeof value}`);
            return out;
        case "object":
            break;
        default:
            return out;
    }
    if (value === null) return out;
    if (seen.has(value)) { out.push(`${path}: cycle`); return out; }
    seen.add(value);
    if (Array.isArray(value)) {
        value.forEach((item, index) => {
            if (item === undefined) out.push(`${path}[${index}]: undefined in an array`);
            else jsonLosses(item, keepUndefinedProperties, `${path}[${index}]`, out, seen, max);
        });
    } else {
        const proto = Object.getPrototypeOf(value);
        if (proto !== Object.prototype && proto !== null) {
            out.push(`${path}: ${proto?.constructor?.name ?? "object"} instance`);
        } else {
            for (const [key, item] of Object.entries(value)) {
                if (item === undefined) { if (!keepUndefinedProperties) out.push(`${path}.${key}: undefined property`); }
                else jsonLosses(item, keepUndefinedProperties, `${path}.${key}`, out, seen, max);
            }
        }
    }
    seen.delete(value);
    return out;
}

/** The log as the client receives it from saveGame and sends it back to loadGame. */
export function throughJson<T>(log: T): T {
    return JSON.parse(JSON.stringify(log, null, 2)) as T;
}
