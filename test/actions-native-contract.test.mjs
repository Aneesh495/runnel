import assert from "node:assert/strict";
import {test} from "node:test";
import {namedCases} from "../src/ActionsImportFixtures.res.mjs";
import {inventory, project} from "../src/ActionsImport.res.mjs";
for (const [name, passes] of namedCases()) {
  test(name, () => assert.equal(passes, true));
}
test("native decoder rejects nonfinite JavaScript declarations", () => {
  const pages = [{total_count: 0, jobs: []}];
  for (const value of [NaN, Infinity, -Infinity]) {
    for (const decode of [inventory, project]) {
      assert.equal(decode(value, 1, pages).TAG, "Error");
      assert.equal(decode(101, value, pages).TAG, "Error");
    }
  }
});
