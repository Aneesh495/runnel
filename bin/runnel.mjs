#!/usr/bin/env node
import {readFileSync} from "node:fs";
import {explain, explainText} from "../src/Snapshot.res.mjs";

// Quotes are added by ReScript. Escape any remaining nonprinting characters
// from job IDs before writing into a terminal. Only report row breaks survive.
const terminalSafe = text => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
  char => char === "\n" ? char : `\\u{${char.codePointAt(0).toString(16)}}`);

function main(args) {
  const textMode = args.length === 3 && args[1] === "--text";
  if (args[0] !== "explain" || (!textMode && (args.length !== 2 || args[1] === "--text"))) {
    console.error("usage: runnel explain [--text] SNAPSHOT.json");
    return 64;
  }

  let bytes;
  try {
    bytes = readFileSync(args[textMode ? 2 : 1]);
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

  const report = textMode ? explainText(snapshot) : explain(snapshot);
  if (report.TAG === "Error") {
    console.error(`runnel: ${textMode ? terminalSafe(report._0) : report._0}`);
    return 2;
  }
  process.stdout.write((textMode ? terminalSafe(report._0) : JSON.stringify(report._0, null, 2)) + "\n");
  return 0;
}

process.exitCode = main(process.argv.slice(2));
