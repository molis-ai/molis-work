import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { EvaluationHomeRefused, judgeAnswer, judgedIn, refuseProductHome, standInRequest, startStandInModelServer } from "@molis-ai/molis-work-service-evaluation/harness";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TSX_BIN = resolve(ROOT, "node_modules", ".bin", "tsx");
const CLI_SCRIPT = resolve(ROOT, "scripts", "run-evaluation.mts");

interface CliExecutionResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function runEvalCli(args: readonly string[], envOverrides: Record<string, string | undefined> = {}): Promise<CliExecutionResult> {
  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  for (const [key, val] of Object.entries(envOverrides)) {
    if (val === undefined) delete childEnv[key];
    else childEnv[key] = val;
  }
  return new Promise((resolvePromise, reject) => {
    const child = spawn(TSX_BIN, [CLI_SCRIPT, ...args], {
      cwd: ROOT,
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => outChunks.push(Buffer.from(chunk)));
    child.stderr.on("data", (chunk: Buffer) => errChunks.push(Buffer.from(chunk)));
    child.on("error", reject);
    child.on("close", (code) => {
      resolvePromise({
        code,
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: Buffer.concat(errChunks).toString("utf8"),
      });
    });
  });
}

test("BL-328 S-evaluation-isolation: evaluation CLI refuses real ~/.molis-work and subdirectories before touching disk", async () => {
  const realHome = join(homedir(), ".molis-work");
  const exact = await runEvalCli(["--home", realHome]);
  assert.equal(exact.code, 2);
  assert.match(exact.stderr, /REFUSED:/u);

  const nested = await runEvalCli(["--home", join(realHome, "scratch-eval-child")]);
  assert.equal(nested.code, 2);
  assert.match(nested.stderr, /REFUSED:/u);
  assert.equal(existsSync(join(realHome, "scratch-eval-child")), false);

  const envLiveNoKey = await runEvalCli(["--mode", "live"], {
    MOLIS_WORK_HOME: realHome,
    GEMINI_API_KEY: undefined,
    MOLIS_EVAL_API_KEY: undefined,
  });
  assert.equal(envLiveNoKey.code, 2);
  assert.match(envLiveNoKey.stderr, /REFUSED:/u);
});

test("BL-328: the CLI refuses a --json report inside the real product Home before touching disk", async (t) => {
  const fakeHome = mkdtempSync(join(tmpdir(), "eval-fake-home-"));
  const scratch = join(tmpdir(), `eval-json-scratch-${randomUUID()}`);
  t.after(() => rmSync(fakeHome, { recursive: true, force: true }));
  const result = await runEvalCli(
    ["--home", scratch, "--json", join(fakeHome, ".molis-work", "report.json")],
    { HOME: fakeHome, MOLIS_WORK_HOME: undefined },
  );
  assert.equal(result.code, 2);
  assert.match(result.stderr, /REFUSED:/u);
  assert.equal(existsSync(join(fakeHome, ".molis-work")), false);
});

test("BL-328: the shared refusal covers every spelling of the product Home and nothing beside it", (t) => {
  const fakeHome = mkdtempSync(join(tmpdir(), "eval-fake-home-")), before = process.env.HOME;
  process.env.HOME = fakeHome;
  t.after(() => {
    if (before === undefined) delete process.env.HOME; else process.env.HOME = before;
    rmSync(fakeHome, { recursive: true, force: true });
  });
  // `.MOLIS-Work` is the same directory on a disk that ignores case; `..scratch` is an ordinary name, not a way out.
  for (const path of [".molis-work", ".MOLIS-Work", ".MOLIS-Work/scratch", ".molis-work/..scratch", "."]) {
    assert.throws(() => refuseProductHome(join(fakeHome, path)), EvaluationHomeRefused, path);
  }
  for (const path of [".molis-work-other", "scratch", "..scratch"]) assert.ok(refuseProductHome(join(fakeHome, path)).endsWith(path), path);
});

test(
  "BL-328 PWA-51 PWA-52 PWA-53 PWA-54 PWA-55 PWA-56 OCL-12 OCL-13 OCL-14 OCL-17: stand-in mode verifies reproducibility across isolated Homes and deletes scratch Home",
  { timeout: 120_000 },
  async (t) => {
    const outDir = mkdtempSync(join(tmpdir(), "eval-cli-out-"));
    const explicitScratch = join(outDir, "custom-scratch-home");
    const jsonPath = join(outDir, "report.json");
    t.after(() => rmSync(outDir, { recursive: true, force: true }));

    // 1. Explicit scratch Home is created, evaluated, and automatically deleted on exit.
    const single = await runEvalCli(["--mode", "stand-in", "--home", explicitScratch, "--json", jsonPath]);
    assert.equal(single.code, 0, single.stderr || single.stdout);
    assert.equal(existsSync(explicitScratch), false, "scratch Home must be deleted on exit when --keep-home is not set");

    const parsed = JSON.parse(readFileSync(jsonPath, "utf8")) as {
      mode: string;
      model_id: string;
      all_expectations_matched: boolean;
      replay_isolated_from_real_audit: boolean;
      blocked_external_effects_count: number;
      human_review_applied_without_mutation: boolean;
      home_cleaned_up: boolean;
      cases: Array<{ sample_id: string; observed_verdict: string; matched_expectation: boolean }>;
      replay_comparison: { verdict_transition: string; improved_stages: string[] };
      metrics: {
        validation: { sample_count: number; verdict_counts: { passed: number; failed: number; unknown: number } };
        tuning: { sample_count: number };
      };
      reproducibility_digest: string;
    };
    assert.equal(parsed.mode, "stand-in");
    assert.equal(parsed.model_id, "gemini-2.5-flash");
    assert.equal(parsed.all_expectations_matched, true);
    assert.equal(parsed.replay_isolated_from_real_audit, true);
    assert.equal(parsed.blocked_external_effects_count, 2);
    assert.equal(parsed.human_review_applied_without_mutation, true);
    assert.equal(parsed.home_cleaned_up, true);
    assert.equal(parsed.replay_comparison.verdict_transition, "failed->passed");
    assert.equal(parsed.replay_comparison.improved_stages.includes("materials"), true);
    assert.equal(parsed.metrics.validation.sample_count, 7);
    assert.equal(parsed.metrics.validation.verdict_counts.passed, 5);
    assert.equal(parsed.metrics.validation.verdict_counts.unknown, 2);
    assert.equal(parsed.metrics.tuning.sample_count, 2);

    // 2. `--verify-reproducible` runs across 2 fresh isolated Homes and yields identical digests.
    const reproJson = join(outDir, "repro.json");
    const repro = await runEvalCli(["--mode", "stand-in", "--verify-reproducible", "--json", reproJson]);
    assert.equal(repro.code, 0, repro.stderr || repro.stdout);
    assert.match(repro.stdout, /Reproducibility check across 2 isolated Homes: IDENTICAL/u);
    const reproParsed = JSON.parse(readFileSync(reproJson, "utf8")) as {
      reproducibility_verified: boolean;
      reproducibility_digest: string;
      second_reproducibility_digest: string;
    };
    assert.equal(reproParsed.reproducibility_verified, true);
    assert.equal(reproParsed.reproducibility_digest, reproParsed.second_reproducibility_digest);
    assert.equal(reproParsed.reproducibility_digest, parsed.reproducibility_digest);
  },
);

test(
  "BL-328: live mode defaults to Gemini series, skips cleanly without key, and redacts inline GEMINI_API_KEY in live runs",
  { timeout: 120_000 },
  async (t) => {
    const skipRes = await runEvalCli(["--mode", "live"], {
      GEMINI_API_KEY: undefined,
      MOLIS_EVAL_API_KEY: undefined,
    });
    assert.equal(skipRes.code, 0);
    assert.match(skipRes.stdout, /SKIP:/u);

    const reqRes = await runEvalCli(["--mode", "live", "--require-live"], {
      GEMINI_API_KEY: undefined,
      MOLIS_EVAL_API_KEY: undefined,
    });
    assert.equal(reqRes.code, 2);
    assert.match(reqRes.stderr, /REFUSED:/u);

    // Local OpenAI-chat-completions stub verifying Gemini-series default model & Authorization Bearer wiring + secret redaction.
    const observedAuthHeaders: string[] = [];
    const observedModels: string[] = [];
    const observedPaths: string[] = [];
    const server = createServer((req, res) => {
      observedPaths.push(req.url ?? "");
      if (typeof req.headers.authorization === "string") {
        observedAuthHeaders.push(req.headers.authorization);
      }
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(Buffer.from(c)));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { model?: string; stream?: boolean };
        if (body.model) observedModels.push(body.model);
        const replyText = "Gemini 评测确认：样本留存豁免清理且隔离回放阻断外部副作用。";
        // The judge's request, through the shared stand-in's reading of it: answered as a judge that finds what each point asks to be mentioned.
        const asked = judgedIn(standInRequest(body as Record<string, unknown>));
        if (asked) {
          const answer = judgeAnswer(asked, (point, text) => text.includes(point.statement.replace(/^提到/u, "")));
          const call = answer.calls![0]!, tool_calls = [{ index: 0, id: "judge-1", type: "function", function: { name: call.name, arguments: JSON.stringify(call.input) } }];
          const message = { role: "assistant", content: null, tool_calls };
          if (!body.stream) {
            res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
            res.end(JSON.stringify({ id: "gemini-live-stub", object: "chat.completion", model: body.model, choices: [{ index: 0, finish_reason: "tool_calls", message }] }));
            return;
          }
          const frame = (choices: unknown[]) => `data: ${JSON.stringify({ id: "gemini-live-stub", object: "chat.completion.chunk", model: body.model, choices })}\n\n`;
          res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
          res.end(frame([{ index: 0, delta: message, finish_reason: null }]) + frame([{ index: 0, delta: {}, finish_reason: "tool_calls" }]) + "data: [DONE]\n\n");
          return;
        }
        if (body.stream) {
          res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
          const c1 = JSON.stringify({
            id: "gemini-live-stub",
            object: "chat.completion.chunk",
            model: body.model ?? "gemini-2.5-flash",
            choices: [{ index: 0, delta: { role: "assistant", content: replyText }, finish_reason: null }],
          });
          const c2 = JSON.stringify({
            id: "gemini-live-stub",
            object: "chat.completion.chunk",
            model: body.model ?? "gemini-2.5-flash",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 30, completion_tokens: 18, total_tokens: 48 },
          });
          res.end(`data: ${c1}\n\ndata: ${c2}\n\ndata: [DONE]\n\n`);
          return;
        }
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(
          JSON.stringify({
            id: "gemini-live-stub",
            object: "chat.completion",
            model: body.model ?? "gemini-2.5-flash",
            choices: [{ index: 0, message: { role: "assistant", content: replyText }, finish_reason: "stop" }],
            usage: { prompt_tokens: 30, completion_tokens: 18, total_tokens: 48 },
          }),
        );
      });
    });
    await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    const addr = server.address();
    assert.ok(addr && typeof addr !== "string");
    const outDir = mkdtempSync(join(tmpdir(), "eval-live-stub-"));
    t.after(async () => {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      rmSync(outDir, { recursive: true, force: true });
    });

    const runtimeProbeMarker = `gemini-dummy-probe-${randomUUID()}`;
    const outJson = join(outDir, "live-report.json");
    const liveRun = await runEvalCli(
      ["--mode", "live", "--base-url", `http://127.0.0.1:${addr.port}/v1beta/openai`, "--require-live", "--json", outJson],
      { GEMINI_API_KEY: runtimeProbeMarker },
    );
    assert.equal(liveRun.code, 0, liveRun.stderr || liveRun.stdout);
    assert.equal(observedModels.every((m) => m === "gemini-2.5-flash"), true);
    assert.equal(observedPaths.every((p) => p === "/v1beta/openai/chat/completions"), true);
    assert.equal(observedAuthHeaders.includes(`Bearer ${runtimeProbeMarker}`), true);
    assert.equal(liveRun.stdout.includes(runtimeProbeMarker), false);
    assert.equal(readFileSync(outJson, "utf8").includes(runtimeProbeMarker), false);
  },
);

