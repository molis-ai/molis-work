#!/usr/bin/env node
import { constants, rmSync } from "node:fs";
import { mkdir, mkdtemp, open, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { checkout, runRound } from "./checkout.mts";
import { budgets, catalog, negative, samples, type Path } from "./fixtures.mts";
import { live, standIn } from "./model.mts";
import { legend, selfCheck, summarize, table } from "./report.mts";
import { score, type Result } from "./score.mts";

function outsideHome(path: string) {
  const forbidden = join(homedir(), ".molis-work");
  if (path === forbidden || path.startsWith(forbidden + sep)) throw new Error("Use an isolated path");
  return path;
}

async function checkOutput(directory: string) {
  let parent = directory;
  for (;;) {
    try { outsideHome(await realpath(parent)); break; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      parent = dirname(parent);
    }
  }
  await mkdir(directory, { recursive: true, mode: 0o700 });
  outsideHome(await realpath(directory));
}

async function main() {
  const { values } = parseArgs({ options: {
    checkout: { type: "string" }, path: { type: "string" }, runs: { type: "string" }, model: { type: "string" }, out: { type: "string" },
  } });
  const runs = Number(values.runs);
  const mode = values.model;
  if (!values.checkout || !values.out || !Number.isSafeInteger(runs) || runs < 1 ||
    mode !== "live" && mode !== "stand-in" || !["both", "gateway", "per-action"].includes(values.path ?? "")) {
    throw new Error("Usage: node run.mts --checkout <root> --path gateway|per-action|both --runs N --model stand-in|live --out <directory>");
  }
  const paths: Path[] = values.path === "both" ? ["gateway", "per-action"] : [values.path as Path];
  const root = outsideHome(await realpath(outsideHome(resolve(values.checkout))));
  const out = outsideHome(resolve(values.out));
  const scratch = outsideHome(await realpath(outsideHome(resolve(tmpdir()))));
  const remote = mode === "live" ? live() : undefined;
  // Neither credentials nor request headers belong in a model configuration, an observation file or a child process.
  delete process.env.MOLIS_EVAL_API_KEY;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  process.chdir(root);
  const { acquireSlot } = await import(pathToFileURL(join(root, "scripts/machine-slot.mjs")).href);
  const release = await acquireSlot("test", { label: "TOL-17 " + mode });
  const results: Result[] = [];
  const problems: string[] = [];
  let api: Awaited<ReturnType<typeof checkout>> | undefined;
  try {
    await checkOutput(out);
    const suite = remote ? samples : [...samples, negative];
    for (const path of paths) for (const sample of suite) for (let iteration = 1; iteration <= runs; iteration++) {
      const home = await mkdtemp(join(scratch, "tol17-"));
      const onExit = () => rmSync(home, { recursive: true, force: true });
      process.once("exit", onExit);
      process.env.MOLIS_WORK_HOME = home;
      try {
        api ??= await checkout(root);
        const model = await (remote ? remote.open() : standIn(path, sample));
        const label = [api.side, path, sample.id, iteration].join("/");
        try {
          const receipts = await runRound(api, home, model, path, sample);
          const result = { iteration, ...score(sample, path, receipts) };
          results.push(result);
          const failures = remote ? [] : selfCheck(result);
          if (failures.length) problems.push(label + " " + failures.join(", "));
          console.log(label, result.phase, failures.join(", "));
        } finally { await model.close(); }
      } finally {
        try { api?.releaseHeldHomeSqlite(home); } finally {
          delete process.env.MOLIS_WORK_HOME;
          await rm(home, { recursive: true, force: true });
          process.off("exit", onExit);
        }
      }
    }
    if (!api) throw new Error("Empty evaluation");
    const summary = summarize(results);
    const info = { side: api.side, sha: api.sha, mode, model: remote?.model ?? "stand-in", protocol: remote?.protocol ?? "anthropic-compatible",
      runs, budgets, generated_at: new Date().toISOString() };
    const data = { ...info, catalog, samples: suite.map(({ id, text, steps, expected, revoked, control }) =>
      ({ id, text, steps: steps.map(s => ({ marker: s.target.marker, input: s.input })), expected, revoked, control: control?.marker })),
      results, summary, problems };
    const markdown = [`# TOL-17 · ${api.side} · ${api.sha}`, "", `${mode} · ${info.model} · ${info.protocol}`, "",
      ...suite.map(s => "- " + s.id + "　" + s.text), "", legend, "", table(summary), "",
      ...(remote ? [] : ["替身每次报告 20 个输入和 10 个输出 token。wrong-provider 为故意选错来源的负对照。", ...problems]), ""].join("\n");
    const save = async (file: string, content: string) => {
      if (remote?.sensitive(content)) throw new Error("Sensitive output refused");
      const handle = await open(join(out, file), constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
      try { await handle.writeFile(content); } finally { await handle.close(); }
    };
    await save("result.json", JSON.stringify(data, null, 2) + "\n");
    await save("result.md", markdown);
    if (problems.length) process.exitCode = 1;
  } finally { release(); }
}

process.once("SIGINT", () => process.exit(130));
process.once("SIGTERM", () => process.exit(143));
setInterval(() => {
  if (process.memoryUsage.rss() > 4_000_000_000) process.kill(process.pid, "SIGTERM");
}, 500).unref();

main().catch(error => {
  // Live failures can carry arbitrary provider text. Keep it out of both artifacts and diagnostics.
  console.error(process.argv.includes("live") || process.argv.includes("--model=live") ? "TOL-17 live run failed. Verify the endpoint, protocol, model and environment." : error);
  process.exitCode = 1;
});
