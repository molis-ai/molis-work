import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import vm from "node:vm";
import {
  isForbiddenDeclaredEnvKey,
  isStartupCodeVariable,
} from "@molis-ai/molis-work-contracts/platform/local-process";
import {
  sanitizeHtmlFragment,
} from "@molis-ai/molis-work-contracts/platform/html-sanitize";
import type { PluginManifest, PluginRouteBinding, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { FILE_PREVIEW_CLIENT_SCRIPT, renderFilePreviewHtml } from "@molis-ai/molis-work-design-system";
import { promptOverrideActions } from "@molis-ai/molis-work-app-local-host/testing";
import { stdioMcpLaunch } from "@molis-ai/molis-work-service-connectors/testing";
import { pagesActions } from "@molis-ai/molis-work-plugin-pages";
import { issuesActions } from "@molis-ai/molis-work-plugin-issues";
import {
  assertJsonMatches,
  assertJsonSchema,
  bindOwnerPluginAction,
  directoryList,
  dispatchChunkedJsonRoute,
  inspectActionDeclarations,
  nullableSchema,
  parseJsonTupleCursor,
  parsePluginManifest,
  redactSecrets,
  regexPatternSafetyProblem,
  rollbackPreservingError,
  syncFailureCode,
} from "@molis-ai/molis-work-plugin-sdk";
import { CONTENT_TAGS, NON_TEXT_TAGS } from "@molis-ai/molis-work-plugin-sdk/browser";
import { createAgentSubtaskSource } from "@molis-ai/molis-work-plugin-sdk/subtask-conversation";
import {
  directoryPackProblems,
  escapeHtml,
  formatDate,
  icon,
  installTextForTest,
  prefixLocalLinks,
  renderArtifactReference,
  renderChoice,
  renderDirectoryRow,
  renderListColumns,
  renderSlider,
  sanitizeSvgIcon,
  say,
  uiHelpDeclarationProblems,
} from "@molis-ai/molis-work-plugin-sdk/ui";

const UUID = "24fc0552-7ea8-487f-9879-db0ae72059f6";

function baseManifest(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    plugin_uuid: UUID,
    name: "Probe",
    publisher: { publisher_id: "io.example" },
    entrypoints: [{ deployment: "local", entrypoint: "./dist/index.js" }],
    permissions: [],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] },
    ...extra,
  };
}

function mcpService(environment: Record<string, unknown>) {
  return {
    service_id: "probe-svc",
    title: "Probe",
    group_id: "work",
    summary: "Probe service",
    auth_kind: "oauth",
    auth: {
      methods: [{
        kind: "mcp",
        endpoint: "https://mcp.example.test/",
        stdio: { package: "@example/mcp", entry: "index.js", args: [], environment },
      }],
    },
    capabilities: [{ label: "Read", fulfillment: "live" }],
  };
}

test("P1-28: CLI and stdio MCP declarations block C-06 proxy/CA/TLS/Host env overrides and stdioMcpLaunch enforces runtime refusal", () => {
  for (const key of [
    "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "ALL_PROXY", "NO_PROXY",
    "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR", "CORP_CA_BUNDLE",
    "NODE_TLS_REJECT_UNAUTHORIZED", "MOLIS_WORK_HOME", "SHELL",
  ]) {
    assert.equal(isForbiddenDeclaredEnvKey(key), true, `${key} must be forbidden in declarations`);
    assert.throws(
      () => parsePluginManifest(baseManifest({ connection_services: [mcpService({ [key]: "override" })] })),
      { code: "plugin.declaration_invalid" },
      `stdio.environment must reject ${key}`,
    );
  }
  assert.equal(isStartupCodeVariable("NODE_EXTRA_CA_CERTS"), false, "inherited user CA cert stays allowed by startupCodeGroup");
  assert.throws(
    () => parsePluginManifest(baseManifest({
      connection_services: [{
        ...mcpService({}),
        auth: {
          methods: [{
            kind: "cli",
            binary: "probe",
            install: "https://example.test/install",
            login: ["login"],
            identity: ["whoami"],
            version: ["--version"],
            environment: { NODE_TLS_REJECT_UNAUTHORIZED: "0" },
            account: [{ label: ["/name"], stable: [{ from: ["/id"] }] }],
          }],
        },
      }],
    })),
    { code: "plugin.declaration_invalid" },
    "cli.environment must reject NODE_TLS_REJECT_UNAUTHORIZED",
  );
  assert.throws(
    () => stdioMcpLaunch(
      { package: "@larksuiteoapi/lark-mcp", entry: "dist/cli.js", args: [], environment: { HTTPS_PROXY: "http://evil.invalid" } },
      { client_id: "id", client_secret: "secret", origin: "https://example.test" },
    ),
    /Refused forbidden stdio MCP environment variable: HTTPS_PROXY/u,
  );
});

