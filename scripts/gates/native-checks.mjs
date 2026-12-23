#!/usr/bin/env node
// Static checks for the code that is not TypeScript (specs/archive/repository-anti-corruption §4.16, slice W1-09): the Rust of the
// desktop shell and sync Worker, the Swift of the native material extractor and computer helper, the shell scripts and any Python file. The TypeScript is checked by tsc
// and the tests. These checks are not numbers: they pass or they fail, and every warning is an error, so
// there is no baseline. The tools are the ones the language ships with.
//
//   node scripts/gates/native-checks.mjs rust     rustfmt --check on every tracked .rs file; cargo clippy --all-targets
//                                                 -D warnings for apps/desktop/src-tauri (macOS), apps/sync-worker and server
//                                                 (--target wasm32-unknown-unknown); each crate uses its own edition.
//                                                 Desktop Rust tests (`cargo test`) and server library unit tests
//                                                 (`cargo test --lib`) also run after clippy (Decision 88 / D15 ②).
//   node scripts/gates/native-checks.mjs swift    swiftc -typecheck of the standalone Swift file, and of the computer
//                                                 helper's sources together (one executable, same frameworks as its build.sh)
//   node scripts/gates/native-checks.mjs shell    shellcheck --severity=warning on every tracked .sh file and every tracked file
//                                                 whose first line is a sh/bash shebang
//   node scripts/gates/native-checks.mjs python  every tracked .py file parses (python3 -I, nothing is written)
//   --root <dir>                                  check another repository root (tests/native-checks.test.mjs)
//
// Every file of these languages has to be one the checks know: a tracked .rs file outside RUST_CRATES, or a .swift file that is
// not in SWIFT_UNITS, fails the run, so adding a file cannot step around the checks. CI runs rust and swift on macOS and shell
// on Linux (.github/workflows/ci.yml); the Rust toolchain is pinned there (RUSTUP_TOOLCHAIN), because clippy gains lints
// with every release and `-D warnings` would turn each release into a red build. Locally, whatever toolchain is installed is
// used, and a newer one may report a lint the pinned one does not.
// Exit codes: 0 passed, 1 a check failed, 2 the command or the environment is unusable (a missing tool is exit 2, never a pass).
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isMainScript } from "../script-paths.mjs";

export const RUST_ROOT = "apps/desktop";
export const RUST_MANIFEST = "apps/desktop/src-tauri/Cargo.toml";
export const RUST_CRATES = [
  { root: RUST_ROOT, manifest: RUST_MANIFEST },
  { root: "apps/sync-worker", manifest: "apps/sync-worker/Cargo.toml", target: "wasm32-unknown-unknown" },
  { root: "server/src", manifest: "server/Cargo.toml", target: "wasm32-unknown-unknown", testLib: true },
];
/** The Swift files and what checks them: `typecheck` (a standalone file) or `executable` (sources typechecked together). */
export const SWIFT_UNITS = [
  { file: "apps/local-host/native/materials/MolisMaterial.swift", check: "typecheck", target: "macosx14.0" },
  // The computer helper is one executable: the four sources typecheck together, the same way build.sh compiles them.
  {
    check: "executable",
    target: "macos14.0",
    frameworks: ["Cocoa", "ApplicationServices", "ScreenCaptureKit", "Carbon"],
    files: [
      "apps/local-host/native/computer/Sources/Input.swift",
      "apps/local-host/native/computer/Sources/Observe.swift",
      "apps/local-host/native/computer/Sources/Presence.swift",
      "apps/local-host/native/computer/Sources/main.swift",
    ],
  },
  // The voice helper is one executable too, compiled the same way by its build.sh.
  {
    check: "executable",
    target: "macos14.0",
    frameworks: ["AppKit", "AVFoundation", "Speech"],
    files: [
      "apps/local-host/native/voice/Sources/Channel.swift",
      "apps/local-host/native/voice/Sources/Recognizer.swift",
      "apps/local-host/native/voice/Sources/Recorder.swift",
      "apps/local-host/native/voice/Sources/main.swift",
    ],
  },
];
const SHELL_SHEBANG = /^#!\s*(?:\/usr\/bin\/env\s+)?(?:\/\S*\/)?(?:ba|da|k|z)?sh\b/;

const USAGE = "usage: native-checks.mjs rust|swift|shell|python [--root <dir>]";
export class Unusable extends Error {}
const unusable = (message) => { throw new Unusable(message); };

