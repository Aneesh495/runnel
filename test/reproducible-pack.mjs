import {gunzipSync} from "node:zlib";
import {createHash} from "node:crypto";
import {spawnSync} from "node:child_process";
import {mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from "node:fs";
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
  // Walk normal npm tar headers so two equal archives cannot certify an
  // empty package, a corrupt header, or a member truncated into padding.
  const invalid = message => { throw new Error("invalid release tarball: " + message); };
  const octal = field => {
    const text = field.toString("ascii").replace(/\0.*$/s, "").trim();
    if (!/^[0-7]+$/.test(text)) invalid("invalid tar numeric field");
    const result = Number.parseInt(text, 8);
    if (!Number.isSafeInteger(result)) invalid("tar numeric field too large");
    return result;
  };
  let offset = 0, members = 0;
  while (offset < contents.length) {
    const header = contents.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) {
      if (contents.length - offset < 1024 || contents.subarray(offset).some(byte => byte !== 0))
        invalid("invalid tar terminator");
      if (!members) invalid("empty tar archive");
      break;
    }
    const stored = octal(header.subarray(148, 156));
    const actual = header.reduce((sum, byte, i) => sum + (i >= 148 && i < 156 ? 32 : byte), 0);
    if (actual !== stored) invalid("tar header checksum mismatch");
    const length = octal(header.subarray(124, 136));
    const next = offset + 512 + Math.ceil(length / 512) * 512;
    if (!Number.isSafeInteger(next) || next > contents.length - 1024)
      invalid("truncated tar member");
    members += 1;
    offset = next;
  }
  return {sha256: digest(before), size: before.length};
}

// Validate an existing, independently built archive before installing it.
// The checkout commit comes from the caller's independent Git checkout.
export function verifyPackReceipt(dir, expectedCommit, expectedArchive) {
  const names = readdirSync(dir, {withFileTypes: true});
  const expected = [expectedArchive, "SHA256SUMS", "receipt.json"].sort();
  if (names.some(entry => !entry.isFile()) ||
      JSON.stringify(names.map(entry => entry.name).sort()) !== JSON.stringify(expected)) {
    throw new Error("unexpected verified package artifact members");
  }
  const bytes = readFileSync(join(dir, expectedArchive));
  const receipt = JSON.parse(readFileSync(join(dir, "receipt.json"), "utf8"));
  const actual = {version: 1, commit: expectedCommit, archive: expectedArchive,
    ...compareArchives(bytes, bytes)};
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt) ||
      JSON.stringify(Object.keys(receipt).sort()) !== JSON.stringify(Object.keys(actual).sort()) ||
      Object.entries(actual).some(([key, value]) => receipt[key] !== value)) {
    throw new Error("verified package receipt does not match checkout and archive");
  }
  if (readFileSync(join(dir, "SHA256SUMS"), "utf8") !== actual.sha256 + "  " + expectedArchive + "\n") {
    throw new Error("verified package checksum does not match archive");
  }
  return actual;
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

export function reproduciblePack(root, output = null) {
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
    const result = {version: 1, commit, archive: a.filename, ...compareArchives(a.bytes, b.bytes)};
    if (output !== null) {
      mkdirSync(output, {recursive: false});
      writeFileSync(join(output, result.archive), a.bytes, {flag: "wx"});
      writeFileSync(join(output, "SHA256SUMS"), result.sha256 + "  " + result.archive + "\n", {flag: "wx"});
      writeFileSync(join(output, "receipt.json"), JSON.stringify(result, null, 2) + "\n", {flag: "wx"});
    }
    return result;
  } finally {
    rmSync(scratch, {recursive: true, force: true});
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const root = resolve(import.meta.dirname, "..");
    const args = process.argv.slice(2);
    if (args.length && (args.length !== 2 || args[0] !== "--output"))
      throw new Error("expected no arguments or --output NEW_DIRECTORY");
    const output = args.length ? resolve(args[1]) : null;
    if (output !== null && (output === root || output.startsWith(root + "/")))
      throw new Error("release output must be outside the source checkout");
    console.log(JSON.stringify(reproduciblePack(root, output), null, 2));
  } catch (error) {
    console.error(`verify:pack: ${error.message}`);
    process.exitCode = 1;
  }
}
