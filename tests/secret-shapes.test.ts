import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { redactSecrets, SECRET_TOKEN_PATTERNS } from "@molis-ai/molis-work-plugin-sdk";

const { redactText, SECRET_TOKEN_SHAPES } = await import(createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url)).resolve("@prologue/sdk")) as {
  redactText(text: string): string; SECRET_TOKEN_SHAPES: readonly { label: string }[] };

const chars = "Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z", some = (length: number) => chars.slice(0, length);
/** One key of each kind as its vendor writes it. None of them is a real one. */
const KEYS: Record<string, readonly string[]> = {
  API_TOKEN: ["sk-" + some(40), "sk-proj-" + some(48), "sk-ant-api03-" + some(48), "tvly-" + some(32), "pk-" + some(32), "rk-" + some(32)],
  GITHUB_PAT: ["github_pat_" + some(60)], GITHUB_TOKEN: ["ghp_" + some(36), "gho_" + some(36)], HUGGINGFACE_TOKEN: ["hf_" + some(34)],
  SLACK_TOKEN: ["xoxb-" + "1234567890-" + some(24)], GOOGLE_OAUTH_TOKEN: ["ya29." + some(60)], GOOGLE_API_KEY: ["AIza" + some(35)],
  AWS_ACCESS_KEY_ID: ["AKIA" + "ABCDEFGHIJKLMNOP", "ASIA" + "ABCDEFGHIJKLMNOP"], STRIPE_LIVE_KEY: ["sk_live_" + some(24), "rk_live_" + some(24)],
  NPM_TOKEN: ["npm_" + some(36)], NOTION_SECRET: ["secret_" + some(43)], API_KEY_HEX: ["key-" + "0123456789abcdef".repeat(2)],
};

test("C-02 what is a key to the platform is one to the runtime as well: the same kinds, and each is hidden by both", () => {
  const kinds = (list: readonly { label: string }[]) => list.map(one => one.label).sort();
  assert.deepEqual(kinds(SECRET_TOKEN_PATTERNS), kinds(SECRET_TOKEN_SHAPES));
  assert.deepEqual(Object.keys(KEYS).sort(), kinds(SECRET_TOKEN_SHAPES), "a kind added to the lists has its example here");
  for (const [kind, keys] of Object.entries(KEYS)) for (const key of keys) for (const [who, hide] of [["platform", redactSecrets], ["runtime", redactText]] as const) {
    const shown = hide(`before ${key} after`);
    assert.ok(!shown.includes(key.slice(-12)) && shown.startsWith("before ") && shown.endsWith(" after"), `${kind} is shown by the ${who}: ${shown}`);
  }
  for (const plain of ["a risk-assessment and pk-short stay", "the branch pk-fix-login-redirect-loop, then rk-rename-every-column-heading"]) assert.equal(redactSecrets(plain), plain, "words joined by hyphens are no key");
});
