import assert from "node:assert/strict";
import {test} from "node:test";
import {namedCases} from "../src/AnalysisFixtures.res.mjs";

for (const [name, passes] of namedCases()) {
  test(name, () => assert.equal(passes, true));
}

test("the workflow demo explains both the direct block and the downstream wait", async () => {
  const {savedRunDemo} = await import("../src/AnalysisFixtures.res.mjs");
  assert.equal(savedRunDemo(), "publish: blocked by test; awaiting scan; no outcome recorded. archive: waiting on publish.");
});
