import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { TestHome, TestProject } from "./test-home.js";

/**
 * A plugin's own page in this project, as the shell opens it: each call goes in with the page's credential through the one route every
 * page's `invokeAction` uses, and answers its status, its body and the operation id the person sees.
 */
export async function openActionPage(home: TestHome, project: TestProject, plugin_id: string) {
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) => fetch(`${home.origin}/projects/${encodeURIComponent(project.project_id)}/api/host/${path}`, { method: "POST", body: JSON.stringify(body),
    headers: { origin: home.origin, "content-type": "application/json", "x-molis-work-control-token": home.controlToken, "x-molis-work-idempotency-key": randomUUID(), ...headers } });
  const opened = await post("plugin-pages", { plugin_id });
  assert.equal(opened.status, 200, await opened.clone().text());
  const { page_id } = await opened.json() as { page_id: string };
  return async (reference: { readonly capability_id: string }, input: unknown, headers: Record<string, string> = {}) => {
    const response = await post("plugin-page-actions", { reference: { capability_id: reference.capability_id }, input }, { "x-molis-plugin-page": page_id, ...headers });
    return { status: response.status, body: await response.json() as Record<string, unknown>, callId: response.headers.get("x-molis-work-call-id") };
  };
}
