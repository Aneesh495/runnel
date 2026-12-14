#!/usr/bin/env node
import {readFileSync} from "node:fs";
import * as actions from "../src/ActionsImport.res.mjs";
import {compare, compareText, explain, explainText, trace, traceText} from "../src/Snapshot.res.mjs";

// Quotes are added by ReScript. Escape any remaining nonprinting characters
// from job IDs before writing into a terminal. Only report row breaks survive.
const terminalSafe = text => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
  char => char === "\n" ? char : `\\u{${char.codePointAt(0).toString(16)}}`);

function readSnapshot(file) {
  let bytes;
  try {
    bytes = readFileSync(file);
  } catch (error) {
    return {error: `cannot read snapshot (${error.code ?? "I/O error"})`};
  }
  let text;
  try {
    text = new TextDecoder("utf-8", {fatal: true}).decode(bytes);
  } catch {
    return {error: "snapshot is not valid UTF-8"};
  }
  try {
    return {value: JSON.parse(text)};
  } catch {
    return {error: "invalid JSON in snapshot"};
  }
}

function fail(message, textMode = false) {
  console.error(`runnel: ${textMode ? terminalSafe(message) : message}`);
  return 2;
}

function print(report, textMode = false) {
  if (report.TAG === "Error") return fail(report._0, textMode);
  process.stdout.write((textMode ? terminalSafe(report._0) : JSON.stringify(report._0, null, 2)) + "\n");
  return 0;
}

function readCapture([mapFile, ...pageFiles]) {
  const map = readSnapshot(mapFile);
  if (map.error) return {error: `mapping: ${map.error}`};
  const pages = [];
  for (const [i, file] of pageFiles.entries()) {
    const page = readSnapshot(file);
    if (page.error) return {error: `page ${i + 1}: ${page.error}`};
    pages.push(page.value);
  }
  return {map: map.value, pages};
}

function main(args) {
  if (args[0] === "import-actions" && args.length >= 3) {
    const capture = readCapture(args.slice(1));
    if (capture.error) return fail(capture.error, true);
    const result = actions.run(capture.map, capture.pages);
    return result.TAG === "Error" ? fail(result._0, true) : print(result);
  }
  if (args[0] === "compare-actions") {
    const textMode = args[1] === "--text";
    const files = args.slice(textMode ? 2 : 1);
    const split = files.indexOf("--");
    if (split < 2 || files.length - split < 3 || split !== files.lastIndexOf("--") ||
        files.includes("--text")) {
      console.error("usage: runnel compare-actions [--text] BEFORE_MAP BEFORE_PAGE... -- AFTER_MAP AFTER_PAGE...");
      return 64;
    }
    const before = readCapture(files.slice(0, split));
    if (before.error) return fail(`before: ${before.error}`, true);
    const after = readCapture(files.slice(split + 1));
    if (after.error) return fail(`after: ${after.error}`, true);
    const render = textMode ? actions.compareText : actions.compare;
    const result = render(before.map, before.pages, after.map, after.pages);
    return result.TAG === "Error" ? fail(result._0, true) : print(result, textMode);
  }
  const textMode = args.length === 3 && args[1] === "--text";
  if (args[0] === "explain" && (textMode || (args.length === 2 && args[1] !== "--text"))) {
    const snapshot = readSnapshot(args[textMode ? 2 : 1]);
    if (snapshot.error) return fail(snapshot.error, textMode);
    return print(textMode ? explainText(snapshot.value) : explain(snapshot.value), textMode);
  }
  const comparisonTextMode = args.length === 4 && args[1] === "--text";
  const captures = args.slice(comparisonTextMode ? 2 : 1);
  if (args[0] === "compare" && captures.length === 2 && !captures.includes("--text")) {
    const before = readSnapshot(captures[0]);
    if (before.error) return fail(`before: ${before.error}`, comparisonTextMode);
    const after = readSnapshot(captures[1]);
    if (after.error) return fail(`after: ${after.error}`, comparisonTextMode);
    const render = comparisonTextMode ? compareText : compare;
    return print(render(before.value, after.value), comparisonTextMode);
  }
  const traceTextMode = args.length === 4 && args[1] === "--text";
  if (args[0] === "trace" && (traceTextMode || (args.length === 3 && args[1] !== "--text"))) {
    const snapshot = readSnapshot(args[traceTextMode ? 2 : 1]);
    if (snapshot.error) return fail(snapshot.error, true);
    const render = traceTextMode ? traceText : trace;
    const report = render(snapshot.value, args[traceTextMode ? 3 : 2]);
    return report.TAG === "Error" ? fail(report._0, true) : print(report, traceTextMode);
  }
  console.error("usage: runnel explain [--text] SNAPSHOT.json | runnel compare [--text] BEFORE.json AFTER.json | runnel trace [--text] SNAPSHOT.json JOB_ID | runnel import-actions MAP.json PAGE.json [PAGE.json ...] | runnel compare-actions [--text] BEFORE_MAP BEFORE_PAGE... -- AFTER_MAP AFTER_PAGE...");
  return 64;
}

process.exitCode = main(process.argv.slice(2));
