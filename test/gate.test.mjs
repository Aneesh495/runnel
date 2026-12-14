import assert from "node:assert/strict";
import {test} from "node:test";
import {demo, namedCases} from "../src/GateFixtures.res.mjs";

for (const [name, passes] of namedCases()) {
  test(name, () => assert.equal(passes, true));
}
test("demo gives the blocker and the unresolved evidence", () => {
  assert.equal(demo(), "publish cannot pass its gate: macos failed; no status recorded for windows.");
});
