import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { auditLocaleText, auditRepositoryCopy } from "../scripts/audit-ui-copy.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("UI copy audit catches technical jargon leaks in plugin Chinese copy", () => {
  const findings = auditLocaleText({
    file: "plugins/native/risk/locales/zh.json",
    locale: "zh",
    key: "risk.actions.escalate.description",
    text: "关联调用者能读取的内容",
  });
  assert.ok(findings.some(item => item.rule === "zh.beginner-jargon"));
});

test("all shipping plugin locales and UI sources have zero strict UI copy findings", () => {
  const findings = auditRepositoryCopy(REPO_ROOT, { owner: "plugins/" });
  assert.deepEqual(
    findings.map(item => `${item.file} (${item.key}) [${item.rule}]: ${item.text}`),
    [],
  );
});
