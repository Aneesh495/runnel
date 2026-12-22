import {gunzipSync} from "node:zlib";
import {createHash} from "node:crypto";
import {spawnSync} from "node:child_process";
import {mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join, resolve} from "node:path";
import {pathToFileURL} from "node:url";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");

export function compareArchives(before, after) {
  if (!before.equals(after)) {
    throw new Error(
      `independent tarballs differ: ${digest(before)} (${before.length} bytes) vs ` +
      `${digest(after)} (${after.length} bytes)`
    );
  }
  // Byte equality is insufficient if both pack invocations emitted truncated
  // gzip streams or data without the required tar end-of-archive blocks.
  let contents;
  try {
    contents = gunzipSync(before);
  } catch (error) {
    throw new Error("invalid release tarball: " + error.message);
  }
  if (contents.length < 1536 || contents.length % 512 !== 0 ||
      contents.subarray(-1024).some(byte => byte !== 0)) {
    throw new Error("invalid release tarball: missing aligned tar end blocks");
  }
  return {sha256: digest(before), size: before.length};
}

function run(command, args, cwd, env = process.env) {
  const result = spawnSync(command, args, {
    cwd, env, encoding: "utf8", timeout: 90_000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited ${result.status}\n${result.stderr}${result.stdout}`);
  }
  return result.stdout;
}

function reproduciblePack(root) {
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error("launch with npm --silent run verify:pack");
  if (run("git", ["status", "--porcelain", "--untracked-files=normal"], root)) {
    throw new Error("commit or stash changes before verifying the release tarball");
  }
  const commit = run("git", ["rev-parse", "HEAD"], root).trim();
  const scratch = mkdtempSync(join(tmpdir(), "runnel-reproducible-"));
  try {
    function build(label, timeZone) {
      const cwd = join(scratch, label, "checkout");
      const output = join(scratch, label, "dist");
      mkdirSync(output, {recursive: true});
      run("git", ["clone", "--no-local", "--quiet", "--no-checkout", root, cwd], root);
      run("git", ["checkout", "--quiet", "--detach", commit], cwd);
      const env = {...process.env, TZ: timeZone};
      run(process.execPath, [npm, "ci", "--offline", "--ignore-scripts", "--no-audit", "--no-fund"], cwd, env);
      // prepack may print build progress alongside npm's own stdout.
      // The fresh destination is the authority for what was actually packed.
      run(process.execPath, [npm, "pack", "--offline", "--pack-destination", output], cwd, env);
      const entries = readdirSync(output, {withFileTypes: true});
      if (entries.length !== 1 || !entries[0].isFile() || !entries[0].name.endsWith(".tgz")) {
        throw new Error("npm pack did not produce exactly one .tgz file");
      }
      const filename = entries[0].name;
      return {filename, bytes: readFileSync(join(output, filename))};
    }

    const a = build("first", "UTC");
    const b = build("second checkout", "Pacific/Honolulu");
    if (a.filename !== b.filename) throw new Error("independent archive names differ");
    return {version: 1, commit, archive: a.filename, ...compareArchives(a.bytes, b.bytes)};
  } finally {
    rmSync(scratch, {recursive: true, force: true});
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const root = resolve(import.meta.dirname, "..");
    console.log(JSON.stringify(reproduciblePack(root), null, 2));
  } catch (error) {
    console.error(`verify:pack: ${error.message}`);
    process.exitCode = 1;
  }
}