test("63-2a: --questions takes only a shipped set, shipped questions or all, and --times only a count, before any Home is made", async () => {
  for (const args of [["--questions", "nope"], ["--questions", "bank.board.small-talk,bank.board.nope"], ["--questions", "all", "--times", "0"]]) {
    const run = await runEvalCli(args);
    assert.equal(run.code, 2, run.stderr);
    assert.match(run.stderr, /--questions|--times/u);
  }
});

test("--questions with sample IDs does those questions and no others", { timeout: 120_000 }, async (t) => {
  const outDir = mkdtempSync(join(tmpdir(), "eval-cli-picked-")), json = join(outDir, "round.json");
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  const run = await runEvalCli(["--questions", "bank.proof.goal,bank.board.small-talk", "--json", json]);
  assert.equal(run.code, 0, run.stderr || run.stdout);
  const done = JSON.parse(readFileSync(json, "utf8")) as { questions: { sample_id: string; run_ids: string[] }[] };
  assert.deepEqual(done.questions.map(question => [question.sample_id, question.run_ids.length]).sort(), [["bank.board.small-talk", 1], ["bank.proof.goal", 1]]);
});

test("114-3: --thinking on has the model think before it answers, and left out it is not asked to", { timeout: 120_000 }, async (t) => {
  const efforts: string[] = [];
  const model = await startStandInModelServer(request => {
    const asked = judgedIn(request);
    efforts.push(`${asked ? "judge" : "round"} ${String(request.body.reasoning_effort ?? "unasked")}`);
    return asked ? judgeAnswer(asked, () => true) : { text: "Done." };
  });
  t.after(() => model.close());
  const asked = async (...more: string[]) => {
    efforts.length = 0;
    const run = await runEvalCli(["--mode", "live", "--require-live", "--base-url", model.baseUrl, "--questions", "bank.proof.goal", ...more], { MOLIS_EVAL_API_KEY: `probe-${randomUUID()}` });
    assert.doesNotMatch(run.stderr, /REFUSED|--thinking/u);
    assert.ok(efforts.length, run.stderr || run.stdout);
    return [...new Set(efforts)].sort();
  };
  assert.deepEqual(await asked("--thinking", "on"), ["judge unasked", "round medium"]);
  assert.deepEqual(await asked(), ["judge unasked", "round unasked"]);
  for (const args of [["--thinking", "on"], ["--questions", "matters", "--thinking", "deep"]]) assert.match((await runEvalCli(args)).stderr, /--thinking/u);
});

