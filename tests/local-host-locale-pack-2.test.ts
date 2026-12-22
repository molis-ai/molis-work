import "./fixtures/host-provisions-source.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { syncNamespace } from "@molis-ai/molis-work-module-sync-replication";
import { acceptanceRequestId } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { sendMethodNotAllowed } from "../apps/local-host/src/web-http.ts";
import { handleActionGatewayHttp } from "../apps/local-host/src/action-gateway-http.ts";
import { handleComposerSourcesHttp, handleComposerDraftsHttp } from "../apps/local-host/src/side-files-http.ts";
import { handleMainlineViewHttp } from "../apps/local-host/src/mainline-http.ts";
import { handleObservationShellHttp } from "../apps/local-host/src/observation-http.ts";
import { handleTeamAiHttp } from "../apps/local-host/src/team-ai.ts";
import { PLATFORM_SYNC_COLLECTIONS } from "../apps/local-host/src/platform-sync-catalog.ts";
import { presentSyncStatus } from "../apps/local-host/src/personal-catalog-sync.ts";
import { detectMaterialSecret } from "../apps/local-host/src/context-onboarding-documents.ts";
import { readContextSource } from "../apps/local-host/src/context-onboarding-sources.ts";
import { createDirectoryPicker } from "../apps/local-host/src/directory-picker.ts";
import { extractMaterialText } from "@molis-ai/molis-work-service-materials/testing";
import { readWorkbenchText, runWithLocale } from "@molis-ai/molis-work-host-base";
import { installHostUiText } from "../apps/local-host/src/ui-text-provider.ts";
import type { WebLocale } from "../apps/local-host/src/web-locale.ts";
import { buildAcceptanceReviewOffer } from "../apps/local-host/src/acceptance-review.ts";
import { homeBackgroundTaskOf } from "../apps/local-host/src/home-overview.ts";
import { PERSONAL_SPACE_PROJECT_ID } from "../apps/local-host/src/personal-space.ts";
import { installedPluginSkillRoots } from "../apps/local-host/src/character-import-discovery.ts";
import { scanRuntime } from "../apps/local-host/src/character-import-discovery.ts";
import { CharacterScan } from "../apps/local-host/src/character-import-discovery.ts";
import { onboardingTextModelMissing } from "../apps/local-host/src/configured-text-port.ts";
import { readFileSync } from "node:fs";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HAS_HAN = /[\u4e00-\u9fff]/u;
const LOCALES: readonly WebLocale[] = ["zh", "en", "ja"];

function loadMessages(locale: WebLocale): Record<string, string> {
  return JSON.parse(readFileSync(`apps/workbench/resources/locales/${locale}.json`, "utf8")).messages;
}

test("PR-21 sendMethodNotAllowed sets Allow header and returns localized common.error.method-not-allowed", async t => {
  let active: WebLocale = "en";
  const server = createServer((req, res) => {
    runWithLocale(active, () => {
      if (req.url === "/helper") {
        sendMethodNotAllowed(res, ["GET", "POST"]);
        return;
      }
      void (async () => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        if (await handleActionGatewayHttp(req, res, url, {} as never)) return;
        if (await handleComposerSourcesHttp(req, res, url, {} as never, async () => null)) return;
        if (await handleComposerDraftsHttp(req, res, url, { projects: () => [], reach: async () => () => undefined })) return;
        if (await handleMainlineViewHttp(req, res, url, {} as never, {} as never)) return;
        if (await handleObservationShellHttp(req, res, url, {} as never)) return;
        if (url.pathname === "/api/team/ai") {
          await handleTeamAiHttp(req, res, {} as never, "", "", new AbortController().signal);
          return;
        }
        res.writeHead(404);
        res.end();
      })();
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); return new Promise<void>(resolve => server.close(() => resolve())); });
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  const routes: Array<[string, string]> = [
    ["/helper", "GET, POST"],
    ["/api/internal/action-service", "POST"],
    ["/api/composer/sources", "POST"],
    ["/api/composer/pick", "POST"],
    ["/api/composer/drafts/sweep", "POST"],
    ["/api/mainline/items/view", "POST"],
    ["/api/observation/ui", "POST"],
    ["/api/team/ai", "POST"],
  ];

  for (const locale of LOCALES) {
    active = locale;
    const expected = loadMessages(locale)["common.error.method-not-allowed"];
    for (const [path, allow] of routes) {
      const response = await fetch(origin + path, { method: "DELETE" });
      assert.equal(response.status, 405, `${locale} ${path}`);
      assert.equal(response.headers.get("allow"), allow, `${locale} ${path} Allow`);
      const body = await response.json() as { error: string };
      assert.deepEqual(body, { error: expected }, `${locale} ${path} body`);
      if (locale === "en") assert.equal(HAS_HAN.test(body.error), false, `en 405 must not leak CJK: ${body.error}`);
    }
  }
});