const run = (command, args, { cwd, input } = {}) => spawnSync(command, args, { cwd, input, encoding: "utf8", maxBuffer: 1 << 28 });
const tail = (text, lines = 60) => { const all = text.trim().split("\n"); return (all.length > lines ? [`… ${all.length - lines} earlier lines left out`, ...all.slice(-lines)] : all).join("\n"); };
const need = (command, args, hint) => {
  const probe = run(command, args);
  if (probe.error || probe.status !== 0) unusable(`${command} ${args.join(" ")} did not run${probe.error ? ` (${probe.error.code ?? probe.error.message})` : ""}; ${hint}`);
};

const trackedFiles = (root) => {
  const listed = run("git", ["-c", "core.quotepath=off", "ls-files", "-z"], { cwd: root });
  if (listed.status !== 0) unusable(`git ls-files failed in ${root}: ${(listed.error?.message ?? listed.stderr ?? "").trim()}`);
  return listed.stdout.split("\0").filter(Boolean);
};

/** Each check returns the problems it found (an empty list is a pass). */
export const checkRust = (root, files = trackedFiles(root)) => {
  const sources = files.filter((file) => file.endsWith(".rs"));
  if (!sources.length) return { problems: [], summary: "no Rust files" };
  const problems = sources.filter((file) => !RUST_CRATES.some((crate) => file.startsWith(`${crate.root}/`)))
    .map((file) => `${file} is Rust code outside ${RUST_CRATES.map((crate) => `${crate.root}/`).join(" and ")}, which these checks do not reach; put it in a registered crate or extend scripts/gates/native-checks.mjs`);
  if (problems.length) return { problems, summary: "" };
  need("cargo", ["--version"], "install the Rust toolchain (https://rustup.rs)");
  need("cargo", ["clippy", "--version"], "add the component: rustup component add clippy");
  need("rustfmt", ["--version"], "add the component: rustup component add rustfmt");
  for (const crate of RUST_CRATES) {
    const owned = sources.filter((file) => file.startsWith(`${crate.root}/`));
    if (!owned.length) continue;
    let manifest;
    try { manifest = readFileSync(path.join(root, crate.manifest), "utf8"); } catch { unusable(`${crate.manifest} is missing: it is the crate the Rust files belong to`); }
    const edition = /^edition\s*=\s*"(\d+)"/m.exec(manifest)?.[1] ?? "2021";
    const format = run("rustfmt", ["--check", "--edition", edition, ...owned], { cwd: root });
    if (format.status !== 0) problems.push(`rustfmt --check found unformatted code; run \`cargo fmt --manifest-path ${crate.manifest}\`:\n${tail(format.stdout + format.stderr, 40)}`);
    const target = crate.target ? ["--target", crate.target] : [];
    const clippy = run("cargo", ["clippy", "--manifest-path", crate.manifest, ...target, "--all-targets", "--locked", "--", "-D", "warnings"], { cwd: root });
    if (clippy.status !== 0) problems.push(`cargo clippy -D warnings failed (${crate.manifest}):\n${tail(clippy.stderr + clippy.stdout)}`);
    if (!crate.target) {
      const tests = run("cargo", ["test", "--manifest-path", crate.manifest, "--locked"], { cwd: root });
      if (tests.status !== 0) problems.push(`cargo test failed (${crate.manifest}):\n${tail(tests.stdout + tests.stderr)}`);
    } else if (crate.testLib) {
      const tests = run("cargo", ["test", "--manifest-path", crate.manifest, "--lib", "--locked"], { cwd: root });
      if (tests.status !== 0) problems.push(`cargo test --lib failed (${crate.manifest}):\n${tail(tests.stdout + tests.stderr)}`);
    }
  }
  return { problems, summary: `${sources.length} Rust files formatted, clippy clean, tests pass` };
};