test("116-4: --memory off does the same questions with the memories closed, reports them as what they are, and has the two looks apart", { timeout: 300_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "molis-eval-memory-off-")), json = join(dir, "off.json");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = await runEvalCli(["--questions", "bank.matters.still-jammed,bank.matters.wont-open", "--memory", "off", "--json", json]);
  assert.equal(run.code, 0, run.stderr);
  const done = JSON.parse(readFileSync(json, "utf8")) as { questions: { sample_id: string; set_id: string; purpose: string }[]; runs: { kept: unknown[]; memories: unknown[]; earlier: { learned: boolean }[] }[]; by_look: { purpose: string; look: string; to_keep: boolean; total: number }[] };
  assert.deepEqual(done.questions.map(question => [question.set_id, question.purpose]), [["matters", "tuning"], ["matters", "tuning"]]);
  assert.deepEqual(done.runs.map(one => [one.kept, one.memories, one.earlier.some(({ learned }) => learned)]), [[[], [], false], [[], [], false]], "none is used and none is kept");
  assert.deepEqual(done.by_look.map(({ purpose, look, to_keep, total }) => [purpose, look, to_keep, total]), [["tuning", "answer", true, 1], ["tuning", "answer", false, 1], ["tuning", "kept", true, 1], ["tuning", "kept", false, 1]]);
  assert.match(run.stdout, /matters\n {4}tuning: .*\n {4}tuning, answers where there is something to keep: /u);
  for (const args of [["--memory", "off"], ["--questions", "matters", "--memory", "some"]]) assert.match((await runEvalCli(args)).stderr, /--memory/u);
});