test("PR-21 platform sync collections localize all 15 titles across zh/en/ja", () => {
  assert.equal(PLATFORM_SYNC_COLLECTIONS.length, 15);
  for (const locale of LOCALES) {
    const messages = loadMessages(locale);
    runWithLocale(locale, () => {
      const presented = presentSyncStatus({
        enabled: true,
        syncing: false,
        last_synced_at: null,
        error: null,
        collections: PLATFORM_SYNC_COLLECTIONS.map(entry => ({
          selection: entry.selection,
          title: entry.title,
          namespace: syncNamespace(entry.selection),
          selected: true,
          pending: 0,
          conflicts: [],
          failures: [],
        })),
      } as never, () => null);
      for (let i = 0; i < PLATFORM_SYNC_COLLECTIONS.length; i++) {
        const entry = PLATFORM_SYNC_COLLECTIONS[i]!;
        const actual = presented.collections[i]!.title;
        assert.equal(actual, messages[entry.title_key], `${locale} ${entry.title_key}`);
        if (locale === "en") assert.equal(HAS_HAN.test(actual), false, `en sync title leaked CJK: ${actual}`);
      }
    });
  }
});

test("PR-21 local-host root-a/b helpers localize user-facing strings without CJK leaks in en", async t => {
  installHostUiText();
  const dir = mkdtempSync(join(tmpdir(), "molis-pr21-"));
  mkdirSync(join(dir, "plugins"), { recursive: true });
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  for (const locale of LOCALES) {
    const expected = loadMessages(locale);
    await runWithLocale(locale, async () => {
      const secretByName = detectMaterialSecret(".env.production", "plain text");
      assert.ok(secretByName);
      if (locale === "en") assert.equal(HAS_HAN.test(secretByName.reason), false, secretByName.reason);

      const secretByContent = detectMaterialSecret("notes.txt", "OPENAI_API_KEY=sk-proj-1234567890abcdef1234567890abcdef");
      assert.ok(secretByContent);
      if (locale === "en") assert.equal(HAS_HAN.test(secretByContent.reason), false, secretByContent.reason);

      const browser = await readContextSource(dir, { kind: "browser", selected: true, text: "hello", url: "https://example.com" } as never);
      assert.equal(browser.name, expected["workbench.context-onboarding.source.browser-name"]);
      assert.equal(browser.files[0]!.path, expected["workbench.context-onboarding.source.browser-file"]);
      const browserBody = browser.files[0]!.bytes!.toString("utf8");
      if (locale === "en") assert.equal(HAS_HAN.test(browserBody), false, browserBody);

      const picker = createDirectoryPicker(async () => ({ stdout: "", stderr: "", code: 1, missing: true }));
      assert.deepEqual(await picker.pick(), { status: "unavailable", message: expected["workbench.directory-picker.open-failed"] });

      const html = extractMaterialText(Buffer.from("<p>hi</p>"), "html", false, { maxBytes: 1000, maxCharacters: 1000, maxTextBytes: 1000, maxPages: 1 });
      assert.ok(html.coverage.issues.includes(expected["workbench.material.issue.html-visible-only"]));

      assert.equal(onboardingTextModelMissing(), expected["workbench.context-onboarding.text-model-missing"]);

      const warnings: string[] = [];
      installedPluginSkillRoots({ runtime: "cursor", root: dir, text: () => null, entries: () => [], warn: m => warnings.push(m) });
      assert.deepEqual(warnings, [expected["workbench.characters.import.plugin.unsupported-index"]]);

      const scan = new CharacterScan("cursor");
      scanRuntime("cursor", scan, { home: dir, root: dir, manualRoot: dir, projectRoot: undefined }, "Cursor", null);
      if (locale === "en") {
        for (const w of scan.warnings) assert.equal(HAS_HAN.test(w), false, `en scan warning leaked CJK: ${w}`);
      }

      const subject = { provider_id: "system.assistant", subject: { kind: "work", id: "w-1" } };
      const offer = buildAcceptanceReviewOffer({
        subject,
        version: "v1",
        round: 1,
        counts: { total: 1, needs_person: 1, accepted: 0, returned: 0 },
        requirements: [{
          id: "r1", version: 1, statement: "Verify output", expected: "ok", part: "Output", requires_person: true,
          stands_on: "v1", carried: false, recheck: "none", verified: true, gap: null, person: "pending",
          decision: null, check: null, hands_on: null,
        }],
      } as never, "p1", { request_id: acceptanceRequestId(subject) }, () => null, "person");
      const label = offer.request.choices[0]!.label;
      assert.deepEqual(label, { key: "workbench.acceptance.review.accept-all" });
      if (locale === "en") assert.equal(HAS_HAN.test(offer.request.summary), false, offer.request.summary);

      const task = homeBackgroundTaskOf({
        install_id: "i1", row_id: "r1", plugin_id: "p1", partition_id: PERSONAL_SPACE_PROJECT_ID,
        fields: { title: "Job", updated_at: "2026-12-19T00:00:00.000Z", state: "running" },
      } as never, { plugin_uuid: "p1", name: "Sample" } as never, { project_id: PERSONAL_SPACE_PROJECT_ID, display_name: "Personal space" }, undefined, Date.parse("2026-12-19T00:01:00.000Z"));
      assert.equal(task?.project_name, expected["workbench.project-arrival-http.personal-space"]);
      assert.equal(readWorkbenchText("workbench.team-ai.initiator-label", locale, [{ name: "actor", kind: "text", text: "Alice" }]),
        expected["workbench.team-ai.initiator-label"].replace("{actor}", "Alice"));
    });
  }
});
