// Builds a mutant x test matrix from a Stryker JSON report and finds tests
// that detect nothing or only what other tests also detect.
//
// Usage (from the root of a worktree you own, with a clean tree):
//   node test-matrix.mjs --report reports/mutation.json --out matrix.json
//     [--timeout 120] [--candidates names.txt] -- <test command printing TAP>
//
// - Re-applies every mutant Stryker reported as Killed, one at a time, by its
//   location and replacement, runs the test command, and records which
//   individual tests failed (Stryker's tap-runner only reports test files).
// - Restores each file from memory after its run, so the tree is unchanged.
// - --candidates: a file with one full test name per line ("suite > test").
//   Only these tests are judged; omit it to judge every test.
//
// The output is deterministic for a given report, tree and non-flaky tests:
// runs whose test command times out or fails without a failing test are
// recorded as "timeout"/"error" and left out of the judgement.
import fs from "node:fs";
import { spawnSync } from "node:child_process";

const argv = process.argv.slice(2);
const sep = argv.indexOf("--");
const opts = {};
for (let i = 0; i < (sep < 0 ? argv.length : sep); i += 2)
  opts[argv[i].replace(/^--/, "")] = argv[i + 1];
const command = sep < 0 ? "" : argv.slice(sep + 1).join(" ");
if (!opts.report || !opts.out || !command) {
  console.error(
    "usage: node test-matrix.mjs --report <stryker json> --out <json> [--timeout <s>] [--candidates <file>] -- <test command>",
  );
  process.exit(1);
}
const timeoutMs = Number(opts.timeout ?? 120) * 1000;

/** Leaf test results from node:test TAP, named "suite > test". */
function parseTap(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\s*)(not ok|ok) \d+ - (.*?)(?: # (SKIP|TODO).*)?$/.exec(line);
    if (m)
      rows.push({
        depth: m[1].length / 4,
        name: m[3].replace(/\\#/g, "#"),
        ok: m[2] === "ok",
        skipped: Boolean(m[4]),
      });
  }
  // WHY: node:test prints a suite's result line after its children, so a
  // row's parent is the next row with a smaller depth, and a row is a leaf
  // unless the row right before it is deeper (that row is its last child).
  return rows
    .map((r, i) => {
      const names = [r.name];
      for (let j = i + 1, d = r.depth; j < rows.length && d > 0; j++)
        if (rows[j].depth < d) {
          names.unshift(rows[j].name);
          d = rows[j].depth;
        }
      return { ...r, full: names.join(" > ") };
    })
    .filter((r, i, all) => i === 0 || all[i - 1].depth <= r.depth);
}

function runTests() {
  const r = spawnSync(command, {
    shell: true,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (r.error?.code === "ETIMEDOUT") return { timeout: true, tests: [] };
  return { timeout: false, status: r.status, tests: parseTap(r.stdout ?? "") };
}

/** Offset of a Stryker location (1-based line and column). */
function offset(src, { line, column }) {
  let pos = 0;
  for (let l = 1; l < line; l++) pos = src.indexOf("\n", pos) + 1;
  return pos + column - 1;
}

const baseline = runTests();
const passed = baseline.tests
  .filter((t) => t.ok && !t.skipped)
  .map((t) => t.full);
if (baseline.timeout || baseline.status !== 0 || passed.length === 0) {
  console.error("baseline run must pass and print TAP; fix that first.");
  process.exit(1);
}

const report = JSON.parse(fs.readFileSync(opts.report, "utf8"));
const mutants = [];
for (const [file, entry] of Object.entries(report.files))
  for (const m of entry.mutants)
    if (m.status === "Killed") mutants.push({ file, ...m });

const results = [];
for (const m of mutants) {
  const original = fs.readFileSync(m.file, "utf8");
  const start = offset(original, m.location.start);
  const end = offset(original, m.location.end);
  fs.writeFileSync(
    m.file,
    original.slice(0, start) + m.replacement + original.slice(end),
  );
  let r;
  try {
    r = runTests();
  } finally {
    fs.writeFileSync(m.file, original);
  }
  const killedBy = r.tests
    .filter((t) => !t.ok && !t.skipped)
    .map((t) => t.full);
  const status = r.timeout
    ? "timeout"
    : r.status === 0
      ? "survived"
      : killedBy.length > 0
        ? "killed"
        : "error";
  results.push({
    id: m.id,
    file: m.file,
    line: m.location.start.line,
    mutator: m.mutatorName,
    replacement: m.replacement,
    status,
    killedBy,
  });
  console.log(
    `${m.file}:${m.location.start.line} #${m.id} ${status} ${killedBy.length}`,
  );
}

const candidates = opts.candidates
  ? fs.readFileSync(opts.candidates, "utf8").split(/\r?\n/).filter(Boolean)
  : passed;
const usable = results.filter((r) => r.status === "killed");
const kills = new Map(passed.map((t) => [t, new Set()]));
for (const r of usable) for (const t of r.killedBy) kills.get(t)?.add(r.id);

const detectsNothing = candidates.filter(
  (t) => (kills.get(t)?.size ?? 0) === 0,
);
const subsumed = [];
for (const t of candidates) {
  const mine = kills.get(t);
  if (!mine || mine.size === 0) continue;
  for (const [other, theirs] of kills) {
    if (other === t || theirs.size < mine.size) continue;
    if ([...mine].every((id) => theirs.has(id))) {
      subsumed.push({ test: t, by: other, equal: theirs.size === mine.size });
      break;
    }
  }
}

fs.writeFileSync(
  opts.out,
  JSON.stringify(
    {
      tests: passed.length,
      mutants: results.length,
      excluded: results
        .filter((r) => r.status !== "killed")
        .map((r) => ({ id: r.id, status: r.status })),
      detectsNothing,
      subsumed,
      results,
    },
    null,
    2,
  ),
);
console.log(
  `tests=${passed.length} mutants=${results.length} detectsNothing=${detectsNothing.length} subsumed=${subsumed.length}`,
);
