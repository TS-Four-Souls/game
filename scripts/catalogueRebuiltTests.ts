/**
 * The test files about the official cards rebuilt with the effect catalogue (src/tests/catalogueRebuilt.ts), to run them
 * on the catalogue's text:
 *
 *   CATALOGUE_REBUILT=1 bun test $(bun scripts/catalogueRebuiltTests.ts)
 */
import { REBUILT } from "../src/tests/catalogueRebuilt";

console.log([...new Set(REBUILT.flatMap(r => r.tests))].sort().join(" "));
