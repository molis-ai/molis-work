import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { projectPluginRevisionAt } from "./fixtures/project-plugin-settings.js";
import assert from "node:assert/strict";
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import test from "node:test";
import { readLocalWebBody } from "@molis-ai/molis-work-app-local-host";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

// Schedule's routes declare no `max_body_bytes`, so they read every plugin route's default: 12 MiB of UTF-8 bytes (batch 109, user 2026-11-28).
test("W2-18-NATIVE-BODY-01 Runtime Schedule accepts Chinese within budget and refuses overflow before changing persisted tasks", async t => {
  let modelCalls = 0;
  const edge = await serveHomeRuntime(t, { completeText: async () => { modelCalls++; throw new Error('no model request expected'); } });
  const project = await edge.project('Schedule body test');
  assert.equal((await edge.request(`/api/settings/projects/${project.project_id}/plugins`, { method: 'POST', body: { plugin_id: builtinPluginUuid('schedule'), expected_revision: await projectPluginRevisionAt(edge.origin, project.project_id) } })).status, 200);
  const path = `/projects/${project.project_id}/api/plugins/4bf2ba62-9fbf-4992-afb8-a439d8224336`;
  const input = { title: '中文任务', instructions: '读取中文内容', time: '08:30' };
  const saved = await edge.request(path + '/tasks', { method: 'POST', body: input });
  assert.equal(saved.status, 201, await saved.text());
  const before = await (await edge.request(path + '/list')).json();
  assert.equal(before.tasks.length, 1);
  assert.equal(before.tasks[0].title, input.title); assert.equal(before.tasks[0].instructions, input.instructions);
  const limit = 12 * 1024 * 1024, body = JSON.stringify({ ...input, padding: '中'.repeat(4_200_000) });
  assert.ok(body.length < limit && Buffer.byteLength(body) > limit, 'counted in bytes, not characters');
  const oversized = await edge.request(path + '/tasks', { method: 'POST', raw: body });
  assert.deepEqual([oversized.status, (await oversized.json()).code], [413, 'actions.input_too_large']);
  assert.deepEqual(await (await edge.request(path + '/list')).json(), before, 'overflow leaves persistence unchanged');
  const malformed = await edge.request(path + '/tasks', { method: 'POST', raw: '{' });
  assert.deepEqual([malformed.status, (await malformed.json()).code], [400, 'actions.input_invalid']);
  assert.deepEqual(await (await edge.request(path + '/list')).json(), before, 'malformed JSON leaves persistence unchanged');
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
  assert.equal((await edge.request(settings, { method: 'POST', body: { plugin_id: builtinPluginUuid('schedule'), expected_revision: revision } })).status, 200);
  const tasks = `/projects/${project.project_id}/api/plugins/4bf2ba62-9fbf-4992-afb8-a439d8224336/tasks`;
  for (const raw of ['null', '[]', '123']) {
    const answered = await edge.request(tasks, { method: 'POST', raw });
    const { code } = await answered.json();
    assert.equal(answered.status, 400, raw);
    assert.match(code, /^schedule\./u, `${raw}: Schedule itself answered, not the platform`);
  }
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
