import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { AssistantSendResult } from "@molis-ai/molis-work-contracts/services/assistant";
import type { RelationsFindResult } from "@molis-ai/molis-work-contracts/services/relations";
import { TODO_PLUGIN_ID } from "@molis-ai/molis-work-plugin-todo";
import { sendBrowser, waitWork } from "./assistant-send-journey.js";
import type { IssueModelBehavior } from "./issue-model.js";
import { foldConversation } from "./workbench-bar.js";

/** The matters page of a project with to-dos, run by the real Host with a scripted model (122-3). */
export const FACE = ".mt-face", NOW = `document.querySelector('${FACE} [data-stop=now] .mt-title')?.textContent`, LINK = `${FACE} .mt-link[data-at=later]`, SCENE = ".mt-scene";
export type MatterThing = { kind: string; id: string };

export async function openedMatters(t: TestContext, extraPlugins: readonly string[] = []) {
  const behavior: IssueModelBehavior = { script: [] }, page = await sendBrowser(t, true, ["todo", ...extraPlugins], behavior);
  if (!page) return null;
  const { evaluate, waitFor, click, navigate, command, sessionId, projectId } = page;
  const post = <T>(path: string, body: object) => evaluate<T>(`fetch("/projects/${projectId}/api/${path}", { method: "POST", headers: molisWorkControlHeaders(), body: ${JSON.stringify(JSON.stringify(body))} }).then(answer => answer.json())`);
  await page.setViewport(1280, 860);
  await navigate(() => command("Page.navigate", { url: page.origin + "/projects/" + projectId + "/" }, sessionId));
  return {
    ...page, post, behavior,
    shot: async (name: string) => {
      if (!process.env.MATTERS_SHOTS) return;
      await mkdir(process.env.MATTERS_SHOTS, { recursive: true });
      await writeFile(join(process.env.MATTERS_SHOTS, name + ".png"), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
    },
    kinds: async () => (await post<RelationsFindResult>("mainline/relations/find", {})).relations.map(({ kind, state }) => `${kind} ${state}`),
    said: (selector: string) => evaluate<string[]>(`[...document.querySelectorAll(${JSON.stringify(selector)})].map(one => one.textContent.trim())`),
    matter: async (name: string) => (await post<{ item: { item_id: string } }>("mainline/items/create", { name })).item.item_id,
    /** A to-do that is no matter of its own. */
    todo: async (name: string): Promise<MatterThing> => {
      const { item } = await post<{ item: { source: MatterThing; item_id: string } }>("mainline/items/create", { create_as: { kind: "todo_item", name }, request_id: name });
      await post("mainline/items/remove", { item_id: item.item_id });
      return item.source;
    },
    /** A conversation of the matter changes a to-do, then asks; with no question it ends there. */
    talk: async (item: string, words: string, thing: MatterThing, notes: string, ask?: string, materials: object[] = []) => {
      behavior.script!.push({ name: "change-capability", input: { capability_id: "todo.items.update", provider_id: TODO_PLUGIN_ID, input: { id: thing.id, notes } } },
        ask === undefined ? { text: "改好了。" } : { name: "ask-user", input: { why: "way", questions: [{ id: "way", type: "text", prompt: ask }] } });
      const sent = await post<AssistantSendResult & { error?: string }>("assistant/send", { text: words, request_id: randomUUID(), scope: projectId, work_item_id: item, ...(materials.length ? { materials } : {}) });
      assert.equal(sent.error, undefined, JSON.stringify(sent));
      const { work_id } = sent.work, { reviews: [review] } = await waitWork(page, work_id, view => view.reviews.length > 0);
      const decided = await post<{ error?: string }>(`assistant/works/${work_id}/reviews/${review!.review_id}`, { decision: "approve", version: review!.version });
      assert.equal(decided.error, undefined, JSON.stringify(decided));
      await waitWork(page, work_id, view => view.work.state === (ask === undefined ? "completed" : "waiting-input"));
      return work_id;
    },
    /** A conversation that had ended goes on, and asks. */
    again: async (work_id: string, words: string, ask: string) => {
      behavior.script!.push({ name: "ask-user", input: { why: "way", questions: [{ id: "way", type: "text", prompt: ask }] } });
      const sent = await post<AssistantSendResult & { error?: string }>("assistant/send", { text: words, request_id: randomUUID(), scope: projectId, work_id });
      assert.equal(sent.error, undefined, JSON.stringify(sent));
      await waitWork(page, work_id, view => view.work.state === "waiting-input");
    },
    /** The two faces. A notice of what waits may lie over the top of the page for a moment. */
    show: (which: "all" | "line") => evaluate(`document.querySelector('[data-mt-face=${which}]').click()`),
    /** Opens the page once that many things that wait have reached the window. */
    open: async (waiting: number) => {
      await waitFor(`molisWorkAttention.read()?.line?.table.tasks.filter(task => task.waiting).length === ${waiting}`);
      await foldConversation(page);
      await click("[data-bar-menu=projects]");
      await click("[data-mainline-all]");
      await waitFor(`!!document.querySelector('${FACE}')`);
    },
  };
}

/** What is at the front: the names from the top with what is said under each, what it is about, what the one looked at says, and what can be done. */
export const FRONT = `(() => { const scene = document.querySelector('.mt-scene'), text = selector => [...scene.querySelectorAll(selector)].map(one => one.textContent.replace(/\\d{2}:\\d{2}/gu, 'HH:MM'));
  return scene.hidden ? null : { names: text('.mt-scene-name'), on: scene.querySelector('.mt-scene-name[aria-pressed=true]').getAttribute('aria-label').split(' · ')[0], about: text('.mt-scene-side>p,.mt-scene-thing'), says: text('.mt-scene-says>[data-on] p'), acts: text('.mt-scene-acts button') }; })()`;
/** Nothing of it leaves the column the matters have, and no row between the two has a thread or the words over what it says. */
export const KEPT_IN = `(() => { const face = document.querySelector('.mt-face'), its = face.getBoundingClientRect(), pad = parseFloat(getComputedStyle(face).paddingRight), left = its.left + pad - 1, right = its.right - pad + 1;
  const parts = [...document.querySelectorAll('.mt-link,.mt-threads path,.mt-scene:not([hidden]) *')].filter(one => one.checkVisibility()).map(one => one.getBoundingClientRect()).filter(one => one.width);
  return parts.length > 2 && parts.every(one => one.left >= left && one.right <= right); })()`;
