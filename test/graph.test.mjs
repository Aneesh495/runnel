import assert from "node:assert/strict";
import {test} from "node:test";
import {namedCases} from "../src/GraphFixtures.res.mjs";

for (const [name, passes] of namedCases()) {
  test(name, () => assert.equal(passes, true));
}
