import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import assert from "node:assert/strict";
import { projectFrameContent } from "./fixtures/project-frame-content.js";
import { platformDocuments } from "./fixtures/frame-documents.js";
import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BUILTIN_PLUGIN_IDS } from "@molis-ai/molis-work-app-local-host";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { seedDemoGoals } from "./fixtures/demo-seed.js";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { createLocalFeedSourceService } from "./fixtures/feed-library.js";

// Every plugin is content in the one workbench (specs/shell-page-exceptions, S7). Following every local link a seeded
// workbench offers, as a person opening it in the address bar would, each address is the workbench itself, leads into it,
// is not a page at all (data, a file), or is on the exception list below. Nothing else may be a whole page of its own.
const EXCEPTIONS: readonly (readonly [RegExp, string])[] = [
  [/^\/$/, "进入页：项目选择"],
  [/^\/onboarding(?:[/?]|$)/, "进入页：Onboarding"],
  [/^\/__ui\/catalog(?:[/?]|$)/, "开发规格板"],
  [/^\/im(?:[/?]|$)/, "协作服务"],
  [/[?&]frame=workbench(?:&|$)/, "沙箱框里的文档"],
];
const NAVIGATION = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", accept: "text/html" };

interface Answer { status: number; location: string | null; type: string; body: string }
/** A page navigation as a browser makes it. node:http, because fetch will not send the Sec-Fetch-* headers. */
const open = (origin: string, address: string) => new Promise<Answer>((resolve, reject) => {
  request(origin + address, { headers: NAVIGATION }, (response) => {
    let body = ""; response.setEncoding("utf8");
    response.on("data", (chunk) => { body += chunk; });
    response.on("end", () => resolve({ status: response.statusCode ?? 0, location: response.headers.location ?? null, type: String(response.headers["content-type"] ?? ""), body }));
  }).on("error", reject).end();
});
const LIMIT = 600;

async function seededHome(t: test.TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "molis-work-page-gate-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: directory });
  const project = await catalog.createProject({ display_name: "整页门禁", actor_id: "page-gate" });
  for (const plugin_id of BUILTIN_PLUGIN_IDS) catalog.addProjectPlugin({ project_id: project.project_id, plugin_id, actor_id: "page-gate" });
  catalog.close();
  for (const suffix of ["", "-wal", "-shm"]) await rm(project.database_path + suffix, { force: true });
  await seedDemoGoals(project.database_path, project.project_id);
  const store = new LocalProjectDatabase(project.database_path);
  // Feed has no sources until one is added; two give its source pages and their links something to show.
  const sources = createLocalFeedSourceService(store.db, project.project_id);
  await sources.register({ kind: "web_query", query: "整页门禁" });
  await sources.register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "page-gate" } });
  store.close();
  const server = createMolisWorkWebServer({ homeDirectory: directory, controlToken: "page-gate-test-control-token-0123456789" });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(directory, { recursive: true, force: true });
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return { origin: `http://127.0.0.1:${address.port}`, prefix: `/projects/${project.project_id}` };
}

const isWorkbench = (html: string) => /<body[^>]*class="[^"]*\bimmersive-workbench\b/.test(html);
const exceptionOf = (address: string) => EXCEPTIONS.find(([pattern]) => pattern.test(address))?.[1];

