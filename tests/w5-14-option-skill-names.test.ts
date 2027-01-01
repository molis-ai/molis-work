import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { EXACT, typeErrors } from "./contract-types.js";
import * as functions from "@molis-ai/molis-work-contracts/modules/functions";
import * as feedPlugin from "@molis-ai/molis-work-plugin-feed";
import * as inboxPlugin from "@molis-ai/molis-work-plugin-inbox";
import * as plugin from "@molis-ai/molis-work-contracts/platform/plugin";
import * as pluginAgent from "@molis-ai/molis-work-contracts/platform/plugin-agent";

// W5-14 R-A5 and the first five of R-A6 (T-111): the contract's last Behavior and Method names become Option and Skill.
// Only identifiers change: the values, the action ids, the Manifest's `methods` key and the stored fields stay.

const REPOSITORY = fileURLToPath(new URL("..", import.meta.url));
const OPTION_IDS = {
  INBOX_DONE_OPTION_ID: "inbox.done", INBOX_DISMISS_OPTION_ID: "inbox.dismiss", INBOX_COMPOSE_OPTION_ID: "inbox.compose",
  INBOX_VERIFY_OPTION_ID: "inbox.verify", INBOX_ADMIT_OPTION_ID: "inbox.admit",
  FEED_REAUTH_OPTION_ID: "feed.reauth", FEED_OPEN_OPTION_ID: "feed.open", FEED_SAVE_OPTION_ID: "feed.save",
  FEED_PROMOTE_OPTION_ID: "feed.promote", FEED_ARCHIVE_OPTION_ID: "feed.archive",
} as const;
const SKILL_TOOLS = ["find-capabilities", "read-capability", "change-capability", "suggest-action", "ask-user",
  "find-tools", "context-remaining", "board-read", "board-open", "board-plan", "board-revise", "board-report", "board-wait"];
const OLD_NAMES = [...Object.keys(OPTION_IDS).map(name => name.replace(/_OPTION_ID$/u, "_BEHAVIOR_ID")), "JudgmentRuleAuthoringBehavior",
  "AgentMethodView", "AgentMethodRegistration", "METHOD_TOOLS", "inspectMethodDeclarations", "method_owner"];

test("RAC-1755: the judgment-rule editor's options are Options: ten *_OPTION_ID constants with the old values, and no *_BEHAVIOR_ID", () => {
  // M9: Feed's and Inbox's options moved to the plugins that declare their scenes; the names and values are the same.
  const exported = { ...feedPlugin, ...inboxPlugin, ...functions } as Record<string, unknown>;
  for (const [name, value] of Object.entries(OPTION_IDS)) assert.equal(exported[name], value, name);
  assert.deepEqual(Object.keys(functions).filter(name => name.endsWith("_BEHAVIOR_ID")), []);
  assert.deepEqual(typeErrors("option-skill-names", `
    import type { JudgmentRuleAuthoringCatalog, JudgmentRuleAuthoringOption } from "@molis-ai/molis-work-contracts/modules/functions";
    ${EXACT}
    export const option: Exact<JudgmentRuleAuthoringCatalog["options"][number], JudgmentRuleAuthoringOption> = true;
  `), []);
  assert.equal(typeErrors("option-skill-names", `import type { JudgmentRuleAuthoringBehavior } from "@molis-ai/molis-work-contracts/modules/functions"; export type T = JudgmentRuleAuthoringBehavior;`).length, 1);
});

test("RAC-1756: what a plugin offers other Agents is a Skill: SKILL_TOOLS keeps its list, the registration and view types are AgentSkill*", () => {
  assert.deepEqual([...pluginAgent.SKILL_TOOLS], SKILL_TOOLS);
  assert.equal(plugin.SKILL_TOOLS, pluginAgent.SKILL_TOOLS);
  assert.equal("METHOD_TOOLS" in pluginAgent, false);
  assert.equal("METHOD_TOOLS" in plugin, false);
  assert.deepEqual(typeErrors("option-skill-names", `
    import type { AgentDefinitionRegistration, AgentSkillRegistration, AgentSkillView } from "@molis-ai/molis-work-contracts/services/agent-definitions";
    ${EXACT}
    export const registration: Exact<NonNullable<AgentDefinitionRegistration["methods"]>[number], AgentSkillRegistration> = true;
    export const view: Exact<keyof AgentSkillView, "install_id" | "key" | "owner_id" | "source" | "skill_id" | "name" | "summary" | "tools"> = true;
  `), []);
  assert.equal(typeErrors("option-skill-names", `import type { AgentMethodRegistration, AgentMethodView } from "@molis-ai/molis-work-contracts/services/agent-definitions"; export type T = [AgentMethodRegistration, AgentMethodView];`).length, 2);
});

test("RAC-1758 BL-900: source files use the new option and skill names", () => {
  const files = execFileSync("git", ["ls-files", "-z", "apps", "packages", "plugins", "horizontal", "modules"], { cwd: REPOSITORY, encoding: "utf8" })
    .split("\0").filter(file => /\.(?:m?ts|mjs)$/u.test(file) && !/(?:^|\/)tests?\/|\.test\./u.test(file));
  assert.ok(files.length > 500, "the scan reads the workspace sources");
  const old = new RegExp(`\\b(?:${OLD_NAMES.join("|")})\\b`, "u");
  const oldCatalog = /\b(?:behaviors|behavior_id|catalogBehaviorIds|filterSuggestedBehaviorIds|defaultInboxNextBehaviorIds|defaultFeedCaptureBehaviorIds)\b|(?<!suggested_)\bbehavior_ids\b/u;
  const naming = files.filter(file => {
    const source = readFileSync(join(REPOSITORY, file), "utf8");
    return old.test(source) || oldCatalog.test(source);
  });
  assert.deepEqual(naming, []);
});

// BL-900: the editor catalog that the Host builds and the rules page reads is not stored, so its fields follow R-A5 too.
// The stored, schema-declared `suggested_behavior_ids` is R-B4 and keeps its name (GLOSSARY R-C).
test("BL-900: the editor catalog names options/option_id/option_ids, and the stored suggested_behavior_ids stays", () => {
  assert.deepEqual(typeErrors("option-skill-names", `
    import type { JudgmentRuleAuthoringCatalog, JudgmentRuleAuthoringDestination, JudgmentRuleAuthoringOption, JudgmentRuleInvokeResult } from "@molis-ai/molis-work-contracts/modules/functions";
    ${EXACT}
    export const catalog: Exact<keyof JudgmentRuleAuthoringCatalog, "subjects" | "destinations" | "options"> = true;
    export const option: Exact<JudgmentRuleAuthoringOption["option_id"], string> = true;
    export const destination: Exact<JudgmentRuleAuthoringDestination["option_ids"], readonly string[]> = true;
    export const stored: Exact<JudgmentRuleInvokeResult["suggested_behavior_ids"], readonly string[] | undefined> = true;
  `), []);
  const exported = { ...feedPlugin, ...inboxPlugin, ...functions } as Record<string, unknown>;
  for (const name of ["filterSuggestedOptionIds", "defaultInboxNextOptionIds", "defaultFeedCaptureOptionIds"]) assert.equal(typeof exported[name], "function", name);
  for (const name of ["filterSuggestedBehaviorIds", "defaultInboxNextBehaviorIds", "defaultFeedCaptureBehaviorIds"]) assert.equal(name in exported, false, name);
});
