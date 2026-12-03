import type { AnnounceOptions } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { readLocaleText } from "../ui-text-safe.js";

/**
 * The page's one announcer: `window.molisAnnounce(text, { urgent })` reads `text` out once. A page keeps two regions for it, one
 * polite and one assertive, made when the page starts and never given another role, so a screen reader hears every change in each.
 * Every page script that has something to say says it here instead of keeping its own hidden region. The regions are found by their
 * attribute, not held in a variable: each page script bundle carries its own copy of this module, and they all share the page's two.
 * Inside a plugin frame the frame's own script replaces `window.molisAnnounce` with a message to the host, so the host page's regions
 * say it and the frame keeps none.
 */
const REGION = "data-mw-announce";
type Kind = "polite" | "assertive";

function region(kind: Kind): HTMLElement {
  const found = document.querySelector<HTMLElement>(`[${REGION}="${kind}"]`);
  if (found) return found;
  const node = document.createElement("div");
  node.setAttribute(REGION, kind);
  node.setAttribute("role", kind === "assertive" ? "alert" : "status");
  node.setAttribute("aria-live", kind);
  node.setAttribute("aria-atomic", "true");
  node.className = "mw-sr-only";
  document.body.append(node);
  return node;
}

const QUEUED = "data-mw-queued";

function speak(text: string, options?: AnnounceOptions): void {
  if (!text) return;
  const kind: Kind = options?.urgent ? "assertive" : "polite";
  const node = region(kind);
  // Lines said within one frame are joined and read together, so a later one does not cut off the one before it.
  const queued = node.getAttribute(QUEUED);
  if (queued !== null) {
    node.setAttribute(QUEUED, `${queued}${readLocaleText("common.punctuation.semicolon", "; ")}${text}`);
    return;
  }
  node.setAttribute(QUEUED, text);
  // Emptied first, so the same words said twice are heard twice.
  node.textContent = "";
  requestAnimationFrame(() => {
    const words = node.getAttribute(QUEUED) ?? text;
    node.removeAttribute(QUEUED);
    // The page may have replaced its body since; the words go to the region it has now.
    (node.isConnected ? node : region(kind)).textContent = words;
  });
}

/** Says `text` through whichever announcer the page has now: the host's regions, or a plugin frame's message to its host. */
export function announce(text: string, options?: AnnounceOptions): void {
  (window.molisAnnounce ?? speak)(text, options);
}

/** Installs the page's announcer and makes its two regions before anything is said, so the first words are heard too. */
export function installAnnouncer(): void {
  window.molisAnnounce ??= speak;
  // A framed page (a plugin frame before its handshake hands the announcer to the host) makes no regions up front; one it ever
  // speaks through itself is made on first use.
  if (window.molisAnnounce !== speak || window.parent !== window) return;
  const make = () => {
    region("polite");
    region("assertive");
  };
  if (document.body) make();
  else document.addEventListener("DOMContentLoaded", make, { once: true });
}