export const checkSwift = (root, files = trackedFiles(root)) => {
  const sources = files.filter((file) => file.endsWith(".swift"));
  if (!sources.length) return { problems: [], summary: "no Swift files" };
  const known = new Set(SWIFT_UNITS.flatMap((unit) => unit.files ?? [unit.file]));
  const problems = sources.filter((file) => !known.has(file)).map((file) => `${file} is Swift code the checks do not know; add it to SWIFT_UNITS in scripts/gates/native-checks.mjs`);
  if (problems.length) return { problems, summary: "" };
  if (process.platform !== "darwin") unusable("the Swift checks need macOS (swiftc with the macOS SDK)");
  need("swiftc", ["--version"], "install Xcode or the Command Line Tools");
  const arch = process.arch === "arm64" ? "arm64" : "x86_64";
  for (const unit of SWIFT_UNITS.filter((candidate) => candidate.check === "typecheck" && sources.includes(candidate.file))) {
    const result = run("swiftc", ["-typecheck", "-parse-as-library", "-target", `${arch}-apple-${unit.target}`, unit.file], { cwd: root });
    if (result.status !== 0) problems.push(`swiftc -typecheck ${unit.file} failed:\n${tail(result.stderr + result.stdout)}`);
  }
  for (const unit of SWIFT_UNITS.filter((candidate) => candidate.check === "executable")) {
    const missing = unit.files.filter((file) => !sources.includes(file));
    if (missing.length > 0 && missing.length < unit.files.length) {
      problems.push(`Swift executable unit is missing files: ${missing.join(", ")}`);
      continue;
    }
    if (missing.length > 0) continue;
    const result = run("swiftc", ["-typecheck", "-swift-version", "5", "-target", `${arch}-apple-${unit.target}`, ...unit.frameworks.flatMap((framework) => ["-framework", framework]), ...unit.files], { cwd: root });
    if (result.status !== 0) problems.push(`swiftc -typecheck ${unit.files.join(" ")} failed:\n${tail(result.stderr + result.stdout)}`);
  }
  const executables = SWIFT_UNITS.filter((unit) => unit.check === "executable" && unit.files.every((file) => sources.includes(file))).length;
  const executableNote = executables ? `, ${executables} executable typechecks together` : "";
  return { problems, summary: `${sources.length} Swift files known, the standalone one typechecks${executableNote}` };
};

export const checkShell = (root, files = trackedFiles(root)) => {
  const scripts = files.filter((file) => {
    if (file.endsWith(".sh")) return true;
    if (/\.[A-Za-z0-9]+$/.test(file) || /(^|\/)(node_modules|vendor)\//.test(file)) return false;
    try { return SHELL_SHEBANG.test(readFileSync(path.join(root, file), "utf8").split("\n", 1)[0]); } catch { return false; }
  });
  if (!scripts.length) return { problems: [], summary: "no shell scripts" };
  need("shellcheck", ["--version"], "install shellcheck (it ships on the GitHub ubuntu runners; macOS: brew install shellcheck)");
  const result = run("shellcheck", ["--severity=warning", ...scripts], { cwd: root });
  const problems = result.status === 0 ? [] : [`shellcheck found problems:\n${tail(result.stdout + result.stderr)}`];
  return { problems, summary: `${scripts.length} shell scripts` };
};

export const checkPython = (root, files = trackedFiles(root)) => {
  const scripts = files.filter((file) => file.endsWith(".py"));
  if (!scripts.length) return { problems: [], summary: "no Python files" };
  need("python3", ["-I", "--version"], "install Python 3");
  const problems = [];
  for (const file of scripts) {
    const result = run("python3", ["-I", "-c", "import ast, sys; ast.parse(open(sys.argv[1], 'rb').read(), sys.argv[1])", file], { cwd: root });
    if (result.status !== 0) problems.push(`${file} does not parse:\n${tail(result.stderr + result.stdout, 12)}`);
  }
  return { problems, summary: `${scripts.length} Python files parse` };
};

// ---- command line ---------------------------------------------------------------------------------------------------
const main = () => {
  const args = process.argv.slice(2);
  const languages = [];
  const options = { root: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..") };
  for (let index = 0; index < args.length; index++) {
    const [name, inline] = args[index].split(/=(.*)/s);
    if (["rust", "swift", "shell", "python"].includes(name)) languages.push(name);
    else if (name === "--root") { options.root = path.resolve(inline ?? args[++index] ?? ""); }
    else { console.error(`unknown argument ${args[index]}\n${USAGE}`); process.exit(2); }
  }
  if (!languages.length) { console.error(USAGE); process.exit(2); }
  const files = trackedFiles(options.root);
  let failed = false;
  for (const language of languages) {
    let result;
    try {
      result = language === "rust" ? checkRust(options.root, files)
        : language === "swift" ? checkSwift(options.root, files)
        : language === "python" ? checkPython(options.root, files) : checkShell(options.root, files);
    } catch (error) {
      if (error instanceof Unusable) { console.error(`${language}: ${error.message}`); process.exit(2); }
      throw error;
    }
    if (result.problems.length) { failed = true; console.error(`${language} checks failed:\n- ${result.problems.join("\n- ")}`); } else console.log(`${language} checks passed: ${result.summary}`);
  }
  process.exit(failed ? 1 : 0);
};
if (isMainScript(import.meta.url)) main();
