import { installPageClientText, pageTextForPacks, shippedPagePack } from "./page-text-packs.js";
import { FakeDocument, FakeElement } from "./fake-page.js";

export function installDom(locale: "en" | "zh" | "ja" = "en") {
  const doc = new FakeDocument(locale);
  const packs = [shippedPagePack("workbench", locale)];
  installPageClientText(locale, packs);
  const translate = pageTextForPacks(locale, packs);
  const g = globalThis as Record<string, unknown>;
  g.document = doc;
  g.HTMLElement = FakeElement;
  g.CSS = { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, "\\$&") };
  g.innerWidth = 1280;
  g.innerHeight = 800;
  g.addEventListener = () => {};
  g.getComputedStyle = () => ({ overflowY: "visible" });
  g.location = { pathname: "/settings/evaluation", search: "" };
  g.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  g.sessionStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  g.molisWorkSubscribeShellEvents = () => ({ close() {} });
  g.molisAnchoredMenu = false;
  const toast = doc.createElement("div");
  toast.setAttribute("data-settings-toast", "");
  doc.body.append(toast);
  return { doc, translate };
}

export function host(node: unknown) {
  if (!(node instanceof HTMLElement)) throw new Error("Install the evaluation page before mounting a control");
  return node;
}

export function makeRoot(doc: FakeDocument) {
  const root = doc.createElement("section");
  root.setAttribute("data-ev-models", "[]");
  const body = doc.createElement("div");
  body.setAttribute("data-ev-body", "");
  root.append(body);
  doc.body.append(root);
  return { root, body };
}
