import type { UiStreamRequestInit } from "@molis-ai/molis-work-contracts/platform/ui";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { format, listArg, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderPluginTrustSettings } from "../../apps/workbench/dist/settings-plugins.js";
import { FakeDocument, type FakeElement } from "./fake-page.js";
import { showFailureWords } from "./page-request.js";
import { browserModule } from "./workbench-browser-module.js";

// A space's plugin settings as they are shipped, in a small page, opened at one plugin. Whoever opens it says what answers its requests: a Host, or the test.

export interface SettingsAnswers {
  answer(path: string, options: UiStreamRequestInit): Promise<unknown>;
  stream?(path: string, options: UiStreamRequestInit): Promise<unknown>;
}

/** The answers of a Host: every request of the page goes to it as the page makes it. */
export const answeredBy = (host: { request(path: string, input: { method: string; body?: unknown }): Promise<Response> }, asked?: (path: string, body: unknown) => void): SettingsAnswers => ({
  async answer(path, { body }) {
    asked?.(path, body);
    const response = await host.request(path, body === undefined ? { method: "GET" } : { method: "POST", body }), answer = await response.json() as { code?: string };
    if (!response.ok) throw Object.assign(new Error(JSON.stringify(answer)), { code: answer.code, status: response.status, body: answer });
    return answer;
  },
});

export async function pluginSettings(project: string, plugin: string, { answer, stream }: SettingsAnswers, locale: "zh" | "en" | "ja" = "en") {
  installHostUiText();
  const doc = new FakeDocument(locale), toasts: string[] = [], inWords = <T>(run: () => T): T => runWithLocale(locale, run);
  inWords(() => { doc.body.innerHTML = renderPluginTrustSettings({ readText: text => text, projectId: project, chevron: "", kinds: {} }); });
  // What is taken out of the page takes the focus with it, as in a browser.
  const document = new Proxy(doc, { get: (target, name) => { const value = Reflect.get(target, name, target) as unknown; return name === "activeElement" ? doc.activeElement?.isConnected ? value : doc.body : typeof value === "function" ? value.bind(target) : value; } });
  // What the page goes on with after a request is no longer in the test's own language: each word is asked for in the page's.
  const t = Object.assign((...args: Parameters<typeof uiText>) => inWords(() => uiText(...args)), { text: (...args: Parameters<typeof uiText.text>) => inWords(() => uiText.text(...args)) });
  // As the Host gets it: what is not sent is not seen.
  const sent = ({ body, ...options }: UiStreamRequestInit): UiStreamRequestInit => body === undefined ? options : { ...options, body: JSON.parse(JSON.stringify(body)) as unknown };
  const realm = {
    document, window: { molisToast: (text: string) => { toasts.push(text); } }, location: { search: `?plugin=${plugin}`, origin: "http://127.0.0.1" }, sessionStorage: { getItem: () => null, removeItem() {}, setItem() {} },
    molisWorkRequest: Object.assign((path: string, options: UiStreamRequestInit = {}) => answer(path, sent(options)), { stream: (path: string, options: UiStreamRequestInit) => stream!(path, sent(options)), show: showFailureWords, text: String, toast() {} }),
    requestAnimationFrame: (run: () => void) => setImmediate(run), t, format, listArg, URLSearchParams, URL, AbortController, CustomEvent, setTimeout,
  };
  const root = doc.querySelector("[data-plugin-trust-settings]")!;
  inWords(() => { browserModule("settings/plugins/entry", realm).mount(root); });
  const row = () => root.querySelector("[data-plugin-trust-list]")!.querySelector(`[data-project-plugin="${plugin}"]`)?.closest("details") ?? null;
  return {
    root, toasts, row, document,
    word: t.text,
    /** As long as it takes the page to come to it. */
    async until<T>(what: string, look: () => T | null | undefined | false): Promise<T> {
      for (let turn = 0; turn < 600; turn += 1) { const found = look(); if (found) return found; await new Promise(done => setTimeout(done, 20)); }
      throw new Error(`The page never came to it: ${what}\n${root.textContent}`);
    },
    button: (text: string): FakeElement | undefined => row()?.querySelectorAll("button").find(one => one.textContent === text),
    press: (button: FakeElement) => { inWords(() => { button.focus(); button.click(); }); },
  };
}
