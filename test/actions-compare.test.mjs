import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {readFileSync, mkdtempSync, writeFileSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import test from "node:test";

const cli = fileURLToPath(new URL("../bin/runnel.mjs", import.meta.url));
const fixture = name => fileURLToPath(new URL("../examples/actions/" + name + ".json", import.meta.url));
const exec = (...args) => spawnSync(process.execPath, [cli, ...args], {encoding: "utf8", timeout: 8000});
const compare = (options = [], before = [fixture("page-1"), fixture("page-2")],
  afterMap = fixture("retry-map"), afterPage = fixture("retry-page")) =>
  exec("compare-actions", ...options, fixture("map"), ...before, "--", afterMap, afterPage);
const load = name => JSON.parse(readFileSync(fixture(name)));

test("pairs rerun jobs by logical identity and keeps queued distinct from success", () => {
  const out = compare();
  assert.equal(out.status, 0, out.stderr);
  const changes = JSON.parse(out.stdout).changes;
  const indexed = Object.fromEntries(changes.map(({id, ...delta}) => [id, delta]));
  assert.deepEqual(Object.keys(indexed).sort(), ["publish", "scan", "test"]);
  assert.deepEqual(indexed.test.observation, {before: "failure", after: "success"});
  assert.equal(indexed.publish.gate.after.state, "ready");
  assert.ok(!Object.hasOwn(indexed.publish, "observation"));
  assert.equal(compare([], [fixture("page-2"), fixture("page-1")]).stdout, out.stdout);
});

test("renders the rerun as separate recorded evidence and gate changes", () => {
  const out = compare(["--text"]);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /failure -> success/);
  assert.match(out.stdout, /gate: blocked by.*-> ready/);
});

test("names an incomplete before side and emits nothing", () => {
  const out = compare([], [fixture("page-1")]);
  assert.equal(out.status, 2, out.stderr);
  assert.equal(out.stdout, "");
  assert.match(out.stderr, /before: expected 4 unique observations, found 3/);
});

function revised(mapEdit, pageEdit, fn) {
  const dir = mkdtempSync(join(tmpdir(), "runnel-compare-actions-"));
  try {
    const map = load("retry-map"), page = load("retry-page");
    mapEdit(map);
    pageEdit(page);
    const m = join(dir, "map.json"), p = join(dir, "page.json");
    writeFileSync(m, JSON.stringify(map));
    writeFileSync(p, JSON.stringify(page));
    fn(compare([], [fixture("page-1"), fixture("page-2")], m, p));
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

test("refuses changed topology even when all matching observations are successful", () => {
  revised(m => { m.jobs.find(j => j.id === "publish").needs = ["scan"]; }, () => {}, out => {
    assert.equal(out.status, 2, out.stderr);
    assert.equal(out.stdout, "");
    assert.match(out.stderr, /incompatible workflow: "publish" dependencies differ/);
  });
});

test("refuses records from a different run even when the job graph matches", () => {
  revised(m => { m.run_id++; }, p => { p.jobs.forEach(j => j.run_id++); }, out => {
    assert.equal(out.status, 2, out.stderr);
    assert.equal(out.stdout, "");
    assert.match(out.stderr, /same run_id/);
  });
});

test("names an invalid after side and emits nothing", () => {
  revised(() => {}, p => { p.jobs[0].run_id++; }, out => {
    assert.equal(out.status, 2, out.stderr);
    assert.equal(out.stdout, "");
    assert.match(out.stderr, /after: .*run_id does not match/);
  });
});

test("short pagination advises collecting pages without assigning any job outcome", () => {
  revised(() => {}, p => { p.jobs.pop(); }, out => {
    assert.equal(out.status, 2, out.stderr);
    assert.equal(out.stdout, "");
    assert.match(out.stderr, /after: expected 4 unique observations, found 3/);
    assert.match(out.stderr, /capture is shorter than its advertised total; re-export all pages from the same attempt/);
  });
});

test("extra observations advise a coherent re-export, not an additional page", () => {
  revised(() => {}, p => { p.total_count--; }, out => {
    assert.equal(out.status, 2, out.stderr);
    assert.equal(out.stdout, "");
    assert.match(out.stderr, /expected 3 unique observations, found 4/);
    assert.match(out.stderr, /capture exceeds its advertised total; re-export one coherent attempt/);
  });
});

test("a complete page set missing a mapped job points to the logical ID, not to missing pagination", () => {
  revised(() => {}, p => { p.jobs.pop(); p.total_count--; }, out => {
    assert.equal(out.status, 2, out.stderr);
    assert.equal(out.stdout, "");
    assert.match(out.stderr, /missing observation for job 830104 \("publish"\)/);
    assert.match(out.stderr, /advertised total is satisfied; check the attempt and mapping/);
    assert.match(out.stderr, /absent is not skipped/);
  });
});

test("an explicit skipped row is recorded even when the modeled gate is ready", () => {
  revised(() => {}, p => {
    const publish = p.jobs.at(-1);
    publish.status = "completed";
    publish.conclusion = "skipped";
  }, out => {
    assert.equal(out.status, 0, out.stderr);
    const publish = JSON.parse(out.stdout).changes.find(j => j.id === "publish");
    assert.deepEqual(publish.observation, {before:"queued", after:"skipped"});
    assert.equal(publish.gate.after.state, "ready");
  });
});