test("P1-29: OAuth pattern guard rejects adjacent overlapping quantifiers and SVG transform scanner stays linear on 16k spaces", () => {
  assert.notEqual(regexPatternSafetyProblem("a+".repeat(18) + "b"), null);
  assert.notEqual(regexPatternSafetyProblem("a+b?a+"), null);
  assert.notEqual(regexPatternSafetyProblem("(?:a)+(?:a)+"), null);
  assert.equal(regexPatternSafetyProblem("[0-9a-f]+-[0-9a-f]+"), null);
  assert.equal(regexPatternSafetyProblem("https://[a-z0-9-]+\\.example\\.com/[A-Za-z0-9_-]+"), null);

  const hostile = `<svg viewBox="0 0 24 24"><path d="M0 0h10" transform="translate(${" ".repeat(16_000)}x)"/></svg>`;
  const start = performance.now();
  const sanitized = sanitizeSvgIcon(hostile);
  assert.ok(performance.now() - start < 50, "16,000-space transform must finish in < 50 ms");
  assert.ok(sanitized === null || !sanitized.includes("transform="), "invalid transform attribute must be dropped");
  assert.match(
    sanitizeSvgIcon('<svg viewBox="0 0 24 24"><path d="M0 0h10" transform="translate(10, 20) scale(2)"/></svg>') ?? "",
    /transform="translate\(10, 20\) scale\(2\)"/u,
  );
});

