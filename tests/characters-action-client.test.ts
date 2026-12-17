import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { characterActionClient } from "../apps/workbench/src/browser/characters/action-client.ts";
import { format, installTextForTest, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPack } from "./fixtures/shipped-language-file.js";
import { pageRequest } from "./fixtures/page-request.js";

type ActionHost = Parameters<typeof characterActionClient>[0];

class ElementStub {
  checked = false;
  disabled = false;
  hidden = false;
  children: ElementStub[] = [];
  readonly dataset: Record<string, string> = {};
  #text = "";

  constructor(readonly tag: string) {}

  get textContent(): string { return this.children.length ? this.children.map(child => child.textContent).join("") : this.#text; }
  set textContent(value: string) { this.#text = value; this.children = []; }
  append(...children: Array<ElementStub | string>): void { this.children.push(...children.map(ElementStub.node)); }
  replaceChildren(...children: Array<ElementStub | string>): void { this.#text = ""; this.children = children.map(ElementStub.node); }
  static node(child: ElementStub | string): ElementStub {
    if (typeof child !== "string") return child;
    const text = new ElementStub("#text");
    text.textContent = child;
    return text;
  }
  querySelectorAll(tag: string): ElementStub[] {
    return this.children.flatMap(child => child.tag === tag ? [child] : child.querySelectorAll(tag));
  }
}

function actionParts(missing?: string) {
  const inherit = new ElementStub("input");
  const field = new ElementStub("div");
  const list = new ElementStub("div");
  const status = new ElementStub("p");
  const refresh = new ElementStub("button");
  inherit.checked = true;
  field.hidden = true;
  field.append(list);
  const parts = new Map([
    ["actions-inherit", inherit], ["actions-field", field], ["actions-list", list],
    ["actions-status", status], ["actions-refresh", refresh],
  ]);
  if (missing) parts.delete(missing);
  const q: ActionHost["q"] = <T extends HTMLElement>(name: string): T | null => {
    const part = parts.get(name);
    return part ? part as T & ElementStub : null;
  };
  return { q, inherit, field, list, status, refresh };
}

test("BCRC-01 missing action controls are reported before reading the catalog", () => {
  for (const missing of ["actions-inherit", "actions-list"]) {
    const { q } = actionParts(missing);
    const requests: string[] = [];
    const request: ActionHost["request"] = async (_method, path) => {
      requests.push(path);
      throw new Error("unexpected catalog request");
    };
    assert.throws(() => characterActionClient({ q, request, changed() {} }), {
      message: "Characters page part missing: data-character-" + missing,
    });
    assert.deepEqual(requests, []);
  }
});

test("BCRC-02 current action controls keep the exact draft choice when the catalog changes or fails", async t => {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { createElement: (tag: string) => new ElementStub(tag) },
  });
  t.after(() => {
    if (previousDocument) Object.defineProperty(globalThis, "document", previousDocument);
    else Reflect.deleteProperty(globalThis, "document");
  });
  const file = new URL("../apps/workbench/resources/locales/zh.json", import.meta.url);
  const restore = installTextForTest({ locale: "zh", packs: [shippedPack(file)] });
  // The page's request helper with the shared failure view: a failed read shows in its words, here the read's own `Error`.
  const molisWorkRequest = pageRequest({ fetch: async () => { throw new Error("no network in this test"); }, origin: "http://127.0.0.1:1",
    token: () => "", newKey: () => "key", readText: uiText.text });
  Object.assign(globalThis, { t: uiText, format, molisWorkRequest });
  t.after(() => { restore(); for (const name of ["t", "format", "molisWorkRequest"]) Reflect.deleteProperty(globalThis, name); });

  const { q, inherit, field, list, status, refresh } = actionParts();
  const chosen = { capability_id: "generated.82933d7e.notes.add", provider_id: "plugin:x" };
  const entry = {
    capability_id: chosen.capability_id, 
    action: { title: "添加笔记", description: "在当前项目添加笔记", audiences: ["agent"] },
    provider: { provider_id: "plugin:x", title: "校验笔记插件" },
    availability: { available: true, reason: "" },
  };
  const alternatives = [{ ...entry, capability_id: "generated.82933d7e.notes.other" }, { ...entry, provider: { provider_id: "plugin:y", title: "另一安装" } }];
  let actions = [...alternatives, entry];
  let readError: Error | undefined;
  const requests: string[][] = [];
  const request: ActionHost["request"] = async <T>(method: string, path: string): Promise<T> => {
    requests.push([method, path]);
    if (readError) throw readError;
    return { actions } as T;
  };
  const view = characterActionClient({ q, request, changed() {} });
  view.render(null);
  assert.equal(view.value(), null);
  assert.equal(field.hidden, true);
  assert.equal(view.describe(null), "沿用任务选择");
  view.render([]);
  assert.deepEqual(view.value(), []);
  assert.equal(field.hidden, false);
  assert.equal(view.describe([]), "不使用动作能力");

  view.render([chosen]);
  await view.refresh();
  assert.deepEqual(view.value(), [chosen]);
  assert.deepEqual(list.querySelectorAll("input").map(input => input.checked), [false, false, true]);
  assert.equal(view.describe([chosen]), "添加笔记 · 校验笔记插件");

  actions = alternatives;
  await view.refresh();
  const unavailable = list.querySelectorAll("input").at(-1);
  assert.ok(unavailable);
  assert.equal(unavailable.checked, true);
  assert.equal(unavailable.dataset.available, "false");
  assert.match(list.children.at(-1)?.children[1]?.textContent ?? "", /原能力、版本或授权不可用/);
  assert.equal(view.describe([chosen]), chosen.capability_id + " · plugin:x");

  view.controls(true);
  assert.equal(inherit.disabled, true);
  assert.equal(refresh.disabled, true);
  assert.equal(unavailable.disabled, true);
  view.controls(false);
  assert.equal(unavailable.disabled, false, "the person can remove the withdrawn selection");

  readError = new Error("目录暂时不可用");
  await view.refresh();
  assert.deepEqual(view.value(), [chosen], "a failed directory read keeps the exact saved choice");
  assert.equal(list.querySelectorAll("input").at(-1)?.checked, true);
  assert.deepEqual(status.children.map(child => child.textContent), ["读取动作失败，已有选择保持。", "目录暂时不可用"], "the failure says the choice is kept, then the original reason");
  assert.equal(refresh.disabled, false);
  assert.deepEqual(requests, [["GET", "/actions"], ["GET", "/actions"], ["GET", "/actions"]]);
});

// D-16 (12 assets): stopping a character asks nothing first; a role change offers Undo.
test("D-16 characters: the compiled client has no two-step stop question and offers undo", () => {
  const charsBundle = readFileSync(new URL("../apps/workbench/dist/characters-client.js", import.meta.url), "utf8");
  assert.doesNotMatch(charsBundle, /stop-ask|stopAsk|stopQuestion/);
  assert.match(charsBundle, /rolesUndo/);
});
