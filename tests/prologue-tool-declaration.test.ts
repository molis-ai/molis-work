import assert from "node:assert/strict";
import test from "node:test";
import { LOOKUPS as WORDS, externalChecks, toolTitled, type OfferedTool } from "./fixtures/external-checks.js";

/**
 * Past the person's `eagerToolSchemas` budget (32 in these rounds; 128 by default, the most tools an OpenAI-style request takes)
 * a round leaves its action tools' shapes out and lists them by name in find-tools' description (specs/prologue-adoption §6.0e). Either way the model reaches them: called by the listed name,
 * the call runs; found with find-tools, the next request declares the shape and the call runs. Before Prologue #28 neither
 * did: the SDK refused a call of a tool the request had not declared, and never declared what find-tools found.
 */

/** The tools a request only lists by name, in find-tools' description: "- <name>: <effect> [<provider id> / <capability id>] <description> …". */
const listedOnly = (tools: readonly OfferedTool[]) => [...(tools.find(tool => tool.name === "find-tools")?.description ?? "").matchAll(/^- (\S+): /gm)].map(row => row[1]!);
const TITLES = ["Job status", "Cancel job", "Judge job", "Summarize job"];
/** The budget these rounds run with, so a fixture of ordinary size passes it. */
const DEFER_BEYOND = 32;
/** Lookups a builder round carries besides the four job actions, so it passes the threshold. */
const BUILDER_LOOKUPS = 16;

test("PA-12: past 32 tools a builder round lists its action tools by name, and the model's call by that name runs without finding it first", { timeout: 60_000 }, async t => {
  let first: readonly OfferedTool[] = [];
  const f = await externalChecks(t, (turn, _messages, tools) => {
    if (turn === 1) first = tools;
    return turn === 1 ? { tool: toolTitled(tools, "Job status"), input: { job: "j-1" } } : { text: "作业 j-1 在运行。" };
  }, undefined, { lookups: BUILDER_LOOKUPS, eagerToolSchemas: DEFER_BEYOND });
  await f.start("看作业 j-1 的状态", { action_tools: [f.refs.status, f.refs.cancel, f.refs.judge, f.refs.summary, ...f.refs.lookups] });
  assert.ok(first.length > DEFER_BEYOND, `the round has more than ${DEFER_BEYOND} tools (${first.length})`);
  for (const title of TITLES) assert.ok(listedOnly(first).includes(toolTitled(first, title)), `${title} is only listed by name`);
  const seen = (id: string) => f.prompts.uses(`system:agent-host/tool.effect.${id}`).map(use => use.call_id);
  assert.equal(seen("read").length, 1);
  assert.deepEqual(seen("change"), seen("read"));
  assert.deepEqual(seen("irreversible"), []);
  assert.equal(f.calls.status, 1, "the call by its listed name ran");
  assert.equal(f.calls.cancel + f.calls.judge + f.calls.summary, 0, "nothing else ran");
});

test("PA-12: a tool find-tools hands over is declared from the next request on and no longer listed, and the model's call of it runs", { timeout: 60_000 }, async t => {
  let second: readonly OfferedTool[] = [];
  const f = await externalChecks(t, (turn, _messages, tools) => {
    if (turn === 2) second = tools;
    // Upstream Prologue (39f6046db) ranks find-tools by OR-scored terms, so query the distinct word "status" (not shared "Job" / provider "Jobs").
    return turn === 1 ? { tool: "find-tools", input: { query: "status" } }
      : turn === 2 ? { tool: toolTitled(tools, "Job status"), input: { job: "j-1" } }
      : { text: "作业 j-1 在运行。" };
  }, undefined, { lookups: BUILDER_LOOKUPS, eagerToolSchemas: DEFER_BEYOND });
  await f.start("看作业 j-1 的状态", { action_tools: [f.refs.status, f.refs.cancel, f.refs.judge, f.refs.summary, ...f.refs.lookups] });
  const status = toolTitled(second, "Job status");
  assert.ok(!listedOnly(second).includes(status), "the found tool is no longer only listed");
  assert.ok(second.find(tool => tool.name === status)?.schema, "the next request declares its shape");
  assert.ok(listedOnly(second).includes(toolTitled(second, "Cancel job")), "one it did not find is still only listed");
  assert.equal(f.calls.status, 1, "the call of the found tool ran");
  assert.equal(f.calls.cancel + f.calls.judge + f.calls.summary, 0, "nothing else ran");
});

/*
 * A role that does not name find-tools: Coding's `writers` holds 11 Host tools and no find-tools, so with 22 action tools a
 * round passes 32 and defers them. Before Prologue #30 the roster went with find-tools: the model was offered the 11 and never
 * saw the rest. Now find-tools is offered with the roster whenever a round defers, whatever the role names.
 */
const WRITER_LOOKUPS = 22;
const LOOKUPS = WORDS.slice(0, WRITER_LOOKUPS).map(word => `Lookup ${word}`);
const ranOnly = (lookups: Record<string, number>, title: string) => assert.deepEqual(lookups, { [title]: 1 }, `only ${title} ran, once`);

