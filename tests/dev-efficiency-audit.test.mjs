import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import {
  analyzeLogs,
  CATEGORIES,
  classifyToolCall,
  detectRedFlags,
  formatScorecard,
  isFastSingleNodeTest,
} from "../scripts/dev-efficiency-audit.mjs";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCRIPT_PATH = path.join(REPO_ROOT, "scripts/dev-efficiency-audit.mjs");
const BASE_MS = Date.parse("2026-12-06T12:00:00.000Z");

const tempDirs = [];
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function makeScratchDir(prefix = "molis-eff-audit-") {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeJsonl(filePath, entries) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const text = entries.map((entry) => (typeof entry === "string" ? entry : JSON.stringify(entry))).join("\n") + "\n";
  writeFileSync(filePath, text, "utf8");
}

function isoAt(offsetSec) {
  return new Date(BASE_MS - 3600_000 + offsetSec * 1000).toISOString();
}

function makeToolPair({
  msgId,
  toolId,
  name,
  input = {},
  startSec = 0,
  wallSec = 1,
  usage = { input_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 20 },
  compactClaude = false,
}) {
  const assistant = compactClaude
    ? {
        parentUuid: "00000000-0000-0000-0000-000000000001",
        isSidechain: false,
        message: {
          model: "claude-sonnet-5-5",
          id: msgId,
          type: "message",
          role: "assistant",
          content: [{ type: "tool_use", id: toolId, name, input }],
          usage,
        },
        wireToolInputs: [{ type: "tool_use", id: toolId, name, input }],
        type: "assistant",
        timestamp: isoAt(startSec),
      }
    : {
        type: "assistant",
        timestamp: isoAt(startSec),
        message: {
          id: msgId,
          usage,
          content: [{ type: "tool_use", id: toolId, name, input }],
        },
      };

  const user = compactClaude
    ? {
        parentUuid: "00000000-0000-0000-0000-000000000002",
        type: "user",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: toolId, content: "ok" }],
        },
        timestamp: isoAt(startSec + wallSec),
      }
    : {
        type: "user",
        timestamp: isoAt(startSec + wallSec),
        message: {
          content: [{ type: "tool_result", tool_use_id: toolId }],
        },
      };

  return [assistant, user];
}

function runCli(args) {
  return spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
}

