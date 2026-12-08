import { actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { OwnedUiContribution, StagePagePublisher, UiContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import {
  THEME_BOOTSTRAP_SCRIPT,
  VISUAL_FOUNDATION_CLIENT_SCRIPT,
  VISUAL_FOUNDATION_STYLES,
} from "@molis-ai/molis-work-design-system";
import {
  BUILTIN_PLUGIN_CATALOG,
  WORKBENCH_UI_SLOTS,
  createWorkbenchUiHost,
  mountContributionsOf,
  renderWorkbenchDocument,
  renderWorkbenchRefreshDocument,
  renderStagePage,
} from "@molis-ai/molis-work-app-workbench";
import { renderMolisWorkPrimitiveCatalog } from "@molis-ai/molis-work-app-workbench/board";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { installHostUiText, runWithLocale } from "@molis-ai/molis-work-app-local-host";
import { surfaceRenderer, surfaceRenderers, type SurfaceCallModel } from "@molis-ai/molis-work-plugin-goals/page";
import { GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";

test("Workbench owns the document shell and escapes document metadata", () => {
  const html = renderWorkbenchDocument({
    preamble_html: "<!-- product direction -->\n",
    lang: 'zh-CN" data-hostile="true',
    title: "Goal <One>",
    head_html: '<link rel="stylesheet" href="/workbench.css">',
    body_attributes: {
      "data-board-view": "current",
      "data-project": 'project-1" data-hostile="true',
      hidden: false,
    },
    body_html: '<main data-workbench-main>真实页面</main>',
  });

  assert.match(html, /^<!-- product direction -->\n<!doctype html>/);
  assert.match(html, /<html lang="zh-CN&quot; data-hostile=&quot;true">/);
  assert.match(html, /<title>Goal &lt;One&gt;<\/title>/);
  assert.match(html, /data-project="project-1&quot; data-hostile=&quot;true"/);
  assert.doesNotMatch(html, /<body[^>]*\shidden(?:\s|>)/);
  assert.match(html, /<main data-workbench-main>真实页面<\/main>/);
});

// K1-01: the real document shell uses the shared escaping for metadata and body attributes.
test("K1-01 document metadata keeps hostile markup inside its text and attribute values", () => {
  const value = `O'Reilly & </title><img src=x onerror="alert(1)">`;
  const html = renderWorkbenchDocument({ lang: "en", title: value, head_html: "", body_attributes: { title: value }, body_html: "<main>safe</main>" });
  assert.match(html, /<title>O&#039;Reilly &amp; &lt;\/title&gt;&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;<\/title>/);
  assert.match(html, /<body title="O&#039;Reilly &amp; &lt;\/title&gt;&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;">/);
  assert.equal(html.match(/<body[^>]*>/)?.[0], '<body title="O&#039;Reilly &amp; &lt;/title&gt;&lt;img src=x onerror=&quot;alert(1)&quot;&gt;">');
  assert.doesNotMatch(html, /<img/);
});

test("RAC-2680/RAC-2682 Host refresh documents preserve content bytes, escape attributes and keep absent content empty", () => {
  const body = '\n    <section data-document-pane>Content &amp; context</section>\n  ';
  assert.equal(renderWorkbenchRefreshDocument({
    body_html: body,
    body_attributes: { "data-board-view": "archive", title: 'a" & <tag>', inert: true, hidden: false },
  }), '<!doctype html><html><body data-board-view="archive" title="a&quot; &amp; &lt;tag&gt;" inert>' + body + '</body></html>');
  assert.equal(renderWorkbenchRefreshDocument({ body_html: "", body_attributes: { "data-board-view": "current" } }), "");
});

test("UI Host mounts only declared Plugin surfaces into compatible Workbench slots", () => {
  const contribution: OwnedUiContribution<{ title: string }> = {
    descriptor: {
      contribution_id: "io.molis.work.test.ui.v1",
      plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144",
      kind: "embedded",
      label: "Test",
      surfaces: [
        { surface_id: "panel", target_slot_id: "workbench.main", format: "declarative-html" },
      ],
      slots: [],
    },
    render: ({ model }) => `<article>${model.title}</article>`,
  };
  const host = new UiHost();
  host.register(contribution);
  // UIERR-01 / UIERR-02: rejected duplicates and missing content preserve the current registry.
  const before = host.list();
  assert.throws(() => host.register(contribution), (error: unknown) => error instanceof ActionError
    && error.code === "ui_host.contribution_conflict" && error.kind === "conflict" && actionHttpStatus(error) === 409);
  assert.throws(() => host.render({ contribution_id: "missing-uierr", surface: "panel", model: { title: "Missing" } }), (error: unknown) => error instanceof ActionError
    && error.code === "ui_host.contribution_not_found" && error.kind === "not_found" && actionHttpStatus(error) === 404);
  assert.deepEqual(host.list(), before);


  const mounted = host.mount({
    slot: WORKBENCH_UI_SLOTS.main,
    contribution: {
      contribution_id: contribution.descriptor.contribution_id,
      surface: "panel",
      model: { title: "Mounted" },
    },
  });
  assert.deepEqual(mounted, {
    slot_id: "workbench.main",
    contribution_id: "io.molis.work.test.ui.v1",
    surface: "panel",
    html: "<article>Mounted</article>",
  });
  assert.throws(
    () => host.mount({
      slot: WORKBENCH_UI_SLOTS.directory,
      contribution: {
        contribution_id: contribution.descriptor.contribution_id,
        surface: "panel",
        model: { title: "Wrong slot" },
      },
    }),
    (error) => error instanceof ActionError && error.code === "ui_host.slot_incompatible" && error.kind === "invalid" && actionHttpStatus(error) === 400,
  );
  assert.throws(
    () => host.mount({
      slot: WORKBENCH_UI_SLOTS.main,
      contribution: {
        contribution_id: contribution.descriptor.contribution_id,
        surface: "missing",
        model: { title: "Missing surface" },
      },
    }),
    (error) => error instanceof ActionError && error.code === "ui_host.surface_invalid" && error.kind === "invalid" && actionHttpStatus(error) === 400,
  );
});

test("W5-06 UI Host mounts a surface in the slot its contribution declares, and only in a slot this host offers", () => {
  const contribution: OwnedUiContribution<SurfaceCallModel<{ tag: string }>> = {
    descriptor: {
      contribution_id: "io.molis.work.test.declared.v1",
      plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144",
      kind: "embedded",
      label: "Test",
      surfaces: [
        { surface_id: "panel", target_slot_id: "workbench.main", format: "declarative-html" },
        { surface_id: "elsewhere", target_slot_id: "workbench.side", format: "declarative-html" },
      ],
      slots: [],
    },
    render: ({ surface, model }) => `<${model.primitives.tag} data-surface="${surface}">${model.kind}:${model.args.join(",")}</${model.primitives.tag}>`,
  };
  const host = new UiHost({ slots: [WORKBENCH_UI_SLOTS.main] });
  host.register(contribution);
  const id = contribution.descriptor.contribution_id;
  assert.deepEqual(host.mountDeclared({ contribution_id: id, surface: "panel", model: { kind: "panel", args: ["a"], primitives: { tag: "p" } } }), {
    slot_id: "workbench.main",
    contribution_id: id,
    surface: "panel",
    html: '<p data-surface="panel">panel:a</p>',
  });
  // The surface names a slot this host was not given: refused, never mounted in another slot.
  assert.throws(
    () => host.mountDeclared({ contribution_id: id, surface: "elsewhere", model: { kind: "elsewhere", args: [], primitives: { tag: "p" } } }),
    (error) => error instanceof ActionError && error.code === "ui_host.slot_incompatible" && error.kind === "invalid" && actionHttpStatus(error) === 400,
  );
  assert.throws(
    () => host.mountDeclared({ contribution_id: id, surface: "missing", model: { kind: "missing", args: [], primitives: { tag: "p" } } }),
    (error) => error instanceof ActionError && error.code === "ui_host.surface_invalid",
  );
  assert.throws(
    () => host.mountDeclared({ contribution_id: "io.molis.work.test.absent.v1", surface: "panel", model: { kind: "panel", args: [], primitives: { tag: "p" } } }),
    (error) => error instanceof ActionError && error.code === "ui_host.contribution_not_found",
  );

  // A renderer built from a method→surface map hands each call to the declared surface as { kind, args, primitives }. The builder is the
  // Goals page's (the one such builder); the mount it is given is the UiHost's `mountDeclared`, as the workbench gives it.
  const mount = (contributionId: string, surface: string, model: unknown): string => host.mountDeclared({ contribution_id: contributionId, surface, model }).html;
  const renderer = surfaceRenderers<{ renderPanel: (value: string, count: number) => string }, { tag: string }>(mount, id, { renderPanel: "panel" })({ tag: "em" });
  assert.equal(renderer.renderPanel("x", 2), '<em data-surface="panel">panel:x,2</em>');
  const render = surfaceRenderer<(value: string) => string, { tag: string }>(mount, id, "panel")({ tag: "b" });
  assert.equal(render("y"), '<b data-surface="panel">panel:y</b>');
});

/**
 * Where a surface may mount: a slot the Workbench host offers, or a slot another contribution opens (`descriptor.slots`) when the plugin
 * that contribution belongs to lists the surface's plugin in its Manifest `ui.embedded_plugins`. Anything else is a problem.
 */
function surfaceSlotProblems(
  descriptors: readonly { contribution_id: string; plugin_id: string; surfaces?: readonly { surface_id: string; target_slot_id: string }[]; slots: readonly { slot_id: string }[] }[],
  embeddedBy: ReadonlyMap<string, readonly string[]>,
): string[] {
  const offered = new Set(Object.values(WORKBENCH_UI_SLOTS).map((slot) => slot.slot_id));
  const problems: string[] = [];
  for (const descriptor of descriptors) {
    for (const surface of descriptor.surfaces ?? []) {
      if ((offered as Set<string>).has(surface.target_slot_id)) continue;
      const openers = descriptors.filter((other) => other.slots.some((slot) => slot.slot_id === surface.target_slot_id));
      if (openers.length === 0) {
        problems.push(`${descriptor.contribution_id} ${surface.surface_id} declares ${surface.target_slot_id}, which neither the Workbench host offers nor a contribution opens`);
      } else if (!openers.some((opener) => embeddedBy.get(opener.plugin_id)?.includes(descriptor.plugin_id))) {
        problems.push(`${descriptor.contribution_id} ${surface.surface_id} declares ${surface.target_slot_id}, opened by ${openers.map((opener) => opener.plugin_id).join(", ")}, whose Manifest ui.embedded_plugins does not list ${descriptor.plugin_id}`);
      }
    }
  }
  return problems;
}

test("T-116 a page is mounted only on its own plugin's contributions: another plugin's contribution id is refused by the host", () => {
  const host = createWorkbenchUiHost();
  const mountable = host.list().filter(item => (item.surfaces?.length ?? 0) > 0);
  const own = mountable.find(item => item.plugin_id === GOALS_PLUGIN_ID), foreign = mountable.find(item => item.plugin_id !== GOALS_PLUGIN_ID);
  assert.ok(own && foreign, "the workbench host holds Goals' contributions and another plugin's");
  const code = (expected: string, kind?: string) => (error: unknown) => error instanceof ActionError && error.code === expected && (kind === undefined || error.kind === kind);
  const mount = mountContributionsOf(GOALS_PLUGIN_ID, host);
  // The Goals page's mount: a contribution another plugin owns is refused, whatever surface it names.
  assert.throws(() => mount(foreign.contribution_id, foreign.surfaces![0]!.surface_id, {}), code("ui_host.plugin_denied", "forbidden"));
  assert.throws(() => host.mountDeclared({ contribution_id: foreign.contribution_id, surface: foreign.surfaces![0]!.surface_id, model: {} }, GOALS_PLUGIN_ID), code("ui_host.plugin_denied"));
  // Its own contribution passes the owner check: it stops at the next check (this surface is not declared), not at ownership.
  assert.throws(() => mount(own.contribution_id, "no-such-surface", {}), code("ui_host.surface_invalid"));
  assert.throws(() => mount("io.molis.work.absent.v1", "panel", {}), code("ui_host.contribution_not_found"));
  // Without an owner the host mounts as before: the same foreign contribution is not refused for ownership.
  assert.throws(() => host.mountDeclared({ contribution_id: foreign.contribution_id, surface: "no-such-surface", model: {} }), code("ui_host.surface_invalid"));
});

test("RAC-2682 page parts are a synchronous snapshot and overlays belong to the same contribution", () => {
  const seen: string[] = [], value = { text: "original" };
  let retained: StagePagePublisher | undefined;
  const contribution: UiContribution<{ page?: StagePagePublisher }> = {
    descriptor: { contribution_id: "page.probe", kind: "primary-page", label: "Page", slots: [], surfaces: [
      { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
      { surface_id: "dialog", target_slot_id: "workbench.overlay", format: "declarative-html" },
    ] },
    render({ model, surface }) {
      seen.push(surface);
      if (surface === "workbench") {
        retained = model.page;
        model.page?.publish({ title: "Original", bootstrap: { id: "data", value }, overlays: { before_global_search: "dialog" } });
      } else assert.equal(model.page, undefined, "overlays cannot publish another page result");
      return `<section>${surface}</section>`;
    },
  };
  const rendered = renderStagePage(contribution, {}, "probe", true);
  assert.deepEqual(seen, ["workbench", "dialog"]);
  assert.equal(rendered.page?.before_global_search, "<section>dialog</section>");
  retained!.publish({ title: "Too late" }); value.text = "mutated";
  assert.equal(rendered.page?.parts.title, "Original");
  assert.deepEqual(rendered.page?.parts.bootstrap?.value, { text: "original" });
  assert.throws(() => renderStagePage({ ...contribution, render({ model }) {
    (model as { page?: { publish(v: unknown): void } }).page?.publish({ overlays: { before_global_search: "foreign-dialog" } }); return "main";
  } }, {}, "probe", true), /Page overlay is not declared/);
});

test("W5-06 every surface a Workbench contribution declares names a slot the Workbench host offers, or one a plugin that embeds it opens", () => {
  const embeddedBy = new Map(BUILTIN_PLUGIN_CATALOG.map((entry) => [entry.manifest.plugin_uuid, entry.manifest.ui.embedded_plugins ?? []]));
  const descriptors = createWorkbenchUiHost().list();
  assert.deepEqual(surfaceSlotProblems(descriptors, embeddedBy), []);
  // The Coding page's slots are filled by the browsers it embeds, so the check above is not vacuous for them.
  assert.ok(descriptors.some((descriptor) => descriptor.surfaces?.some((surface) => surface.target_slot_id === "coding.companion-directory")));

  const opens = { contribution_id: "x.opener.ui.v1", plugin_id: "522e9f90-5641-451c-9706-e1141a46031a", slots: [{ slot_id: "x.opener.inner" }] };
  const embedded = { contribution_id: "x.embedded.ui.v1", plugin_id: "a01abdca-0e66-4322-94ca-a351c770a9e8", slots: [], surfaces: [{ surface_id: "s", target_slot_id: "x.opener.inner" }] };
  assert.deepEqual(surfaceSlotProblems([opens, embedded], new Map([["522e9f90-5641-451c-9706-e1141a46031a", ["a01abdca-0e66-4322-94ca-a351c770a9e8"]]])), []);
  // A slot nobody opens stays refused.
  assert.equal(surfaceSlotProblems([opens, { ...embedded, surfaces: [{ surface_id: "s", target_slot_id: "x.opener.nowhere" }] }], new Map([["522e9f90-5641-451c-9706-e1141a46031a", ["a01abdca-0e66-4322-94ca-a351c770a9e8"]]])).length, 1);
  // A slot a plugin opens is not open to a plugin its Manifest does not list.
  assert.equal(surfaceSlotProblems([opens, embedded], new Map([["522e9f90-5641-451c-9706-e1141a46031a", ["x.other"]]])).length, 1);
  assert.equal(surfaceSlotProblems([opens, embedded], new Map()).length, 1);
});

test("Workbench registers Native Plugin surfaces against stable slots", () => {
  const descriptors = createWorkbenchUiHost().list();
  for (const id of ["io.molis.work.native.goals.proposal", "io.molis.work.native.goals.decision-results"]) {
    assert.ok(descriptors.some(item => item.contribution_id === id), `${id} must be registered`);
  }
  const feed = descriptors.find((item) => item.contribution_id === "io.molis.work.native.feed.ui.v1");
  assert.ok(feed);
  assert.deepEqual(
    new Set(feed.surfaces?.map((surface) => surface.target_slot_id)),
    new Set(["workbench.directory", "workbench.main", "workbench.overlay"]),
  );
  const shelf = descriptors.find((item) => item.contribution_id === "io.molis.work.native.shelf.ui.v1");
  assert.ok(shelf);
  assert.deepEqual(
    new Set(shelf.surfaces?.map((surface) => surface.target_slot_id)),
    new Set(["workbench.side"]),
  );
  const shelfSettings = descriptors.find((item) => item.contribution_id === "io.molis.work.native.shelf.settings.v1");
  assert.ok(shelfSettings);
  assert.equal(shelfSettings.kind, "settings-page");
  assert.deepEqual(
    new Set(shelfSettings.surfaces?.map((surface) => surface.target_slot_id)),
    new Set(["workbench.settings"]),
  );
});

test("primitive catalog page is a local document with theme controls", () => {
  installHostUiText();
  const html = runWithLocale("zh", () => renderMolisWorkPrimitiveCatalog());
  // Soft Workbench rollout: the catalog is the component board (specs/archive/soft-workbench-rollout).
  assert.match(html, /<title>组件板/);
  assert.match(html, /class="mw-catalog"/);
  assert.match(html, /href="\/assets\/molis-work-settings.css"/);
  assert.match(html, /data-theme-option="dark"/);
  assert.match(html, /data-primitive="button"/);
});

test("Design System and Workbench responsibilities have left legacy huge files", () => {
  const i18nRuntime = readFileSync("apps/workbench/src/i18n.ts", "utf8");
  const renderer = readFileSync("apps/workbench/src/renderer.ts", "utf8");

  assert.ok(i18nRuntime.split(/\r?\n/u).length < 200);
  assert.match(renderer, /from "@molis-ai\/molis-work-design-system"/);
  assert.match(renderer, /renderWorkbenchDocument/);
  assert.doesNotMatch(renderer, /const CLIENT_SCRIPT =/);
  assert.doesNotMatch(renderer, /const VISUAL_FOUNDATION_STYLES =/);
  assert.doesNotMatch(renderer, /SqliteMolisWorkStore|MolisWorkCoordinator/);

  assert.match(THEME_BOOTSTRAP_SCRIPT, /molis-work:theme/);
  assert.match(VISUAL_FOUNDATION_CLIENT_SCRIPT, /data-theme-option/);
  assert.match(VISUAL_FOUNDATION_STYLES, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(VISUAL_FOUNDATION_STYLES, /:focus-visible/);
});