test("P1-30: UI primitives block javascript:/malformed hrefs and raw attrs, and redactSecrets masks nested credentials, plural secrets, and PGP blocks", () => {
  const badChoiceJs = renderChoice({ label: "Go", href: "javascript:alert(1)" });
  assert.match(badChoiceJs, /^<button /u);
  assert.doesNotMatch(badChoiceJs, /<a\b|javascript:/iu);
  const badChoiceProto = renderChoice({ label: "Go", href: "//evil.example/x" });
  assert.match(badChoiceProto, /^<button /u);
  assert.doesNotMatch(badChoiceProto, /<a\b|evil\.example/iu);
  const badRow = renderDirectoryRow({ title: "Row", href: "javascript:alert(1)", disabled: true });
  assert.match(badRow, /^<button /u);
  assert.doesNotMatch(badRow, /<a\b|javascript:/iu);
  const disabledLinkRow = renderDirectoryRow({ title: "Row", href: "/items/1", disabled: true });
  assert.match(disabledLinkRow, /^<a [^>]*href="\/items\/1"[^>]*aria-disabled="true"/u);
  assert.doesNotMatch(disabledLinkRow, / disabled(?:\s|>)/u);

  const cols = renderListColumns(["A"], { attrs: { "data-test": 'x" onclick="alert(1)' } });
  assert.doesNotMatch(cols, /onclick="alert/u);
  assert.match(cols, /data-test="x&quot; onclick=&quot;alert\(1\)"/u);

  const restoreArtifactText = installTextForTest({
    locale: "en",
    packs: [{ owner: "workbench", locale: "en", format_version: 1, messages: { "common.artifact.copy-reference": "Copy reference" } }],
  });
  try {
    const badRef = renderArtifactReference("http://[bad");
    assert.match(badRef, /^<button /u);
    assert.match(renderArtifactReference("https://example.test/doc"), /rel="noopener noreferrer"/u);
  } finally {
    restoreArtifactText();
  }

  const nested = redactSecrets(JSON.stringify({ credentials: { value: "nested-val-xyz" }, secrets: "plural-secret-xyz" }));
  assert.ok(!nested.includes("nested-val-xyz"), "nested credentials value must be redacted");
  assert.ok(!nested.includes("plural-secret-xyz"), "plural secrets key must be redacted");

  const pgpHeader = `-----BEGIN ${"PGP"} PRIVATE KEY BLOCK-----`;
  const pgpFooter = `-----END ${"PGP"} PRIVATE KEY BLOCK-----`;
  const pgpRedacted = redactSecrets(`${pgpHeader}\nkeybody12345\n${pgpFooter}`);
  assert.equal(pgpRedacted, "[REDACTED PRIVATE KEY]");
});

test("P1-32: renderSlider omits inline oninput handler for plugin sandbox CSP compatibility", () => {
  const slider = renderSlider({ name: "density", value: 28, min: 24, max: 44, label: "Density" });
  assert.match(slider, /data-slot="slider"/u);
  assert.match(slider, /--slider-progress: 20%/u);
  assert.doesNotMatch(slider, /\boninput=/iu);
});

test("P2-26: SDK tolerates evolution fields, validates nullableSchema, clamps directoryList, isolates chunked routes, guards owner availability, and handles cross-realm/edge cases", async () => {
  // Tolerant evolution fields (blueprint requires declares-only manifest with ui.locales)
  const parsedBlueprint = parsePluginManifest(baseManifest({
    entrypoints: [],
    ui: { contributions: [], locales: { default: "zh", available: ["zh"], text_prefix: "probe" } },
    blueprint: { locales: [], future_field: true },
  }));
  assert.equal(parsedBlueprint.plugin_uuid, UUID);
  // SMP-03 / SMP-07 keeps state_machines closed to unknown fields (restored in 33b0aa1eb8).
  assert.throws(() => parsePluginManifest(baseManifest({
    state_machines: [{ machine_id: `${UUID}.flow`, version: 1, states: { idle: "idle" }, initial: "idle", terminal: [], extra: 1 }],
  })), { code: "state_machines.declaration_invalid" });

  // nullableSchema accepted by assertJsonSchema + assertJsonMatches
  const schema = nullableSchema({ type: "string" as const });
  const fail = (_kind: string, reason: string): never => { throw new Error(reason); };
  assert.doesNotThrow(() => assertJsonSchema(schema, fail));
  assert.doesNotThrow(() => assertJsonMatches(schema, "ok", fail));
  assert.doesNotThrow(() => assertJsonMatches(schema, null, fail));
  assert.throws(() => assertJsonMatches(schema, 123, fail), /does not match any allowed schema branch/u);

  // Negative limit in directoryList
  assert.deepEqual(directoryList([{ title: "S", rows: [{ id: "1", title: "One" }, { id: "2", title: "Two" }] }], -1), { sections: [], more: 2 });

  // QEA-34 / L5-16: keep one active chunked upload per actor (restored in 33b0aa1eb8); reject concurrent upload for same actor, allow distinct actor.
  const route: PluginRouteBinding = { route_id: "upload", handle: async req => ({ status: 200, body: req.body }) };
  const idA = randomUUID(), idB = randomUUID();
  const makeReq = (actor_id: string, id: string, text: string, offset: number, final: boolean) => ({
    method: "POST" as const, pathname: "/upload", query: {}, headers: {}, actor_id,
    body: { chunked_json: { id, offset, text, final } },
  });
  assert.equal((await dispatchChunkedJsonRoute(route, makeReq("actor-1", idA, '{"a":', 0, false) as never)).status, 200);
  await assert.rejects(() => dispatchChunkedJsonRoute(route, makeReq("actor-1", idB, '{"b":2}', 0, true) as never), { code: "actions.conflict" });
  assert.deepEqual((await dispatchChunkedJsonRoute(route, makeReq("actor-2", idB, '{"b":2}', 0, true) as never)).body, { b: 2 });
  assert.deepEqual((await dispatchChunkedJsonRoute(route, makeReq("actor-1", idA, "1}", 5, true) as never)).body, { a: 1 });

  // bindOwnerPluginAction exposes availability even with zero dependencies
  const ownerCtx = { actor_id: "owner", provider_id: "p", install_id: "i" } as unknown as PluginStartContext;
  const binding = bindOwnerPluginAction(ownerCtx, {
    capability_id: "p.read", operation: "query",
    action: { title: "Read", description: "Read", kind: "query", effect: "read", scope: "home", audiences: ["user"], permissions: [], subject_kinds: [], input_schema: { type: "object" } },
  }, () => null, []);
  assert.equal(binding.availability?.({ actor_id: "other", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: null, permissions: [] })?.available, false);

  // linkProblems validates URL structure
  assert.throws(
    () => parsePluginManifest(baseManifest({
      connection_services: [{ ...mcpService({}), setup_links: [{ label: "Docs", url: "https://[bad" }] }],
    })),
    { code: "plugin.declaration_invalid" },
  );
  assert.throws(
    () => parsePluginManifest(baseManifest({
      connection_services: [{ ...mcpService({}), setup_links: [{ label: "Docs", url: "https://user:pass@example.test" }] }],
    })),
    { code: "plugin.declaration_invalid" },
  );

  // Cross-realm errors
  const foreignCoded = vm.runInNewContext('Object.assign(new Error("boom"), { code: "plugin.bad", details: { reason: "sync.foreign_reason" } })') as Error;
  assert.throws(() => parseJsonTupleCursor('["x"]', () => { throw foreignCoded; }), { code: "plugin.bad" });
  assert.equal(syncFailureCode(foreignCoded, "sync.fallback"), "sync.foreign_reason");
  const foreignSyntax = vm.runInNewContext('new SyntaxError("bad json")') as Error;
  assert.equal(syncFailureCode(foreignSyntax, "sync.fallback"), "sync.content_format_invalid");
  const foreignOriginal = vm.runInNewContext('new Error("orig")') as Record<string, unknown>;
  rollbackPreservingError(foreignOriginal, () => { throw new Error("rb"); });
  assert.ok(foreignOriginal.rollbackError instanceof Error);

  // icon("toString") does not hit prototype
  assert.match(icon("toString" as never), /<use href="#icon-toString"><\/use>/u);

  // say(ref, { extra }) deduplicates overlapping arg name instead of returning "…"
  const restore = installTextForTest({
    locale: "en",
    packs: [{ owner: "workbench", locale: "en", format_version: 1, messages: { "common.greeting": "Hello {name}" } }],
  });
  try {
    const out = say(
      { owner: "workbench", key: "common.greeting", args: [{ name: "name", kind: "text", text: "Old" }] },
      { extra: [{ name: "name", kind: "text", text: "New" }] },
    );
    assert.equal(out, "Hello New");
  } finally {
    restore();
  }

  // formatDate("relative") honors time_zone across midnight
  const now = Date.parse("2026-12-19T23:30:00Z"); // 2026-12-20 in Asia/Tokyo, 2026-12-19 in America/Los_Angeles
  assert.equal(formatDate("2026-12-20", "relative", "en", { now, time_zone: "Asia/Tokyo" }), "today");
  assert.equal(formatDate("2026-12-20", "relative", "en", { now, time_zone: "America/Los_Angeles" }), "tomorrow");

  // directoryPackProblems enforces default-locale presence for name_text
  const named = parsePluginManifest(baseManifest({
    name_text: { key: "probe.name" },
    ui: { contributions: [], locales: { default: "zh", available: ["zh", "en"], text_prefix: "probe" } },
  }));
  const missingDefault = directoryPackProblems(named, { format_version: 1, owner: UUID, locale: "zh", messages: {} }, "locales/zh.json");
  assert.deepEqual(missingDefault.map(item => item.key), ["probe.name"]);

  // prefixLocalLinks does not double-encode %20
  const prefixed = prefixLocalLinks('<a href="__SYSTEM_CAPABILITIES__">k</a><a href="__SYSTEM_SETTINGS__">s</a>', "/projects/my%20space");
  assert.match(prefixed, /project=my%20space/u);
  assert.doesNotMatch(prefixed, /%2520/u);

  // agent-subtask-source handles "pausing" phase without crashing
  const subtask = createAgentSubtaskSource({
    drafts: { read: async () => null, write: async () => undefined, remove: async () => undefined } as never,
    labels: {} as never,
    text: key => key,
    read: (async () => ({
      parent: { id: "p", title: "Parent" },
      conversation: {
        phase: "pausing" as never,
        messages: [],
        questions: [],
        approvals: [],
        child: { subagent_id: "c", role_id: "r", state: "running", task: "Do work", result: null, workspace_path: "/tmp" },
      },
    })) as never,
    command: (async () => ({ state: "applied" })) as never,
    check: (async () => ({ state: "applied" })) as never,
  });
  const restoreStates = installTextForTest({ locale: "en", packs: [{ owner: "workbench", locale: "en", format_version: 1, messages: { "common.run-state.pausing": "Pausing" } }] });
  try {
    const viewed = await subtask.read("c", new AbortController().signal);
    assert.equal(viewed.state === "available" && viewed.view.status.label, "Pausing");
  } finally {
    restoreStates();
  }
});

test("3C #13: manifest.ui.help ignores unknown extension keys tolerantly", () => {
  const problems = uiHelpDeclarationProblems({
    plugin_uuid: UUID,
    ui: {
      contributions: [],
      help: {
        future_root_flag: true,
        topics: [{
          id: "page",
          future_topic_meta: { version: 2 },
          title: { key: "common.help.title" },
          sections: [{
            id: "what",
            future_section_hint: "ignore-me",
            heading: { key: "common.help.section-what" },
            body: { key: "common.help.load-failed-body" },
          }],
        }],
      } as unknown as PluginManifest["ui"]["help"],
    },
  });
  assert.deepEqual(problems, []);
});

test("3C #26: action declarations refuse contradictory command + read while real read-only actions are queries", () => {
  const baseAction = {
    title: "Check", description: "Check", scope: "project", audiences: ["user"],
    permissions: [], subject_kinds: [], input_schema: { type: "object" },
  };
  for (const kind of ["operation", "judgment"] as const) {
    const problems = inspectActionDeclarations([
      { capability_id: `probe.${kind}`, operation: "command", action: { ...baseAction, kind, effect: "read" } },
    ], []);
    assert.ok(problems.some(problem => problem.includes('effect "read"')), `must reject command/${kind} with effect: "read"`);
  }
  assert.deepEqual([pagesActions.ai.operation, pagesActions.ai.action.kind, pagesActions.ai.action.effect], ["query", "query", "read"]);
  assert.deepEqual([issuesActions.suggestName.operation, issuesActions.suggestName.action.kind, issuesActions.suggestName.action.effect], ["query", "query", "read"]);
  assert.deepEqual([promptOverrideActions.preview.operation, promptOverrideActions.preview.action.kind, promptOverrideActions.preview.action.effect], ["query", "query", "read"]);
});

test("HTML previews keep slashes in ordinary attributes and produce the same link in both renderers", () => {
  const url = "https://example.test/guide/2026";
  // The preview embeds this exact function. Bound the work independently of the test runner.
  const parsed = vm.runInNewContext(`(${sanitizeHtmlFragment.toString()})(markup)`, {
    URL, markup: `<a title=Q4/2026 href="${url}">Notes</a>`,
  }, { timeout: 1000 });
  assert.equal(parsed, sanitizeHtmlFragment(`<a title="Q4/2026" href="${url}">Notes</a>`));
  assert.ok(parsed.includes('title="Q4/2026"'));

  const renderClient = new Function(`${FILE_PREVIEW_CLIENT_SCRIPT}; return renderFilePreview;`)() as typeof renderFilePreviewHtml;
  const primitives = { escape: escapeHtml, text: (key: string) => key };
  const file = { title: "Notes.md", media_type: "text/markdown", encoding: "utf8" as const, data: `[Q4/2026](${url})`, truncated: false };
  const preview = renderFilePreviewHtml(file, primitives);
  assert.equal(renderClient(file, primitives), preview);
  assert.ok(preview.includes(`href="${url}"`));
  assert.ok(preview.includes('rel="noopener noreferrer"'));
});

test("3C #27 (BL-381): shared contracts HTML sanitizer matches SDK tag vocabularies and protects file previews", () => {
  // The sanitizer is serialized into client scripts, so its defaults are written inside it: they stay the shared lists.
  const everyTag = [...CONTENT_TAGS, ...NON_TEXT_TAGS, "section"].map(tag => `<${tag}>${tag}</${tag}>`);
  for (const markup of everyTag) {
    assert.equal(sanitizeHtmlFragment(markup), sanitizeHtmlFragment(markup, { allowedTags: CONTENT_TAGS, nonTextTags: NON_TEXT_TAGS }), markup);
  }

  const dirty = '<p onclick="evil()">hi <script>alert(1)</script><a href="javascript:alert(2)">bad</a> <a href="https://example.test" style="color:red">ok</a></p>';
  const clean = sanitizeHtmlFragment(dirty);
  assert.doesNotMatch(clean, /script|onclick|javascript:|style=/iu);
  assert.match(clean, /<a>bad<\/a>/u);
  assert.match(clean, /<a href="https:\/\/example\.test\/" target="_blank" rel="noopener noreferrer">ok<\/a>/u);

  const renderClient = new Function(`${FILE_PREVIEW_CLIENT_SCRIPT}; return renderFilePreview;`)() as typeof renderFilePreviewHtml;
  const primitives = { escape: (v: string) => v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"), text: (k: string) => k };
  const sample = { title: "x.md", media_type: "text/markdown", encoding: "utf8" as const, data: "[safe](https://example.test) [bad](javascript:alert(1)) <script>x</script>", truncated: false };
  const server = renderFilePreviewHtml(sample, primitives);
  assert.equal(renderClient(sample, primitives), server);
  assert.doesNotMatch(server, /<script|<a[^>]*href="javascript:/iu);
  assert.match(server, /&lt;script&gt;x&lt;\/script&gt;/u);
  assert.match(server, /target="_blank" rel="noopener noreferrer"/u);
});