test("deduplicates assistant messages by message.id (max output_tokens), weights cost, and clamps wall time to 0..3600s", () => {
  const dir = makeScratchDir();
  const entries = [
    // Same message.id streamed across 3 lines: thinking -> tool_use 1 -> tool_use 2 (and repeated tool_use 1)
    {
      type: "assistant",
      timestamp: isoAt(10),
      message: {
        id: "msg_dedup_1",
        usage: { input_tokens: 100, cache_creation_input_tokens: 400, cache_read_input_tokens: 1000, output_tokens: 30 },
        content: [{ type: "thinking", thinking: "plan..." }],
      },
    },
    {
      type: "assistant",
      timestamp: isoAt(11),
      message: {
        id: "msg_dedup_1",
        usage: { input_tokens: 100, cache_creation_input_tokens: 400, cache_read_input_tokens: 1000, output_tokens: 80 },
        content: [{ type: "tool_use", id: "tu_read", name: "Read", input: { file_path: "packages/kernel/src/index.ts" } }],
      },
    },
    {
      type: "assistant",
      timestamp: isoAt(12),
      message: {
        id: "msg_dedup_1",
        usage: { input_tokens: 100, cache_creation_input_tokens: 400, cache_read_input_tokens: 1000, output_tokens: 200 },
        content: [
          { type: "tool_use", id: "tu_read", name: "Read", input: { file_path: "packages/kernel/src/index.ts" } },
          { type: "tool_use", id: "tu_edit", name: "Edit", input: { file_path: "packages/kernel/src/index.ts" } },
        ],
      },
    },
    // Normal wall time: 5s
    {
      type: "user",
      timestamp: isoAt(16),
      message: { content: [{ type: "tool_result", tool_use_id: "tu_read" }] },
    },
    // Extreme wall time (5000s -> clamped to 3600s)
    {
      type: "user",
      timestamp: isoAt(5012),
      message: { content: [{ type: "tool_result", tool_use_id: "tu_edit" }] },
    },
    // Negative wall time (clock skew -> clamped to 0s)
    {
      type: "assistant",
      timestamp: isoAt(100),
      message: {
        id: "msg_skew",
        usage: { input_tokens: 200, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 40 },
        content: [{ type: "tool_use", id: "tu_skew", name: "Bash", input: { command: "git status" } }],
      },
    },
    {
      type: "user",
      timestamp: isoAt(90),
      message: { content: [{ type: "tool_result", tool_use_id: "tu_skew" }] },
    },
    // Stale entry outside 24h window -> must be excluded
    {
      type: "assistant",
      timestamp: new Date(BASE_MS - 30 * 3600_000).toISOString(),
      message: {
        id: "msg_old",
        usage: { input_tokens: 999999, output_tokens: 999999 },
        content: [{ type: "tool_use", id: "tu_old", name: "Bash", input: { command: "pnpm build" } }],
      },
    },
  ];

  writeJsonl(path.join(dir, "session.jsonl"), entries);
  const res = analyzeLogs(dir, { hours: 24, nowMs: BASE_MS });

  // msg_dedup_1 weighted = 100*1 + 400*1.25 + 1000*0.1 + 200*5 = 100 + 500 + 100 + 1000 = 1700 (split 850/850)
  // msg_skew weighted = 200*1 + 40*5 = 400
  assert.equal(res.messages_deduped, 2);
  assert.equal(res.total_tool_calls, 3);
  assert.equal(res.total_weighted_tokens, 2100);
  assert.equal(res.categories.code_read.weighted_tokens, 850);
  assert.equal(res.categories.code_edit.weighted_tokens, 850);
  assert.equal(res.categories.git_inspect.weighted_tokens, 400);
  assert.equal(res.categories.code_read.wall_sec, 5);
  assert.equal(res.categories.code_edit.wall_sec, 3600);
  assert.equal(res.categories.git_inspect.wall_sec, 0);
  assert.equal(res.total_wall_sec, 3605);
  assert.equal(res.direct_dev_token_pct, 81);
  assert.equal(res.signals.full_pnpm_build_calls, 0);
  for (const cat of CATEGORIES) {
    assert.ok(Object.hasOwn(res.categories, cat), `category ${cat} must exist`);
  }
});

test("compact Claude Code parentUuid fast-path matches exact JSON.parse object path and does not double-count wireToolInputs", () => {
  const dir = makeScratchDir();
  const entries = [
    { type: "api-request-blob", payload: "a".repeat(2048) },
    { type: "attachment", parentUuid: "00000000-0000-0000-0000-000000000000", data: "ignored" },
    ...makeToolPair({
      msgId: "msg_c1",
      toolId: "tu_c1",
      name: "Edit",
      input: { file_path: "apps/local-host/src/foo.ts", new_string: "const x = 1;" },
      startSec: 10,
      wallSec: 2,
      usage: { input_tokens: 50, cache_creation_input_tokens: 200, cache_read_input_tokens: 500, output_tokens: 60 },
      compactClaude: true,
    }),
    ...makeToolPair({
      msgId: "msg_c2",
      toolId: "tu_c2",
      name: "Bash",
      input: { command: "cd /repo && node --test tests/dev-efficiency-audit.test.mjs" },
      startSec: 20,
      wallSec: 3,
      usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 800, output_tokens: 40 },
      compactClaude: true,
    }),
  ];
  const file = path.join(dir, "subagents", "agent-1.jsonl");
  writeJsonl(file, entries);

  const fromDisk = analyzeLogs(dir, { hours: 24, nowMs: BASE_MS });
  const fromObjects = analyzeLogs(entries, { hours: 24, nowMs: BASE_MS });

  assert.equal(fromDisk.messages_deduped, 2);
  assert.equal(fromDisk.total_tool_calls, 2);
  assert.equal(fromDisk.signals.fast_single_node_test_calls, 1);
  assert.equal(fromDisk.signals.heavy_test_run_calls, 0);
  assert.equal(fromDisk.total_weighted_tokens, fromObjects.total_weighted_tokens);
  assert.equal(fromDisk.total_wall_sec, fromObjects.total_wall_sec);
  assert.deepEqual(fromDisk.categories, fromObjects.categories);
  assert.deepEqual(fromDisk.signals, fromObjects.signals);
});

