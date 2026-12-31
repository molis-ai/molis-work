import { stringItems } from "@molis-ai/molis-work-contracts/platform/json";
import type { AnnounceOptions } from "@molis-ai/molis-work-plugin-sdk/page-globals";

/**
 * The page's one announcer: `window.molisAnnounce(text, { urgent })` reads `text` out once. A page keeps two regions for it, one
 * polite and one assertive, made when the page starts and never given another role, so a screen reader hears every change in each.
 * Every page script that has something to say says it here instead of keeping its own hidden region. Only the feedback script bundles
 * this module; other page scripts call `window.molisAnnounce` when they speak. The regions are found by their attribute, not held in a
 * variable, so a page that replaces its body still finds (or remakes) its two.
 * Inside a plugin frame the frame's own script replaces `window.molisAnnounce` with a message to the host, so the host page's regions
 * say it and the frame keeps none.
 */
const REGION = "data-mw-announce";
type Kind = "polite" | "assertive";
/** The most lines held for one region while the page waits for its next frame (a page in the background has none); past it the
 * oldest go, so a page brought back reads only the latest. */
const QUEUED_LINES = 3;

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
const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta"]);
/** Bounded ceiling so an urgent alert can never permanently mute polite announcements without user input. */
const ALERT_HOLD_MS = 4_000;
let alertHeld = false;
let alertTimer: ReturnType<typeof setTimeout> | undefined;
let releaseWatched = false;

function releaseAlert(): void {
  alertHeld = false;
  if (alertTimer !== undefined) {
    if (typeof clearTimeout === "function") clearTimeout(alertTimer);
    alertTimer = undefined;
  }
}

/** Once an urgent alert has been spoken, polite lines wait briefly until another alert, the person's next pointer/key action (including inside an alert or toast), or the hold timer expires. */
function watchAlertRelease(): void {
  if (releaseWatched || typeof document === "undefined" || typeof document.addEventListener !== "function") return;
  releaseWatched = true;
  document.addEventListener("pointerdown", releaseAlert, true);
  document.addEventListener("keydown", (event) => {
    if (MODIFIER_KEYS.has((event as KeyboardEvent).key)) return;
    releaseAlert();
  }, true);
}

function holdAlert(): void {
  watchAlertRelease();
  alertHeld = true;
  if (alertTimer !== undefined && typeof clearTimeout === "function") clearTimeout(alertTimer);
  alertTimer = typeof setTimeout === "function" ? setTimeout(releaseAlert, ALERT_HOLD_MS) : undefined;
}

/** The lines waiting on a region; anything else written there is no line. */
function queued(node: HTMLElement): string[] | null {
  const held = node.getAttribute(QUEUED);
  if (held === null) return null;
  try {
    const lines: unknown = JSON.parse(held);
    return stringItems(lines);
  } catch {
    return [];
  }
}

type SpeakOptions = AnnounceOptions & { hold?: boolean };

function speak(text: string, options?: SpeakOptions): void {
  if (!text) return;
  const urgent = options?.urgent === true;
  if (!urgent && alertHeld) return;
  if (urgent && options?.hold !== false) holdAlert();
  const kind: Kind = urgent ? "assertive" : "polite";
  const node = region(kind);
  // Lines said before the next frame are held on the region itself and read together, so a later one does not cut off the one
  // before it. A page in the background has no next frame: only the latest few are kept.
  const held = queued(node);
  node.setAttribute(QUEUED, JSON.stringify([...(held ?? []), text].slice(-QUEUED_LINES)));
  if (held !== null) return;
  // Emptied first, so the same words said twice are heard twice.
  node.textContent = "";
  requestAnimationFrame(() => {
    const words = queued(node) ?? [];
    node.removeAttribute(QUEUED);
    if (node.isConnected) {
      node.replaceChildren(...words.map(text => {
        const line = document.createElement("div");
        line.textContent = text;
        return line;
      }));
      return;
    }
    // The page has replaced its body since: the words go ahead of whatever the region it has now is waiting to say.
    const now = region(kind), waiting = queued(now);
    if (waiting === null) for (const word of words) speak(word, options);
    else now.setAttribute(QUEUED, JSON.stringify([...words, ...waiting].slice(-QUEUED_LINES)));
  });
}

/** Says `text` through whichever announcer the page has now: the host's regions, or a plugin frame's message to its host. */
export function announce(text: string, options?: SpeakOptions): void {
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
