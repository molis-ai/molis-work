// The first opening of a project takes seconds: its page is sent in two parts, the frame before any plugin starts and the page once they have.
import assert from "node:assert/strict";
import { rm, writeFile } from "node:fs/promises";
import test from "node:test";
import { keepProjectLine } from "../apps/local-host/dist/project-arrival.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

const VISIT = { "sec-fetch-dest": "document", "sec-fetch-mode": "navigate", "sec-fetch-site": "none", accept: "text/html" };
const count = (html: string, part: string) => html.split(part).length - 1;

test("a visit to a project that is not open is answered with its frame first, then with the page in the same document", { timeout: 60_000 }, async t => {
  const f = await serveHomeRuntime(t), project = await f.project("Opening <first>"), path = `/projects/${project.project_id}/`;
  const open = () => f.host.projects().some(one => one.project_id === project.project_id && one.state === "ready");
  await f.host.closeProject(project.reference);
  assert.equal(open(), false);

  const response = await f.request(path, { headers: VISIT });
  assert.equal(response.status, 200);
  const reader = response.body!.getReader(), decoder = new TextDecoder();
  let html = "", wasOpen: boolean | undefined;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    html += decoder.decode(value, { stream: true });
    if (wasOpen === undefined && html.includes("data-opening-said")) wasOpen = open();
  }
  assert.equal(wasOpen, false, "the frame is there before the project is open");
  const [frame, page] = [html.slice(0, html.indexOf("data-opening-said")), html.slice(html.indexOf("data-opening-said"))];
  assert.match(frame, /<h1>Opening &lt;first&gt;<\/h1>/);
  assert.ok(!frame.includes("home-waiting"), "nothing was ever on this project's line, so no rows are promised");
  assert.ok(!frame.includes('data-work-surface="home"') && page.includes('data-work-surface="home"'));
  const named = [...frame.slice(frame.indexOf('<div class="app">')).matchAll(/ id="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(named, [], "the frame names no element the page names");
  for (const once of ["<!doctype html>", "<body", "</html>", 'src="/assets/molis-work-workbench.js"']) assert.equal(count(html, once), 1, once);
  assert.ok(html.indexOf('opening="behind"') < html.indexOf('src="/assets/molis-work-mainline.js"'), "the frame is behind the page before its scripts run");

  assert.equal(open(), true);
  assert.ok(!(await (await f.request(path, { headers: VISIT })).text()).includes("data-opening"), "a project that is open is answered whole");
  await f.host.closeProject(project.reference);
  await f.host.withProject(project.reference, () => {});
  assert.equal(open(), true);
  assert.ok((await (await f.request(path, { headers: VISIT })).text()).includes("data-opening"), "something else opened it without its plugins, which are what takes the time");
  await f.host.closeProject(project.reference);
  assert.ok(!(await (await f.request(path)).text()).includes("data-opening"), "what is not a person's visit is answered whole");
});

test("a project whose line had something shows where it will stand; one that cannot open is asked for again and says why", { timeout: 60_000 }, async t => {
  const f = await serveHomeRuntime(t), project = await f.project("Rows"), path = `/projects/${project.project_id}/`;
  keepProjectLine(f.home, project.project_id, { read_at: new Date().toISOString(), waiting: 0, yours: 0, now: null, rows: [], past: { title: "Done", at: new Date().toISOString() } });
  await f.host.closeProject(project.reference);
  const html = await (await f.request(path, { headers: VISIT })).text();
  assert.equal(count(html, 'class="home-waiting"'), 2, "in the frame, and in the page while its home is read");

  await f.host.closeProject(project.reference);
  await Promise.all(["-wal", "-shm"].map(end => rm(project.database_path + end, { force: true })));
  await writeFile(project.database_path, "not a database");
  const begun = await (await f.request(path, { headers: VISIT })).text();
  assert.match(begun, /data-opening-said[\s\S]*<script>location\.replace\(location\.href\)<\/script><\/body><\/html>$/);
  const again = await f.request(path, { headers: VISIT });
  assert.ok(again.status >= 400, `answered whole, with its status: ${again.status}`);
  assert.ok(!(await again.text()).includes("data-opening"));
});

test("a visit while something else is starting the project's plugins is not held until they have started", { timeout: 60_000 }, async t => {
  const f = await serveHomeRuntime(t), project = await f.project("Under way");
  await f.host.closeProject(project.reference);
  const starting = f.host.withProject(project.reference, () => {}, { activatePlugins: true });
  assert.equal(await f.host.projectPluginsUp(project.reference), false);
  assert.ok((await (await f.request(`/projects/${project.project_id}/`, { headers: VISIT })).text()).includes("data-opening"));
  await starting;
  assert.equal(await f.host.projectPluginsUp(project.reference), true);
});
