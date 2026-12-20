import assert from "node:assert/strict";
import test from "node:test";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { renderSideViewDocument } from "../apps/workbench/dist/side-view-document.js";

test("PR-35 P1-43 S3-3-P1-06 renderSideEnableDocument carries inert and data-account-registering barrier", () => {
  const baseInput = {
    projectPluginId: "11111111-1111-4111-8111-111111111111",
    viewId: "issues",
    projectId: PERSONAL_SPACE_PROJECT_ID,
    routePrefix: "/projects/personal",
    enabled: [],
    directory: [{
      plugin_id: "11111111-1111-4111-8111-111111111111",
      name: "Issues",
      ui: { views: [{ slot: "side", view_id: "issues", title: "Issues", keys: "Mod+Shift+I" }] },
    }],
    lang: "en",
    headHtml: "",
    themeBootstrapScript: "",
    translate: (key: string) => key,
  } as unknown as Parameters<typeof renderSideViewDocument>[0];

  const guarded = renderSideViewDocument({ ...baseInput, accountRegistration: true });
  assert.ok(guarded, "side-enable document should render for unenabled chord-summoned plugin in personal space");
  const guardedBody = /<body\b[^>]*>/u.exec(guarded!)?.[0] ?? "";
  assert.match(guardedBody, /\bdata-side-enable="11111111-1111-4111-8111-111111111111"/u);
  assert.match(guardedBody, /\binert\b/u, "side-enable document must be inert while account registration is pending");
  assert.match(guardedBody, /\bdata-account-registering\b/u, "side-enable document must mark data-account-registering");

  const unguarded = renderSideViewDocument({ ...baseInput, accountRegistration: false });
  const unguardedBody = /<body\b[^>]*>/u.exec(unguarded!)?.[0] ?? "";
  assert.doesNotMatch(unguardedBody, /\binert\b/u);
  assert.doesNotMatch(unguardedBody, /\bdata-account-registering\b/u);
});