test("116-4: --questions says of each run what it took and which memories it was given, the one it needs apart", { timeout: 300_000 }, async (t) => {
  const outDir = mkdtempSync(join(tmpdir(), "eval-cli-memory-")), json = join(outDir, "round.json");
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  const run = await runEvalCli(["--questions", "bank.memory.children,bank.memory.train", "--json", json]);
  assert.equal(run.code, 0, run.stderr || run.stdout);
  const { runs, by_purpose } = JSON.parse(readFileSync(json, "utf8")) as { by_purpose: { purpose: string; total: number }[]; runs: { sample_id: string; sample_version: number; purpose: string; took_ms: number; usage: { model_requests: number; input_tokens: number }; memories: { text: string }[]; needs: { text: string; given: boolean }[]; points: unknown[] }[] };
  const [children, train] = ["children", "train"].map(id => runs.find(one => one.sample_id === `bank.memory.${id}`)!);
  // The stand-in opens what is on no card and nothing else: what is kept on a card does not reach it.
  assert.deepEqual([children!.needs.map(need => need.given), train!.needs.map(need => need.given)], [[true], [false]]);
  assert.ok(children!.memories.some(memory => memory.text === children!.needs[0]!.text));
  for (const one of runs) assert.ok(one.usage.model_requests > 0 && one.usage.input_tokens > 0 && one.took_ms > 0 && one.points.length > 0, one.sample_id);
  // The two purposes stand apart, in the file and on the screen.
  assert.deepEqual(by_purpose.map(({ purpose, total }) => [purpose, total]), [["tuning", 1], ["validation", 1]]);
  assert.deepEqual([children, train].map(one => [one!.purpose, one!.sample_version]), [["tuning", 2], ["validation", 2]]);
  assert.match(run.stdout, /tuning: \d\/1 right[^\n]*\n\s+validation: \d\/1 right/u);
  assert.match(run.stdout, /given, with the one it needs/u);
  assert.match(run.stdout, /given, not the one it needs/u);
});
