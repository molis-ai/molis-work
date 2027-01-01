import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { projectPluginRevisionAt } from "./fixtures/project-plugin-settings.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import test from "node:test";
import { readLocalWebBody } from "@molis-ai/molis-work-app-local-host/testing";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

// Feed's capture rules declare no `max_body_bytes`, so they read every plugin route's default: 12 MiB of UTF-8 bytes (batch 109, user 2026-11-28).
test("W2-18-NATIVE-BODY-01 a Runtime plugin's route accepts Chinese within budget and refuses overflow before changing what is kept", async t => {
  let modelCalls = 0;
  const edge = await serveHomeRuntime(t, { completeText: async () => { modelCalls++; throw new Error('no model request expected'); } });
  const project = await edge.project('Plugin body test');
  assert.equal((await edge.request(`/api/settings/projects/${project.project_id}/plugins`, { method: 'POST', body: { plugin_id: builtinPluginUuid('feed'), expected_revision: await projectPluginRevisionAt(edge.origin, project.project_id) } })).status, 200);
  const path = `/projects/${project.project_id}/api/plugins/${builtinPluginUuid('feed')}/out-rules`;
  const input = { name: '中文规则', contains: '读取中文内容' };
  const saved = await edge.request(path, { method: 'POST', body: input });
  assert.equal(saved.status, 201, await saved.text());
  const before = await (await edge.request(path)).json();
  assert.equal(before.rules.length, 1);
  assert.equal(before.rules[0].name, input.name); assert.equal(before.rules[0].match.contains, input.contains);
  const limit = 12 * 1024 * 1024, body = JSON.stringify({ ...input, padding: '中'.repeat(4_200_000) });
  assert.ok(body.length < limit && Buffer.byteLength(body) > limit, 'counted in bytes, not characters');
  const oversized = await edge.request(path, { method: 'POST', raw: body });
  assert.deepEqual([oversized.status, (await oversized.json()).code], [413, 'actions.input_too_large']);
  assert.deepEqual(await (await edge.request(path)).json(), before, 'overflow leaves persistence unchanged');
  const malformed = await edge.request(path, { method: 'POST', raw: '{' });
  assert.deepEqual([malformed.status, (await malformed.json()).code], [400, 'actions.input_invalid']);
  assert.deepEqual(await (await edge.request(path)).json(), before, 'malformed JSON leaves persistence unchanged');
  assert.equal(modelCalls, 0);
});

// A platform route reads a JSON object (`readLocalWebBody`); `null`, an array, a number or a string is the caller's input error, answered
// 400 before the route's handler reads a field of it (it used to reach the handler and end in a 500). A plugin route's body is the
// plugin's to check: whatever JSON value was sent reaches it, and the plugin answers.
test("W2-18-NATIVE-BODY-02 a platform route refuses a body that is not a JSON object before its handler runs; a plugin route still gets the value as sent", async t => {
  const edge = await serveHomeRuntime(t, { completeText: async () => { throw new Error('no model request expected'); } });
  const project = await edge.project('Body shape test');
  // Two routes that read their body without checking it first: before, `null` ended in a 500 at both, and the composer's sources took
  // an array or a number as an empty request and answered 200. A string is not an object either.
  for (const route of ['/api/mainline/event/surfaces', '/api/composer/sources']) {
    for (const raw of ['null', '[]', '123', '"text"']) {
      const refused = await edge.request(`/projects/${project.project_id}${route}`, { method: 'POST', raw });
      assert.deepEqual([refused.status, (await refused.json()).code], [400, 'actions.input_invalid'], `${route} ${raw}`);
    }
  }
  const settings = `/api/settings/projects/${project.project_id}/plugins`, revision = await projectPluginRevisionAt(edge.origin, project.project_id);
  assert.equal((await edge.request(settings, { method: 'POST', body: { plugin_id: builtinPluginUuid('feed'), expected_revision: revision } })).status, 200);
  const rules = `/projects/${project.project_id}/api/plugins/${builtinPluginUuid('feed')}/out-rules/evaluate`;
  for (const raw of ['null', '[]', '123']) {
    const answered = await edge.request(rules, { method: 'POST', raw });
    const { code } = await answered.json();
    assert.equal(answered.status, 400, raw);
    assert.match(code, /^feed\./u, `${raw}: Feed itself answered, not the platform`);
  }
});

test("a request cancelled before the route starts reading does not wait for another body event", async () => {
  const request = new IncomingMessage(new Socket());
  const closed = once(request, "close");
  request.destroy();
  await closed;
  await assert.rejects(readLocalWebBody(request), { code: 'actions.cancelled' });
});

test("W2-18-NATIVE-BODY-01 split Runtime input stops decoding and parsing after the first refusal", async t => {
  const request = new IncomingMessage(new Socket());
  t.after(() => request.destroy());
  let converted = 0, parsed = 0;
  const originalParse = JSON.parse;
  t.mock.method(JSON, 'parse', (text: string, reviver?: Parameters<typeof JSON.parse>[1]) => {
    if (text.startsWith('{"native_body_marker":')) parsed++;
    return originalParse(text, reviver);
  });
  const limit = 256_000;
  const handled = assert.rejects(readLocalWebBody(request, limit), { code: 'actions.input_too_large' });
  request.emit('data', '{"native_body_marker":"'); request.emit('data', 'x'.repeat(limit + 1));
  await handled;
  const tail = Buffer.from('"}');
  Object.defineProperty(tail, Symbol.toPrimitive, { value: () => { converted++; return '"}'; } });
  request.emit('data', tail); request.emit('end');
  assert.deepEqual([converted, parsed], [0, 0]);
});
