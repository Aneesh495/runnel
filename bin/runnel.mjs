#!/usr/bin/env node
import {readFileSync} from "node:fs";
import {explain} from "../src/Snapshot.res.mjs";

function main(args) {
  if (args.length !== 2 || args[0] !== "explain") {
    console.error("usage: runnel explain SNAPSHOT.json");
    return 64;
  }

  let bytes;
  try {
    bytes = readFileSync(args[1]);
  } catch (error) {
    console.error(`runnel: cannot read snapshot (${error.code ?? "I/O error"})`);
    return 2;
  }

  let text;
  try {
    text = new TextDecoder("utf-8", {fatal: true}).decode(bytes);
  } catch {
    console.error("runnel: snapshot is not valid UTF-8");
    return 2;
  }

  let snapshot;
  try {
    snapshot = JSON.parse(text);
  } catch {
    console.error("runnel: invalid JSON in snapshot");
    return 2;
  }

  const report = explain(snapshot);
  if (report.TAG === "Error") {
    console.error(`runnel: ${report._0}`);
    return 2;
  }
  process.stdout.write(JSON.stringify(report._0, null, 2) + "\n");
  return 0;
}

process.exitCode = main(process.argv.slice(2));
