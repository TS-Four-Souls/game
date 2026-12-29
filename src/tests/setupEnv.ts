// Loaded before every test file (see bunfig.toml). The tests cover every card set,
// including the ones behind the USE_REQUIEM feature flag, so they must not depend
// on the developer's .env.
process.env.USE_REQUIEM = "true";
process.env.FORBIDDEN_PREFIXES = "";

// CATALOGUE_REBUILT=1: some official cards have the text the effect catalogue builds instead (catalogueRebuilt.ts).
if (process.env.CATALOGUE_REBUILT)
    await (await import("./catalogueRebuilt")).useRebuiltTexts();
