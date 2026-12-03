import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { PERSONAL_SPACE_PROJECT_ID, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";
import { partitionDatabasePath } from "@molis-ai/molis-work-module-projects";
import type { OnboardingDraftBatch, OnboardingDraftInput } from "@molis-ai/molis-work-contracts/platform/plugin-onboarding";
import { molisWorkHostProjectReference, onboardingTakers } from "@molis-ai/molis-work-app-local-host";
import { TODO_PLUGIN_ID } from "@molis-ai/molis-work-plugin-todo/contract";
import { openTodoStore } from "./fixtures/plugin-home-stores.js";
import { withContextJourneys, type ContextJourney } from "../apps/local-host/dist/context-onboarding-store.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { specEvidenceDirectory } from "./fixtures/review-evidence.js";

const MAIL = "小王你好，请周五前发新版方案，预算等小李确认。另外，下周的团建改到周四，大家知悉。";
const TODOS = JSON.stringify({
  candidates: [
    { ref: "c1", kind: "request", title: "发送新版方案", why: "张总要求周五前收到", owner: { who: "你", stated: true }, due: { date: null, phrase: null },
      evidence: [{ material: 1, excerpt: "请周五前发新版方案" }], depends_on: ["c2"] },
    { ref: "c2", kind: "waiting", title: "等待小李确认预算", why: "预算要小李确认", owner: { who: "小李", stated: true }, due: { date: null, phrase: null },
      waiting: { who: "小李", what: "确认预算" }, evidence: [{ material: 1, excerpt: "预算等小李确认" }] },
    { ref: "c3", kind: "suggestion", title: "今天催小李确认预算", why: "预算影响周五交付", owner: { who: "你", stated: false }, due: { date: null, phrase: null },
      evidence: [{ material: 1, excerpt: "预算等小李确认" }] },
  ],
  reference_only: [{ summary: "团建改到周四（通知）", material: 1 }],
});

for (const width of [1440, 390]) test(`Onboarding ${width}px: the overview and todo drafts side by side; kept drafts become the new project's todos and Todo opens`, { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, async () => TODOS);
  if (!browser) return;
  const child=await pluginFrameBrowser(t,browser,"todo");
  const { command, sessionId, evaluate, waitFor, navigate, click, origin, homeDirectory, localHost, web } = browser;
  // A journey that has already read its material and drafted from it: the drafts are a real batch of the plugin that declares it drafts (Todo),
  // made by its own declared action (contract-design §2.5).
  const id = randomUUID();
  const drafter = onboardingTakers("drafts")[0]!;
  assert.equal(drafter.plugin_id, TODO_PLUGIN_ID);
  // Drafts are made in the personal space (the new project does not exist yet) and go with the new project (batch 108); the person has
  // Todo there, since the platform adds no plugin to the personal space on its own.
  await addProjectPlugin(web, PERSONAL_SPACE_PROJECT_ID, "todo");
  const space = localHost.actionClient(molisWorkHostProjectReference({ databasePath: partitionDatabasePath(homeDirectory, PERSONAL_SPACE_PROJECT_ID), projectId: PERSONAL_SPACE_PROJECT_ID }));
  const { batch } = await space.invoke({ actor_id: "web-user", project_id: PERSONAL_SPACE_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...drafter.take.action.permissions] },
    drafter.take as ActionDefinition<OnboardingDraftInput, { batch: OnboardingDraftBatch }>,
    { title: "开始使用时整理的待办", origin: "onboarding", request_id: `onboarding:${id}:e2e:1`, materials: [{ title: "张总：新版方案", text: MAIL }] });
  // The journey's staging holds the mail as its file and its text, under its digest (docs/system/HOME-DATA.md).
  const sha256 = createHash("sha256").update(MAIL).digest("hex"), bytes = Buffer.byteLength(MAIL);
  const reference = { source_id: "m1", version: 1 as const, label: "S1", title: "张总：新版方案", path: "mail.md", text: { sha256, bytes, chars: MAIL.length },
    original: { filename: "mail.md", mime: "text/markdown", sha256, size_bytes: bytes } };
  for (const kind of ["files", "texts"]) {
    const directory = join(homeDirectory, "context-onboarding", "journeys", id, kind);
    await mkdir(directory, { recursive: true }); await writeFile(join(directory, sha256), MAIL);
  }
  withContextJourneys(homeDirectory, store => {
    const journey = store.create(id) as ContextJourney;
    journey.sources = [{ kind: "browser", selected: true, references: [reference] }];
    journey.phase = "review";
    journey.summary = { title: "新版方案", body: "张总要求周五前发新版方案，预算等小李确认。[S1]", references: [reference] };
    journey.drafts = { plugin_id: drafter.plugin_id, surface: drafter.project_plugin_id, status: "ready", key: "e2e", batches: [{ batch_id: batch.batch_id, snapshot: batch }],
      total: 1, error: null, timing: { ms: 0, calls: 0 } };
    return store.save(journey);
  });
  const output = new URL(`../${specEvidenceDirectory("specs/archive/todo-plugin/verification")}/`, import.meta.url);
  await mkdir(output, { recursive: true });
  await command("Emulation.setDeviceMetricsOverride", { width, height: width === 390 ? 844 : 950, deviceScaleFactor: 1, mobile: width === 390 }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/onboarding?mode=new-project&journey=${id}` }, sessionId));
  await waitFor("document.querySelectorAll('[data-draft]').length === 3");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-draft]')].map(node => node.checked)"), [true, true, false]);
  assert.match(String(await evaluate("document.querySelector('[data-action=adopt]').textContent")), /采用，加入 2 项待办并开始/);
  assert.match(String(await evaluate("document.querySelector('.cx-drafts').textContent")), /“请周五前发新版方案”/);
  assert.ok(await evaluate("document.documentElement.scrollWidth <= window.innerWidth"), "不横向滚动");
  await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  await writeFile(new URL(`onboarding-drafts-${width}.png`, output), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png", captureBeyondViewport: true }, sessionId)).data, "base64"));

  // Keep only the first one; the rest wait in Todo.
  await click(".cx-draft:nth-of-type(2) [data-draft]");
  await waitFor("document.querySelector('[data-action=adopt]').textContent.includes('加入 1 项待办')");
  await navigate(() => click("[data-action=adopt]"));
  // The new project opens on Todo by itself, and the link's request leaves the address once honored.
  await waitFor("location.pathname.startsWith('/projects/') && document.body.dataset.desktopSurface === 'todo'", 15_000);
  assert.equal(await evaluate("new URL(location.href).searchParams.has('openPlugin')"), false);
  const adoptedProject = String(await evaluate("location.pathname.split('/')[2]"));
  const store = openTodoStore(homeDirectory, undefined, adoptedProject);
  try {
    const items = store.list({ actor: "user", actorId: "test" });
    assert.deepEqual(items.map(item => item.title), ["发送新版方案"]);
    assert.equal(items[0]!.sources[0]!.kind, "onboarding");
  } finally { store.close(); }
  await child.waitFor("!document.querySelector('[data-todo-view=review]').hidden");
});
