// Loaded before every test file (see bunfig.toml). The tests cover every card set,
// including the ones behind the USE_REQUIEM feature flag, so they must not depend
// on the developer's .env.
process.env.USE_REQUIEM = "true";
process.env.FORBIDDEN_PREFIXES = "";

// CATALOGUE_REBUILT=1: some official cards have the text the effect catalogue builds instead (catalogueRebuilt.ts).
if (process.env.CATALOGUE_REBUILT)
    await (await import("./catalogueRebuilt")).useRebuiltTexts();

// A card put into a zone while still in another the game must take it out of (see ZoneMarker.enter) fails the test
// it happened in. A test that does it on purpose takes them (zoneConflicts.splice(0)). (Preloaded by a script, outside
// the test runner: no test to fail.)
const { afterEach } = await import("bun:test");
const { zoneConflicts } = await import("../models/zones");
try {
    afterEach(() => {
        const found = zoneConflicts.splice(0);
        if (found.length > 0) throw new Error(`${found.length} zone conflict(s):\n${found.join("\n")}`);
    });
} catch { /* not run by bun test */ }