test("PA-12: a writers round given 22 lookups is offered find-tools with all 22 on its roster though the role does not name it; found, a lookup is declared next and the call runs", { timeout: 60_000 }, async t => {
  let first: readonly OfferedTool[] = [], second: readonly OfferedTool[] = [];
  const f = await externalChecks(t, (turn, _messages, tools) => {
    if (turn === 1) first = tools;
    if (turn === 2) second = tools;
    return turn === 1 ? { tool: "find-tools", input: { query: "Lookup charlie" } }
      : turn === 2 ? { tool: toolTitled(tools, "Lookup charlie"), input: { job: "j-1" } }
      : { text: "查到了。" };
  }, undefined, { lookups: WRITER_LOOKUPS, eagerToolSchemas: DEFER_BEYOND });
  await f.start("查一下 j-1", { role_id: "writers", action_tools: f.refs.lookups, subagent_workspaces: f.writerWorkspaces });
  assert.ok(first.length > DEFER_BEYOND, `the round has more than ${DEFER_BEYOND} tools (${first.length})`);
  assert.ok(first.some(tool => tool.name === "find-tools" && tool.schema), "find-tools is declared though writers does not name it");
  for (const title of LOOKUPS) assert.ok(listedOnly(first).includes(toolTitled(first, title)), `${title} is on the roster`);
  const charlie = toolTitled(second, "Lookup charlie");
  assert.ok(second.find(tool => tool.name === charlie)?.schema, "the next request declares the found lookup's shape");
  ranOnly(f.calls.lookups, "Lookup charlie");
});

test("PA-12: a writers round given 22 lookups lists them on find-tools' roster, and the model's call of one by that name runs without finding it first", { timeout: 60_000 }, async t => {
  let first: readonly OfferedTool[] = [];
  const f = await externalChecks(t, (turn, _messages, tools) => {
    if (turn === 1) first = tools;
    return turn === 1 ? { tool: toolTitled(tools, "Lookup delta"), input: { job: "j-1" } } : { text: "查到了。" };
  }, undefined, { lookups: WRITER_LOOKUPS, eagerToolSchemas: DEFER_BEYOND });
  await f.start("查一下 j-1", { role_id: "writers", action_tools: f.refs.lookups, subagent_workspaces: f.writerWorkspaces });
  const delta = toolTitled(first, "Lookup delta");
  assert.ok(listedOnly(first).includes(delta), "Lookup delta is only listed by name");
  assert.equal(first.find(tool => tool.name === delta)?.schema, undefined, "its shape is not in the request");
  ranOnly(f.calls.lookups, "Lookup delta");
});

test("PA-12: with the default budget a round of more than 32 tools declares every tool's shape and lists none by name only", { timeout: 60_000 }, async t => {
  let first: readonly OfferedTool[] = [];
  const f = await externalChecks(t, (turn, _messages, tools) => {
    if (turn === 1) first = tools;
    return { text: "好。" };
  }, undefined, { lookups: WRITER_LOOKUPS });
  await f.start("查一下 j-1", { role_id: "writers", action_tools: f.refs.lookups, subagent_workspaces: f.writerWorkspaces });
  assert.ok(first.length > DEFER_BEYOND, `the round has more than ${DEFER_BEYOND} tools (${first.length})`);
  for (const title of LOOKUPS) assert.ok(first.find(tool => tool.name === toolTitled(first, title))?.schema, `${title} is declared with its shape`);
  assert.deepEqual(listedOnly(first), []);
  assert.equal(f.prompts.uses("system:agent-host/tool.effect.read").length, 1);
  assert.deepEqual(f.prompts.uses("system:agent-host/tool.effect.change"), []);
});

test("a declared irreversible action uses its own effect label without executing or presenting a review",
  { timeout: 60_000 }, async t => {
    let first: readonly OfferedTool[] = [];
    const f = await externalChecks(t, (_turn, _messages, tools) => {
      first = tools;
      return { text: "No change was requested." };
    }, undefined, { cancelEffect: "external_send" });
    await f.start("Explain the available operation.", { action_tools: [f.refs.cancel] });
    const label = f.prompts.inForce("system:agent-host", "tool.effect.irreversible");
    const offered = first.find(tool => tool.name === toolTitled(first, "Cancel job"));
    assert.equal(offered?.description, `${label.body} [${f.refs.cancel.provider_id} / ${f.refs.cancel.capability_id}]\nCancel job`);
    assert.equal(f.prompts.uses(label.use.key).length, 1);
    assert.deepEqual(f.prompts.uses("system:agent-host/tool.effect.change"), []);
    assert.deepEqual(f.prompts.uses("system:agent-host/tool.effect.read"), []);
    assert.equal(f.calls.cancel, 0);
    assert.equal(f.reviewed.length, 0);
  });
