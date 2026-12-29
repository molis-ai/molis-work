import type { TestContext } from "node:test";
import { bindActions } from "../../apps/workbench/src/browser/onboarding/actions.js";
import { createFlow } from "../../apps/workbench/src/browser/onboarding/flow.js";
import { createSelection, createSessions } from "../../apps/workbench/src/browser/onboarding/selection.js";
import { Choices, createSaves, journeyRequests, Page, Progress, Selection, type Journey } from "../../apps/workbench/src/browser/onboarding/state.js";
import { createDirectories, createUploadStore, createUploads } from "../../apps/workbench/src/browser/onboarding/uploads.js";
import type { Welcome } from "../../apps/workbench/src/browser/onboarding/welcome.js";
import { installPageClientText, pageTextForPacks, shippedPagePack } from "./page-text-packs.js";

/** The onboarding form, its actual save queue and upload controls. Each test decides when the Host replies. */
export function onboardingPage<Init>(t: TestContext, locale: string, initial: Journey, tidy: boolean,
  request: (path: string, init: Init) => Promise<unknown>, render = () => {}) {
  const packs = [shippedPagePack("workbench", locale)], word = pageTextForPacks(locale, packs);
  t.after(installPageClientText(locale, packs));
  const globals = {
    document: { body: { dataset: { onboardingMode: "new-project" } }, addEventListener() {}, hidden: false },
    window: { addEventListener() {}, setTimeout: () => 1_000_001 },
    location: { search: "?journey=round" + (initial.existing ? "&project=p" : "") + (tidy ? "&tidy" : "") },
    molisWorkRequest: Object.assign(request, { text: (error: Error) => error.message }),
  };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => { if (old) Object.defineProperty(globalThis, key, old); else Reflect.deleteProperty(globalThis, key); });
  }
  const frame = new EventTarget() as HTMLElement, selection = new Selection(), progress = new Progress(), page = new Page();
  selection.journey = structuredClone(initial);
  selection.config.ai_available = true;
  page.tidy = tidy;
  const saves = createSaves(selection), store = createUploadStore(selection, progress);
  const uploads = createUploads(selection, progress, page, render, saves.save, store);
  const base = { page, selection, progress, saves, store, render, firstRun: false, installWords: async () => false,
    requests: journeyRequests(selection), sources: createSelection(selection, false), choices: new Choices(),
    sessions: createSessions(selection), directories: createDirectories(selection, progress, render) };
  const flow = createFlow(base);
  const host = { ...base, ...flow, frame, app: frame, flow, skip: flow.skipAction(), welcome: { endTyping: () => false } as Welcome, uploads };
  bindActions(host);
  const emit = (event: string, target: object) => frame.dispatchEvent(Object.defineProperty(new Event(event), "target", { value: target }));
  const click = (dataset: Record<string, string>) => {
    const button = { dataset, closest: (selector: string): object | null => selector === "button" ? button : null };
    emit("click", button);
  };
  return { host, word, emit, click };
}
