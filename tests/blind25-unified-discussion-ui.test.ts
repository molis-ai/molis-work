import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { installHostUiText, runWithLocale } from "@molis-ai/molis-work-app-local-host";
import { renderAssistantDock } from "../apps/workbench/dist/assistant-dock.js";
import { DISCUSSION_UNIFIED_CLIENT_SCRIPT, DISCUSSION_UNIFIED_STYLES, sortDiscussionTopics } from "../apps/workbench/dist/discussion-unified.js";
import { renderSidePanel } from "../apps/workbench/dist/side-panel.js";
import { workbenchClientSource } from "@molis-ai/molis-work-app-workbench";
import { escapeHtml, icon, t } from "@molis-ai/molis-work-plugin-sdk/ui";

test("BLIND-25: unified bottom conversation, info-rail topic switcher, right-rail View E docking, quiet mist-blue unread, amber primary yield, and zero im-ui imports", () => {
  installHostUiText();
  const primitives = { readText: (k: string) => t.text(k), escapeHtml, icon };

  // 1. Bottom unified conversation & info rail across all 3 locales (no top tab row for discussion).
  for (const locale of ["zh", "en", "ja"] as const) {
    const dock = runWithLocale(locale, () => renderAssistantDock(primitives));
    assert.match(dock, /data-discussion-bottom/, `${locale}: bottom discussion stream mounted`);
    assert.match(dock, /data-discussion-side/, `${locale}: info-rail topic switcher mounted`);
    assert.match(dock, /data-discussion-dock-right/, `${locale}: More menu includes dock-to-right action`);
    assert.match(dock, /data-discussion-jump-source/, `${locale}: jump-to-source action present`);
    assert.match(dock, /data-discussion-invite/, `${locale}: invite action present`);
    assert.match(dock, /data-discussion-search/, `${locale}: discussion search present`);

    // 2. Right-rail docked View E renders native DOM (no legacy /im iframe, no assistant- classes).
    const side = runWithLocale(locale, () => renderSidePanel(primitives, [], { projectTools: true, tasks: true }));
    assert.match(side, /data-side-body="discussion"[\s\S]*data-discussion-dock/, `${locale}: right rail renders native discussion dock`);
    assert.match(side, /data-discussion-return-bottom/, `${locale}: right rail offers return-to-bottom control`);
    assert.match(side, /data-discussion-dock-send/, `${locale}: right rail has compact discussion send button`);
    assert.doesNotMatch(side, /data-side-body="discussion"[^>]*>[\s\S]*?<iframe/, `${locale}: no legacy /im iframe inside side panel`);
    assert.doesNotMatch(side, /assistant-/, `${locale}: side panel stays free of assistant- classes`);
    const searchFailed = runWithLocale(locale, () => t.text("workbench.discussion.object-search-failed"));
    assert.ok(searchFailed && searchFailed !== "workbench.discussion.object-search-failed", `${locale}: object-search-failed localized`);
  }

  assert.match(DISCUSSION_UNIFIED_CLIENT_SCRIPT, /imObjectSearchError/, "non-abort object search failure renders inline error instead of silent catch");
  assert.match(DISCUSSION_UNIFIED_CLIENT_SCRIPT, /imObjectSearchRetry/, "non-abort object search failure renders inline retry control");
  assert.match(DISCUSSION_UNIFIED_CLIENT_SCRIPT, /molis-work:draft-flush/, "discussion drafts participate in molis-work:draft-flush (#102)");
  assert.match(DISCUSSION_UNIFIED_CLIENT_SCRIPT, /pagehide[\s\S]*beforeunload/, "discussion closes SSE EventSource on unload");
  assert.match(DISCUSSION_UNIFIED_CLIENT_SCRIPT, /state\.projectId && state\.projectId !== pid[\s\S]*closeEvents\(\)/, "discussion closes old EventSource on project switch");
  assert.match(DISCUSSION_UNIFIED_CLIENT_SCRIPT, /data-discussion-dock-status/, "discussion surfaces API errors in dock status");
  assert.match(DISCUSSION_UNIFIED_CLIENT_SCRIPT, /data-discussion-status/, "discussion surfaces API errors in bottom stream status");
  assert.match(DISCUSSION_UNIFIED_CLIENT_SCRIPT, /Boolean\(state\.error\)/, "empty state stays hidden while surfacing an API error");

  // 8. settings-authorizations restores previous checked state on save failure instead of inverting/keeping failed state.
  const authClient = readFileSync("apps/workbench/src/settings-authorizations.ts", "utf8");
  assert.match(authClient, /const previousChecked = Boolean\(policy\.project_default_requires_person\)/);
  assert.match(authClient, /if \(body\.kind === "set"\) ruleSwitch\.checked = previousChecked/);

  // 3. Topic sorting: unread-first, then most recent updated_at desc.
  const sorted = sortDiscussionTopics([
    { id: "t-old-read", title: "Old read", updated_at: "2026-12-01T10:00:00Z" },
    { id: "t-new-read", title: "New read", updated_at: "2026-12-06T10:00:00Z" },
    { id: "t-old-unread", title: "Old unread", updated_at: "2026-12-02T10:00:00Z" },
    { id: "t-new-unread", title: "New unread", updated_at: "2026-12-05T10:00:00Z" },
  ], { "t-old-unread": true, "t-new-unread": true });
  assert.deepEqual(sorted.map((item) => item.id), ["t-new-unread", "t-old-unread", "t-new-read", "t-old-read"]);

  // 4. Quiet mist-blue unread styling (var(--accent)), zero amber for discussion unread, zero system notifications.
  assert.match(DISCUSSION_UNIFIED_STYLES, /\.mw-disc-unread-dot\{[^}]*background:var\(--accent\)/);
  assert.doesNotMatch(DISCUSSION_UNIFIED_STYLES, /var\(--amber\)|var\(--warn\)/, "discussion styles never use amber");
  assert.doesNotMatch(DISCUSSION_UNIFIED_CLIENT_SCRIPT, /\bnew Notification\b/, "zero OS notifications for discussion");

  // 5. Amber pending approval card retains sole mw-btn--primary over discussion Send.
  assert.match(DISCUSSION_UNIFIED_CLIENT_SCRIPT, /hasAmberPrimary/);
  assert.match(DISCUSSION_UNIFIED_CLIENT_SCRIPT, /primaryYielded/);

  // 6. Send-to selector integrates Project Discussion group, hides Assistant controls in discussion mode, and keeps per-topic drafts.
  const assistantScript = workbenchClientSource();
  assert.match(assistantScript, /discussionSendToGroup/);
  assert.match(assistantScript, /data-discussion-unread-count|discussionUnreadCount/);
  assert.match(assistantScript, /if \(discussionMode\) return \[\]/, "Assistant-only controls hidden while sending to discussion");
  assert.match(assistantScript, /molis:discussion-return-bottom/);

  // 7. Zero @molis-ai/molis-work-im-ui imports anywhere in apps/workbench/src/.
  const wbFiles = execFileSync("git", ["ls-files", "--", "apps/workbench/src"], { encoding: "utf8" }).trim().split("\n").filter((file) => Boolean(file) && existsSync(file));
  const imUiImports = wbFiles.filter((file) => /@molis-ai\/molis-work-im-ui/.test(readFileSync(file, "utf8")));
  assert.deepEqual(imUiImports, [], "no workbench source file imports @molis-ai/molis-work-im-ui");
});