/** The local addresses a page links to: href attributes and GET forms, without fragments and data or file endpoints. */
function localLinks(html: string, base: string, origin: string): string[] {
  const found = new Set<string>();
  for (const content of platformDocuments(html)) {
    for (const link of localLinks(content, base, origin)) found.add(link);
  }
  const add = (raw: string) => {
    if (!raw || raw.startsWith("#") || raw.startsWith("__") || /^(?:javascript|data|blob|mailto):/i.test(raw) || raw.includes("${") || raw.includes("' +")) return;
    let url: URL;
    try { url = new URL(raw.replaceAll("&amp;", "&"), origin + base); } catch { return; }
    if (url.origin !== origin) return;
    if (/^\/(?:api|assets)\//.test(url.pathname) || /\/api\//.test(url.pathname) || /\.(?:js|css|json|png|svg|woff2?|ico|pdf|zip)$/i.test(url.pathname)) return;
    url.hash = "";
    found.add(url.pathname + url.search);
  };
  for (const match of html.matchAll(/\shref="([^"]*)"/g)) add(match[1]!);
  for (const match of html.matchAll(/<form\b[^>]*\saction="([^"]*)"[^>]*>/g)) if (!/\smethod="post"/i.test(match[0])) add(match[1]!);
  return [...found];
}

test("every local address a seeded workbench links to is the workbench, leads into it, or is on the exception list", { timeout: 300_000 }, async t => {
  const { origin, prefix } = await seededHome(t);
  // The model settings are walked from here: the last plugin that linked to them by address, Schedule, goes there through `host.returns`.
  const queue = ["/", `${prefix}/`, "/settings/models"], seen = new Set(queue), violations: string[] = [];
  const visit = async (address: string) => {
    let response = await open(origin, address);
    let landed = address;
    for (let hops = 0; response.status >= 300 && response.status < 400 && hops < 5; hops++) {
      const next = new URL(response.location!, origin + landed);
      landed = next.pathname + next.search;
      response = await open(origin, landed);
    }
    const { type, body } = response;
    if (!/text\/html/.test(type)) return [];
    const page = /<!doctype html>/i.test(body.slice(0, 2000)) || /<html[\s>]/i.test(body.slice(0, 2000));
    if (!page) return [];
    if (isWorkbench(body) || exceptionOf(landed)) {
      const project = /^(\/projects\/[^/]+)\/(?:goals\/[^/?]+)?$/u.exec(landed)?.[1];
      const frames = project && isWorkbench(body) ? await projectFrameContent(origin, project, body, landed) : "";
      return localLinks(body + frames, landed, origin);
    }
    violations.push(`${address}${landed === address ? "" : ` → ${landed}`} (${response.status}) is a page of its own`);
    return [];
  };
  while (queue.length && seen.size <= LIMIT) {
    const address = queue.shift()!;
    for (const next of await visit(address)) if (!seen.has(next) && seen.size < LIMIT) { seen.add(next); queue.push(next); }
  }
  t.diagnostic(`followed ${seen.size} local addresses`);
  // The number only guards that the crawl really walked the workbench. It was 41 until the Goal-era /decisions page, which one
  // link in the relation editor opened, was removed (specs/archive/repository-anti-corruption, W2-02): that link is `/` now. It was 40
  // until the Experiments plugin was deleted (2026-10-10): its page linked to the former TypeSafe setup page, one address
  // fewer to follow.
  assert.ok(seen.has(prefix + "/settings/workspaces"));
  assert.ok([...seen].some(address => address.startsWith("/settings/runtimes?") && address.endsWith("project=" + prefix.split("/").at(-1))));
  assert.ok(![...seen].some(address => address.startsWith("/projects/settings/")), "settings remain global from a deep link");
  assert.ok(seen.size >= 39, `the crawl reached only ${seen.size} addresses`);
  assert.deepEqual(violations, []);

  // Every same-origin href on the project page (including static assets and plugin links to global settings) must open with status < 400
  // and keep global settings outside the project URL prefix.
  const projectId = prefix.split("/").at(-1)!;
  const owner = await (await fetch(origin + prefix + "/")).text();
  const frames = await projectFrameContent(origin, prefix, owner);
  const page = owner + platformDocuments(owner).join("\n") + frames;
  const links = [...new Set([...page.matchAll(/href="(\/(?!\/)[^"#]*)/g)].map(match => match[1]!.replaceAll("&amp;", "&")))];
  assert.ok(links.length > 10, "the page carries its links");
  assert.ok(links.some(link => link.startsWith("/settings/connections")), "a Plugin links to /settings/connections");
  for (const global of ["/settings/models", "/settings/connections"])
    assert.ok(!links.some(link => link.startsWith(prefix + global)), `${global} is not rewritten under the project`);
  const connector = links.find(link => link.startsWith("/settings/connections?"));
  assert.ok(connector);
  assert.equal(new URL(connector, origin).searchParams.get("project"), projectId);
  const broken: string[] = [];
  for (const link of links) {
    const response = await fetch(origin + link, { redirect: "manual" });
    await response.arrayBuffer();
    if (response.status >= 400) broken.push(`${response.status} ${link}`);
  }
  assert.deepEqual(broken, []);
});

test("the workbench is one page: plugin content brings no page shell of its own", async t => {
  const { origin, prefix } = await seededHome(t);
  const homePages = PAGE_REGISTRATIONS.filter(entry => entry.manifest.runtime?.scope === "home").map(entry => `/plugins/${entry.manifest.plugin_uuid}`);
  for (const address of [prefix + "/", ...homePages]) {
    const html = (await open(origin, address)).body;
    assert.ok(isWorkbench(html), address);
    // Project and Home entrypoints both mount fragments in one Host document.
    assert.equal(html.match(/<!doctype html>/gi)?.length, 1, address);
    assert.equal(html.match(/<html[\s>]/gi)?.length, 1, address);
    assert.equal(html.match(/<body[\s>]/gi)?.length, 1, address);
    assert.doesNotMatch(html, /class="[^"]*\b(?:project-preferences-chrome|settings-nav-back|artifact-shell|plugin-page-workspace)\b/);
    const leaving = [...html.matchAll(/<a\b[^>]*>/g)].map(match => match[0])
      .filter(tag => /\starget="_blank"/.test(tag) && /\shref="\/(?!\/)/.test(tag) && !/\sdownload[\s>=]/.test(tag));
    assert.deepEqual(leaving, [], address);
  }
});
