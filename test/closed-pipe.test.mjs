import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {test} from "node:test";

const cli = fileURLToPath(new URL("../bin/runnel.mjs", import.meta.url));

// Read a few bytes, then close the pipe while the CLI is still writing.
function readPrefixThenClose(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], {stdio: ["ignore", "pipe", "pipe"]});
    let stderr = "";
    let stdout = "";
    let closed = false;
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.stdout.on("data", chunk => {
      stdout += chunk;
      if (!closed) {
        closed = true;
        child.stdout.destroy();
      }
    });
    child.on("error", reject);
    child.on("close", status => resolve({status, stderr, stdout}));
  });
}

test("a reader that closes the pipe early does not crash a large report", async () => {
  const dir = mkdtempSync(join(tmpdir(), "runnel-closed-pipe-"));
  try {
    const jobs = [];
    for (let i = 0; i < 3000; i++) {
      jobs.push({
        id: i < 20 ? "root" + i : "job" + i,
        needs: i < 20 ? [] : Array.from({length: 20}, (_, j) => "root" + j),
        condition: "all-succeeded",
        observation: i < 20 ? "failure" : "unknown",
      });
    }
    const file = join(dir, "wide.json");
    writeFileSync(file, JSON.stringify({version: 1, jobs}));
    for (const args of [["explain", file], ["explain", "--text", file], ["bottlenecks", "--json", file], ["downstream", file, "root0"]]) {
      const result = await readPrefixThenClose(args);
      assert.equal(result.status, 0, args.join(" ") + ": " + result.stderr);
      assert.equal(result.stderr, "", args.join(" "));
      assert.ok(result.stdout.length > 0, args.join(" "));
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
