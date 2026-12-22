// Loaded before every test file (see bunfig.toml). The tests cover every card set,
// including the ones behind the USE_REQUIEM feature flag, so they must not depend
// on the developer's .env.
process.env.USE_REQUIEM = "true";
process.env.FORBIDDEN_PREFIXES = "";