test("healthy T0/T1 session stays completely quiet across all 6 red-flag detectors and renders an 8-line scorecard", () => {
  const dir = makeScratchDir();
  const entries = [];
  let t = 0;
  let seq = 0;
  const add = (name, input, wallSec, outputTokens = 100) => {
    seq++;
    entries.push(
      ...makeToolPair({
        msgId: `m_h_${seq}`,
        toolId: `tu_h_${seq}`,
        name,
        input,
        startSec: t,
        wallSec,
        usage: { input_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 1000, output_tokens: outputTokens },
      }),
    );
    t += wallSec + 1;
  };

  // Code reads & edits
  for (let i = 0; i < 6; i++) add("Read", { file_path: `packages/kernel/src/mod-${i}.ts` }, 0.5, 120);
  for (let i = 0; i < 5; i++) add("Edit", { file_path: `packages/kernel/src/mod-${i}.ts` }, 0.5, 160);
  // Test read & edit
  add("Read", { file_path: "tests/kernel-core.test.ts" }, 0.5, 100);
  add("Edit", { file_path: "tests/kernel-core.test.ts" }, 0.5, 140);
  // 18 fast T0 single-file node --test runs (>15 total test_run, but excluded from TEST_SPAM!)
  for (let i = 0; i < 18; i++) add("Bash", { command: "node --test tests/kernel-core.test.mjs" }, 1.5, 40);
  // 6 targeted package builds (excluded from BUILD_SPAM!) + 1 full T1 build
  for (let i = 0; i < 6; i++) add("Bash", { command: "pnpm --filter @molis-ai/molis-work-kernel run build" }, 2, 40);
  add("Bash", { command: "pnpm build" }, 15, 50);
  // Minimal git inspect & commit
  add("Bash", { command: "git status" }, 0.5, 40);
  add("Bash", { command: "git commit -m 'feat: clean lane'" }, 1, 50);
  add("Bash", { command: "gh issue view 1743" }, 1, 40);

  writeJsonl(path.join(dir, "healthy.jsonl"), entries);
  const res = analyzeLogs(dir, { hours: 24, nowMs: BASE_MS });

  assert.equal(res.signals.fast_single_node_test_calls, 18);
  assert.equal(res.signals.heavy_test_run_calls, 0);
  assert.equal(res.signals.full_pnpm_build_calls, 1);
  assert.equal(res.signals.issue_1743_edits, 0);
  assert.deepEqual(res.red_flags, []);
  assert.deepEqual(detectRedFlags(res), []);

  const card = formatScorecard(res);
  const cardLines = card.split("\n");
  assert.ok(cardLines.length >= 8 && cardLines.length <= 12, `expected 8-12 scorecard lines, got ${cardLines.length}:\n${card}`);
  assert.match(card, /Red flags:\s+0 \(OK/);
});

test("detector 1 TEST_SPAM triggers on >15 heavy test_run calls OR >1800s machine-slot wall time", () => {
  // Branch A: 16 heavy test_run calls
  const heavyEntries = [];
  for (let i = 0; i < 16; i++) {
    heavyEntries.push(
      ...makeToolPair({
        msgId: `m_t_${i}`,
        toolId: `tu_t_${i}`,
        name: "Bash",
        input: { command: "node scripts/run-tests.mjs tests/a.test.ts tests/b.test.ts" },
        startSec: i * 10,
        wallSec: 5,
      }),
    );
  }
  const resHeavy = analyzeLogs(heavyEntries, { hours: 24, nowMs: BASE_MS });
  const flagHeavy = resHeavy.red_flags.find((f) => f.code === "TEST_SPAM");
  assert.ok(flagHeavy, "expected TEST_SPAM for 16 heavy test_run calls");
  assert.match(flagHeavy.metric, /16 heavy test_run/);
  assert.match(flagHeavy.advice, /node --test.*createIsolatedPluginHarness/);

  // Branch B: 1 machine-slot call lasting 1900s (>1800s)
  const slotEntries = makeToolPair({
    msgId: "m_slot",
    toolId: "tu_slot",
    name: "Bash",
    input: { command: "node scripts/machine-slot.mjs run test --label full -- pnpm test:run" },
    startSec: 0,
    wallSec: 1900,
  });
  const resSlot = analyzeLogs(slotEntries, { hours: 24, nowMs: BASE_MS });
  const flagSlot = resSlot.red_flags.find((f) => f.code === "TEST_SPAM");
  assert.ok(flagSlot, "expected TEST_SPAM for machine-slot > 1800s");
  assert.match(flagSlot.metric, /machine-slot 1900s/);

  // Helper check: fast single-file vs glob/multi-file
  assert.equal(isFastSingleNodeTest("node --test tests/dev-efficiency-audit.test.mjs"), true);
  assert.equal(isFastSingleNodeTest("node --test tests/a.test.mjs tests/b.test.mjs"), false);
  assert.equal(isFastSingleNodeTest("node --test tests/*.test.mjs"), false);
});

test("detector 2 BUILD_SPAM triggers on >5 full-repo pnpm build calls and ignores filtered builds", () => {
  const entries = [];
  for (let i = 0; i < 6; i++) {
    entries.push(
      ...makeToolPair({
        msgId: `m_b_${i}`,
        toolId: `tu_b_${i}`,
        name: "Bash",
        input: { command: "cd /repo && pnpm build" },
        startSec: i * 30,
        wallSec: 10,
      }),
    );
  }
  const res = analyzeLogs(entries, { hours: 24, nowMs: BASE_MS });
  const flag = res.red_flags.find((f) => f.code === "BUILD_SPAM");
  assert.ok(flag, "expected BUILD_SPAM for 6 full pnpm build calls");
  assert.match(flag.metric, /6 full-repo pnpm build/);
  assert.match(flag.advice, /pnpm --filter <pkg> run build/);
  assert.equal(res.red_flags.some((f) => f.code === "TEST_SPAM"), false);
});

test("detector 3 CI_POLL_LOOP triggers on >10 gh poll calls OR >120s bash sleep", () => {
  // Branch A: 11 gh pr/run polls
  const pollEntries = [];
  const pollCmds = [
    "gh pr view 123",
    "gh run view 456",
    "gh pr checks 123",
    "gh run list --limit 5",
  ];
  for (let i = 0; i < 11; i++) {
    pollEntries.push(
      ...makeToolPair({
        msgId: `m_p_${i}`,
        toolId: `tu_p_${i}`,
        name: "Bash",
        input: { command: pollCmds[i % pollCmds.length] },
        startSec: i * 10,
        wallSec: 2,
      }),
    );
  }
  const resPoll = analyzeLogs(pollEntries, { hours: 24, nowMs: BASE_MS });
  const flagPoll = resPoll.red_flags.find((f) => f.code === "CI_POLL_LOOP");
  assert.ok(flagPoll, "expected CI_POLL_LOOP for 11 gh poll calls");
  assert.match(flagPoll.metric, /11 gh poll/);

  // Branch B: explicit bash sleep > 120s (3 x sleep 45 = 135s)
  const sleepEntries = [];
  for (let i = 0; i < 3; i++) {
    sleepEntries.push(
      ...makeToolPair({
        msgId: `m_s_${i}`,
        toolId: `tu_s_${i}`,
        name: "Bash",
        input: { command: "sleep 45 && echo still waiting" },
        startSec: i * 50,
        wallSec: 45,
      }),
    );
  }
  const resSleep = analyzeLogs(sleepEntries, { hours: 24, nowMs: BASE_MS });
  const flagSleep = resSleep.red_flags.find((f) => f.code === "CI_POLL_LOOP");
  assert.ok(flagSleep, "expected CI_POLL_LOOP for 135s bash sleep");
  assert.match(flagSleep.metric, /135s bash sleep/);
  assert.match(flagSleep.advice, /Fire-and-switch/);
});

test("detector 4 GIT_CHURN triggers on >20 git mut calls OR >80 git inspect calls", () => {
  // Branch A: 21 git merge/rebase/fetch/push calls
  const mutEntries = [];
  const mutCmds = [
    "git -C /repo fetch origin",
    "git rebase origin/main",
    "git merge origin/main",
    "git push origin feat",
  ];
  for (let i = 0; i < 21; i++) {
    mutEntries.push(
      ...makeToolPair({
        msgId: `m_gm_${i}`,
        toolId: `tu_gm_${i}`,
        name: "Bash",
        input: { command: mutCmds[i % mutCmds.length] },
        startSec: i * 5,
        wallSec: 1,
      }),
    );
  }
  const resMut = analyzeLogs(mutEntries, { hours: 24, nowMs: BASE_MS });
  const flagMut = resMut.red_flags.find((f) => f.code === "GIT_CHURN");
  assert.ok(flagMut, "expected GIT_CHURN for 21 git mut calls");
  assert.match(flagMut.metric, /21 git merge\/rebase\/fetch\/push/);

  // Branch B: 81 git status/diff/log calls
  const inspEntries = [];
  const inspCmds = ["git status --short", "git diff --stat", "git log -n 5 --oneline"];
  for (let i = 0; i < 81; i++) {
    inspEntries.push(
      ...makeToolPair({
        msgId: `m_gi_${i}`,
        toolId: `tu_gi_${i}`,
        name: "Bash",
        input: { command: inspCmds[i % inspCmds.length] },
        startSec: i * 2,
        wallSec: 0.5,
      }),
    );
  }
  const resInsp = analyzeLogs(inspEntries, { hours: 24, nowMs: BASE_MS });
  const flagInsp = resInsp.red_flags.find((f) => f.code === "GIT_CHURN");
  assert.ok(flagInsp, "expected GIT_CHURN for 81 git inspect calls");
  assert.match(flagInsp.metric, /81 git status\/diff\/log/);
  assert.match(flagInsp.advice, /hub-file lock/i);
});

test("detector 5 COORD_SPAM triggers on >20 SendMessage/update_plan calls OR >2 #1743 edits", () => {
  // Branch A: 21 SendMessage / update_plan calls
  const coordEntries = [];
  const tools = ["SendMessage", "update_plan", "mcp__ccd_turn__update_plan", "mcp__ccd_session_mgmt__send_message"];
  for (let i = 0; i < 21; i++) {
    coordEntries.push(
      ...makeToolPair({
        msgId: `m_co_${i}`,
        toolId: `tu_co_${i}`,
        name: tools[i % tools.length],
        input: {},
        startSec: i * 3,
        wallSec: 0.5,
      }),
    );
  }
  const resCoord = analyzeLogs(coordEntries, { hours: 24, nowMs: BASE_MS });
  const flagCoord = resCoord.red_flags.find((f) => f.code === "COORD_SPAM");
  assert.ok(flagCoord, "expected COORD_SPAM for 21 SendMessage/update_plan calls");
  assert.match(flagCoord.metric, /21 SendMessage\/update_plan/);

  // Branch B: 3 #1743 edits
  const issueEntries = [
    ...makeToolPair({ msgId: "m_i1", toolId: "tu_i1", name: "Bash", input: { command: "gh issue edit 1743 --body-file /tmp/b.md" }, startSec: 0, wallSec: 1 }),
    ...makeToolPair({ msgId: "m_i2", toolId: "tu_i2", name: "Bash", input: { command: "gh issue comment 1743 --body 'update'" }, startSec: 5, wallSec: 1 }),
    ...makeToolPair({ msgId: "m_i3", toolId: "tu_i3", name: "Bash", input: { command: "gh api -X PATCH repos/molis-ai/molis-work/issues/1743 -f body=hi" }, startSec: 10, wallSec: 1 }),
  ];
  const resIssue = analyzeLogs(issueEntries, { hours: 24, nowMs: BASE_MS });
  const flagIssue = resIssue.red_flags.find((f) => f.code === "COORD_SPAM");
  assert.ok(flagIssue, "expected COORD_SPAM for 3 #1743 edits");
  assert.match(flagIssue.metric, /3 #1743 edits/);
  assert.match(flagIssue.advice, /<=50-line lane brief/);
});

test("detector 6 NON_DEV_RATIO_HIGH requires >=10 tool calls, reports top 3 non-dev sinks and corrective action", () => {
  // Below 10 tool calls (9 non-dev calls): must NOT trigger NON_DEV_RATIO_HIGH
  const smallEntries = [];
  for (let i = 0; i < 9; i++) {
    smallEntries.push(
      ...makeToolPair({
        msgId: `m_sm_${i}`,
        toolId: `tu_sm_${i}`,
        name: "Bash",
        input: { command: "git status" },
        startSec: i * 5,
        wallSec: 2,
      }),
    );
  }
  const resSmall = analyzeLogs(smallEntries, { hours: 24, nowMs: BASE_MS });
  assert.equal(resSmall.red_flags.some((f) => f.code === "NON_DEV_RATIO_HIGH"), false);

  // >= 10 tool calls with >40% non-dev across 3 sinks (ci_pr_wait, agent_coord, docs_coord)
  const bigEntries = [];
  for (let i = 0; i < 4; i++) {
    bigEntries.push(...makeToolPair({ msgId: `m_dev_${i}`, toolId: `tu_dev_${i}`, name: "Edit", input: { file_path: "src/a.ts" }, startSec: i * 5, wallSec: 1 }));
  }
  for (let i = 0; i < 3; i++) {
    bigEntries.push(...makeToolPair({ msgId: `m_ci_${i}`, toolId: `tu_ci_${i}`, name: "Bash", input: { command: "gh pr checks 99" }, startSec: 50 + i * 20, wallSec: 10 }));
  }
  for (let i = 0; i < 2; i++) {
    bigEntries.push(...makeToolPair({ msgId: `m_ag_${i}`, toolId: `tu_ag_${i}`, name: "SendMessage", input: {}, startSec: 120 + i * 10, wallSec: 5 }));
  }
  for (let i = 0; i < 2; i++) {
    bigEntries.push(...makeToolPair({ msgId: `m_doc_${i}`, toolId: `tu_doc_${i}`, name: "Edit", input: { file_path: "docs/notes.md" }, startSec: 150 + i * 10, wallSec: 2 }));
  }

  const resBig = analyzeLogs(bigEntries, { hours: 24, nowMs: BASE_MS });
  const flag = resBig.red_flags.find((f) => f.code === "NON_DEV_RATIO_HIGH");
  assert.ok(flag, "expected NON_DEV_RATIO_HIGH for >=10 tools and >40% non-dev");
  assert.equal(flag.sinks.length, 3);
  assert.equal(flag.sinks[0].category, "ci_pr_wait");
  assert.match(flag.metric, /top sinks: ci_pr_wait/);
  assert.match(flag.advice, /Top fix:/);
});

test("filterProject isolates *molis-work* dirs by default while explicit --dir reads all logs", () => {
  const root = makeScratchDir();
  writeJsonl(path.join(root, "-Users-dev-molis-work", "s1.jsonl"), makeToolPair({
    msgId: "m_mw",
    toolId: "tu_mw",
    name: "Edit",
    input: { file_path: "packages/kernel/src/x.ts" },
    startSec: 10,
    wallSec: 2,
  }));
  writeJsonl(path.join(root, "-Users-dev-other-repo", "s2.jsonl"), makeToolPair({
    msgId: "m_other",
    toolId: "tu_other",
    name: "Bash",
    input: { command: "pnpm build" },
    startSec: 10,
    wallSec: 2,
  }));

  const filtered = analyzeLogs(root, { hours: 24, nowMs: BASE_MS, filterProject: "molis-work" });
  assert.equal(filtered.files_scanned, 1);
  assert.equal(filtered.messages_deduped, 1);
  assert.equal(filtered.signals.full_pnpm_build_calls, 0);

  const unfiltered = analyzeLogs(root, { hours: 24, nowMs: BASE_MS, filterProject: null });
  assert.equal(unfiltered.files_scanned, 2);
  assert.equal(unfiltered.messages_deduped, 2);
  assert.equal(unfiltered.signals.full_pnpm_build_calls, 1);
});

test("missing dir, empty dir, and malformed JSONL lines exit 0 gracefully without crashing", () => {
  // Missing directory via CLI (even with --strict)
  const missingPath = path.join(tmpdir(), `molis-eff-nonexistent-${Date.now()}`);
  const missingRes = runCli(["--dir", missingPath, "--strict"]);
  assert.equal(missingRes.status, 0, missingRes.stderr);
  assert.match(missingRes.stdout.trim(), /no recent local logs/i);
  assert.equal(missingRes.stdout.trim().split("\n").length, 1);

  // Empty directory
  const emptyDir = makeScratchDir();
  const emptyRes = runCli(["--dir", emptyDir]);
  assert.equal(emptyRes.status, 0);
  assert.match(emptyRes.stdout.trim(), /no recent local logs/i);

  // Corrupt JSONL lines mixed with a valid line
  const corruptDir = makeScratchDir();
  writeJsonl(path.join(corruptDir, "corrupt.jsonl"), [
    "{not valid json at all",
    "{\"parentUuid\":\"abc\",\"truncated\":",
    ...makeToolPair({
      msgId: "m_ok",
      toolId: "tu_ok",
      name: "Read",
      input: { file_path: "scripts/dev-efficiency-audit.mjs" },
      startSec: 10,
      wallSec: 1,
    }),
  ]);
  const parsed = analyzeLogs(corruptDir, { hours: 24, nowMs: BASE_MS });
  assert.equal(parsed.lines_malformed, 2);
  assert.equal(parsed.messages_deduped, 1);
  assert.equal(parsed.total_tool_calls, 1);
});

test("CLI --json, default non-blocking exit 0, --strict exit 1 on red flags, --help, and invalid args", () => {
  const dir = makeScratchDir();
  // Create a fresh (current-clock) log that triggers BUILD_SPAM (6 full pnpm build calls)
  const now = Date.now();
  const entries = [];
  for (let i = 0; i < 6; i++) {
    const startIso = new Date(now - 60_000 + i * 5000).toISOString();
    const endIso = new Date(now - 60_000 + i * 5000 + 2000).toISOString();
    entries.push(
      {
        type: "assistant",
        timestamp: startIso,
        message: {
          id: `cli_m_${i}`,
          usage: { input_tokens: 100, output_tokens: 50 },
          content: [{ type: "tool_use", id: `cli_tu_${i}`, name: "Bash", input: { command: "pnpm build" } }],
        },
      },
      {
        type: "user",
        timestamp: endIso,
        message: { content: [{ type: "tool_result", tool_use_id: `cli_tu_${i}` }] },
      },
    );
  }
  writeJsonl(path.join(dir, "cli-test.jsonl"), entries);

  // Default run: non-blocking (exit 0 even with red flags) + compact scorecard
  const normal = runCli(["--dir", dir, "--hours", "24"]);
  assert.equal(normal.status, 0, normal.stderr);
  assert.match(normal.stdout, /\[FLAG\] BUILD_SPAM:/);
  const lines = normal.stdout.trim().split("\n");
  assert.ok(lines.length >= 7 && lines.length <= 12, `expected compact scorecard, got ${lines.length} lines`);

  // --strict: exits 1 on red flags
  const strict = runCli(["--dir", dir, "--hours", "24", "--strict"]);
  assert.equal(strict.status, 1);
  assert.match(strict.stdout, /\[FLAG\] BUILD_SPAM:/);

  // --json: valid JSON with expected fields
  const jsonRun = runCli(["--dir", dir, "--hours=24", "--json"]);
  assert.equal(jsonRun.status, 0, jsonRun.stderr);
  const parsed = JSON.parse(jsonRun.stdout);
  assert.equal(parsed.window_hours, 24);
  assert.equal(parsed.files_scanned, 1);
  assert.equal(parsed.messages_deduped, 6);
  assert.equal(parsed.signals.full_pnpm_build_calls, 6);
  assert.ok(parsed.red_flags.some((f) => f.code === "BUILD_SPAM"));

  // --json + --strict still emits valid JSON and exits 1
  const jsonStrict = runCli(["--dir", dir, "--json", "--strict"]);
  assert.equal(jsonStrict.status, 1);
  assert.equal(JSON.parse(jsonStrict.stdout).red_flags[0].code, "BUILD_SPAM");

  // --help exits 0
  const help = runCli(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--hours/);
  assert.match(help.stdout, /--strict/);

  // Invalid --hours exits 2
  const bad = runCli(["--hours", "0"]);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /--hours/);

  // Direct classifyToolCall sanity across categories
  assert.equal(classifyToolCall("Edit", { file_path: "tests/foo.test.ts" }).category, "test_edit");
  assert.equal(classifyToolCall("Read", { file_path: "docs/README.md" }).category, "docs_coord");
  assert.equal(classifyToolCall("Grep", { path: "packages/kernel/src" }).category, "code_read");
  assert.equal(classifyToolCall("Bash", { command: "git grep -n foo tests/" }).category, "test_read");
});
