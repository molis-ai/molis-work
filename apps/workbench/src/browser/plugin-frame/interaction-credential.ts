import {
  INTERACTION_CLAIM_PREFIX,
  INTERACTION_CREDENTIAL_TTL_MS,
  createInteractionCredentialIssuer,
  createInteractionCredentialWallet,
} from "@molis-ai/molis-work-plugin-sdk/browser";
import type { FrameDown, FrameScope, FrameUp } from "./types.js";

/** A press and the click that ends it, or a token minted as focus arrives with the press, are one gesture within this time. */
const SAME_GESTURE_MS = 1_000;

/** `requirePress`: a press or key inside the frame itself; the one that opened or focused the frame does not count (S-voice-input). */
export type FrameGestureCheck = (credential?: unknown, options?: { readonly requireFocus?: boolean; readonly requirePress?: boolean }) => boolean;
export type TakeInteractionCredential = () => string | undefined;

export interface FrameInteractionGate {
  /** Closed-over per-frame bootstrap secret sent to `startChild` before plugin scripts load (never exposed to plugins). */
  readonly claimSecret: string;
  /** Verify and consume a parent-issued single-use credential (never falls back to parent userActivation). */
  consume: FrameGestureCheck;
  /** A press inside the frame that nothing has used yet, however long ago: it allows one question on the shell's own card, never an act. */
  takeUnusedPress(): boolean;
  /** Handle a child's authenticated `interaction-claim` after verifying frame focus and bootstrap secret. */
  onClaim(secret?: unknown, claimId?: unknown): void;
  /** Immediately revoke any outstanding credential for this frame. */
  revoke(): void;
}

function mintClaimSecret(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Lock down a child frame's capability `MessagePort` BEFORE any plugin script loads in `srcdoc`.
 * Defines own non-writable, non-configurable bound methods so untrusted plugin scripts cannot monkey-patch
 * `MessagePort.prototype.postMessage` or `EventTarget.prototype.addEventListener` to hijack the port or sniff credentials.
 */
export function hardenFramePort(port: MessagePort): void {
  for (const method of ["postMessage", "addEventListener", "removeEventListener", "start", "close"] as const) {
    const fn = port[method];
    if (typeof fn !== "function") continue;
    Object.defineProperty(port, method, {
      value: fn.bind(port),
      writable: false,
      configurable: false,
      enumerable: false,
    });
  }
}

/**
 * Parent-side BLIND-22 interaction credential gate for one opaque `srcdoc` plugin frame.
 *
 * Security model (C-05 / C-08):
 * - Only the parent mints credentials; the child can never self-issue.
 * - Credentials are minted only when the frame is live & visible AND either:
 *   1. the parent directly observes a trusted `pointerdown`/`mousedown` on `frame`,
 *   2. focus enters `frame` from the parent (`window.blur` with `document.activeElement === frame` backed by
 *      live `userActivation` or a fresh `pointerenter` transition onto `frame`), or
 *   3. the pre-plugin hardened child wallet sends an authenticated `interaction-claim` carrying the closed-over
 *      per-frame `claimSecret` in response to a native `Event.prototype.isTrusted` `pointerdown`/`keydown` inside
 *      the currently focused `frame` (passive hover never satisfies `onClaim()`).
 * - Focus leaving the frame, frame hiding, or disposal immediately revokes all outstanding credentials.
 * - Every credential is short-lived (5 s) and single-use; an invalid/forged/replayed/expired explicit credential
 *   is ALWAYS refused (never falls back to `navigator.userActivation.isActive`).
 */
export function createFrameInteractionGate(options: {
  readonly frame: HTMLIFrameElement;
  readonly port: MessagePort;
  readonly scope: FrameScope;
  readonly ttlMs?: number;
  readonly now?: () => number;
  readonly targetWindow?: EventTarget;
}): FrameInteractionGate {
  const { frame, port, scope } = options;
  const hostWindow = options.targetWindow ?? window;
  const ttlMs = options.ttlMs ?? INTERACTION_CREDENTIAL_TTL_MS;
  const now = options.now ?? (() => Date.now());
  const issuer = createInteractionCredentialIssuer({ ttlMs, now });
  const claimSecret = mintClaimSecret();
  let lastTrustedPointerEnterAt = 0;
  let lastMintedPointerEnterAt = 0;
  let deferredClaim: { readonly claimId: string; readonly expiresAt: number } | null = null, mintedAt = -Infinity;
  /** The active credential is for a press inside the frame, not for the focus that entered it. */
  let fromPress = false, unusedPress = false;

  const isFrameLive = () => scope.alive && scope.visible && !frame.hidden && frame.isConnected;
  const hasParentActivation = () => Boolean(navigator.userActivation?.isActive);
  const hasFreshPointerEnter = () => lastTrustedPointerEnterAt > lastMintedPointerEnterAt && now() - lastTrustedPointerEnterAt <= ttlMs;
  const takeDeferredClaimId = (): string | undefined => {
    const pending = deferredClaim;
    deferredClaim = null;
    return pending && now() <= pending.expiresAt ? pending.claimId : undefined;
  };

  const mint = (claimId?: string, press = false): void => {
    if (!isFrameLive()) return;
    deferredClaim = null;
    fromPress = press;
    unusedPress ||= press;
    mintedAt = now();
    const issued = issuer.issue(claimId !== undefined ? { claimId } : undefined);
    port.postMessage({
      type: "interaction-credential",
      token: issued.token,
      expiresAt: issued.expiresAt,
      ...(issued.claimId !== undefined ? { claimId: issued.claimId } : {}),
    } satisfies FrameDown);
  };

  const revoke = (): void => {
    deferredClaim = null;
    if (!issuer.hasActive()) return;
    issuer.revokeAll();
    if (scope.alive) port.postMessage({ type: "interaction-credential-clear" } satisfies FrameDown);
  };

  const notePointerEnter = (event: Event): void => {
    if (!event.isTrusted || !isFrameLive()) return;
    lastTrustedPointerEnterAt = now();
  };
  const onFramePress = (event: Event): void => {
    if (!event.isTrusted || !isFrameLive()) return;
    lastTrustedPointerEnterAt = now();
    lastMintedPointerEnterAt = lastTrustedPointerEnterAt;
    mint(undefined, true);
  };
  const onWindowBlur = (): void => {
    if (!isFrameLive() || document.activeElement !== frame) return;
    const freshEnter = hasFreshPointerEnter();
    if (hasParentActivation() || freshEnter) {
      if (freshEnter) lastMintedPointerEnterAt = lastTrustedPointerEnterAt;
      const claimId = takeDeferredClaimId();
      mint(claimId, claimId !== undefined);
    }
  };
  const revokeIfUnfocused = (event?: Event): void => {
    if (event?.target === frame) return;
    if (document.activeElement !== frame) revoke();
  };

  scope.listen(frame, "pointerenter", notePointerEnter);
  scope.listen(frame, "pointerdown", onFramePress);
  scope.listen(frame, "mousedown", onFramePress);
  scope.listen(hostWindow, "blur", onWindowBlur);
  scope.listen(hostWindow, "focus", () => revokeIfUnfocused());
  scope.listen(document, "focusin", revokeIfUnfocused);
  scope.listen(document, "pointerdown", revokeIfUnfocused);
  scope.whenVisible(() => () => revoke());
  scope.own(() => {
    deferredClaim = null;
    issuer.revokeAll();
  });

  return {
    claimSecret,
    consume(credential?: unknown, checkOptions?: Parameters<FrameGestureCheck>[1]): boolean {
      if (!isFrameLive()) return false;
      if (checkOptions?.requireFocus && document.activeElement !== frame) return false;
      if (credential !== undefined) {
        if ((fromPress || !checkOptions?.requirePress) && issuer.consume(credential)) {
          deferredClaim = null; unusedPress = false;
          return true;
        }
        if (document.activeElement === frame && typeof credential === "string"
          && credential.startsWith(INTERACTION_CLAIM_PREFIX)) {
          const claimId = credential.slice(INTERACTION_CLAIM_PREFIX.length);
          if (deferredClaim && now() <= deferredClaim.expiresAt && deferredClaim.claimId === claimId) {
            deferredClaim = null; unusedPress = false;
            issuer.revokeAll();
            return true;
          }
        }
        return false;
      }
      return false;
    },
    takeUnusedPress(): boolean {
      const unused = unusedPress;
      unusedPress = false;
      return unused;
    },
    onClaim(secret?: unknown, claimId?: unknown): void {
      if (!isFrameLive()) return;
      if (typeof secret !== "string" || secret.length === 0 || secret !== claimSecret) return;
      if (claimId !== undefined && (typeof claimId !== "string" || claimId.length === 0 || claimId.length > 128)) return;
      if (document.activeElement !== frame) {
        // On a first click into an unfocused srcdoc iframe, Chrome dispatches the child's trusted
        // pointerdown (and its authenticated interaction-claim) before updating parent activeElement.
        // Hold at most one short-lived claimId without minting or sending a token until focus lands.
        if (claimId !== undefined) deferredClaim = { claimId, expiresAt: now() + ttlMs };
        return;
      }
      deferredClaim = null;
      // The child's secret came with a trusted press or key: whichever credential stands for it now is a press.
      fromPress = unusedPress = true;
      if (issuer.hasActive()) {
        // Parent may have preemptively minted an unbound token on pointerdown/blur before the child's
        // async reply arrived; attach the child's correlated claimId without extending TTL or stockpiling.
        if (claimId !== undefined) {
          // A token minted for the focus some time ago is not this press's: binding it would leave the press only what remains of it.
          const bound = now() - mintedAt < SAME_GESTURE_MS ? issuer.bindClaim(claimId) : null;
          if (bound) {
            port.postMessage({
              type: "interaction-credential",
              token: bound.token,
              expiresAt: bound.expiresAt,
              claimId: bound.claimId,
            } satisfies FrameDown);
          } else {
            // An earlier bound claim was never consumed by a parent gate (e.g. a non-privileged link click,
            // or a `pointerdown` followed by `click` before the async reply arrived): supersede it with this
            // new authenticated claim so only one single-use credential remains active.
            mint(claimId, true);
          }
        }
        return;
      }
      mint(claimId, true);
    },
    revoke,
  };
}

/**
 * Default fallback gesture check for direct unit callers that do not pass a parent gate.
 * Always fails closed without a real parent issuer (C-05 / C-08).
 */
export function fallbackGestureCheck(_credential?: unknown): boolean {
  return false;
}

/**
 * Child-side closed-over interaction wallet (installed BEFORE plugin scripts load in `child.ts`).
 * Captures the browser-native `Event.prototype.isTrusted` and `MessageEvent.prototype.data` getters and bound
 * `port.postMessage` before plugin code can run, and sends an authenticated `interaction-claim` only on genuine
 * trusted `pointerdown`/`keydown` gestures. One gesture claims once; a later one claims again although the last credential is
 * still good, and the parent puts the new one in its place. Without that, a press shortly before the held credential ran out
 * was left with what remained of it, and what it asked for after a short save was dropped without a word.
 */

export function installChildInteractionWallet(
  port: MessagePort,
  scope: FrameScope,
  options?: { readonly now?: () => number; readonly ttlMs?: number; readonly targetWindow?: EventTarget; readonly claimSecret?: string },
): { readonly take: TakeInteractionCredential } {
  const childWindow = options?.targetWindow ?? window;
  const claimSecret = typeof options?.claimSecret === "string" && options.claimSecret.length > 0 ? options.claimSecret : undefined;
  const wallet = createInteractionCredentialWallet({ now: options?.now, ttlMs: options?.ttlMs });
  const NativeEvent = typeof Event !== "undefined" ? Event : undefined;
  const NativeMessageEvent = typeof MessageEvent !== "undefined" ? MessageEvent : undefined;
  const nativeIsTrusted = NativeEvent ? Object.getOwnPropertyDescriptor(NativeEvent.prototype, "isTrusted")?.get : undefined;
  const nativeMessageData = NativeMessageEvent ? Object.getOwnPropertyDescriptor(NativeMessageEvent.prototype, "data")?.get : undefined;
  const nativeRandomUUID = typeof globalThis.crypto?.randomUUID === "function" ? globalThis.crypto.randomUUID.bind(globalThis.crypto) : undefined;
  const nativeGetRandomValues = typeof globalThis.crypto?.getRandomValues === "function" ? globalThis.crypto.getRandomValues.bind(globalThis.crypto) : undefined;
  const postToParent = port.postMessage.bind(port), clock = options?.now ?? Date.now.bind(Date);
  let claimSeq = 0, claimedAt = -Infinity;
  const nextClaimId = (): string => {
    const seq = ++claimSeq;
    if (nativeRandomUUID) return `${seq}:${nativeRandomUUID()}`;
    if (nativeGetRandomValues) {
      const bytes = new Uint8Array(16);
      nativeGetRandomValues(bytes);
      return `${seq}:${Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("")}`;
    }
    return `${seq}:${mintClaimSecret()}`;
  };
  const isTrusted = (event: Event): boolean => {
    if (nativeIsTrusted && NativeEvent && event instanceof NativeEvent) {
      return Boolean(nativeIsTrusted.call(event));
    }
    return event.isTrusted === true;
  };
  const readData = (event: MessageEvent<FrameDown>): FrameDown | undefined => {
    if (nativeMessageData && NativeMessageEvent && event instanceof NativeMessageEvent) {
      return nativeMessageData.call(event) as FrameDown | undefined;
    }
    return event.data;
  };

  const onMessage = (event: MessageEvent<FrameDown>): void => {
    const data = readData(event);
    if (!data || typeof data !== "object") return;
    if (data.type === "interaction-credential") {
      wallet.receive({
        token: data.token,
        expiresAt: data.expiresAt,
        ...(typeof data.claimId === "string" ? { claimId: data.claimId } : {}),
      });
    } else if (data.type === "interaction-credential-clear") {
      wallet.clear();
    }
  };
  port.addEventListener("message", onMessage);

  const onTrustedGesture = (event: Event): void => {
    if (!claimSecret || !scope.alive || !scope.visible || !isTrusted(event)) return;
    if (wallet.hasValid() && clock() - claimedAt < SAME_GESTURE_MS) return;
    claimedAt = clock();
    const claimId = nextClaimId();
    // The parent drops the credential held until now as soon as it hears of this claim, so what is asked in the meantime must name the claim.
    wallet.clear();
    wallet.beginClaim(claimId, options?.ttlMs);
    postToParent({ type: "interaction-claim", secret: claimSecret, claimId } satisfies FrameUp);
  };
  const onBlur = (): void => { wallet.clear(); };
  childWindow.addEventListener("pointerdown", onTrustedGesture, { capture: true, passive: true });
  childWindow.addEventListener("keydown", onTrustedGesture, { capture: true, passive: true });
  childWindow.addEventListener("click", onTrustedGesture, { capture: true, passive: true });
  childWindow.addEventListener("blur", onBlur);

  scope.own(() => {
    port.removeEventListener("message", onMessage);
    childWindow.removeEventListener("pointerdown", onTrustedGesture, { capture: true });
    childWindow.removeEventListener("keydown", onTrustedGesture, { capture: true });
    childWindow.removeEventListener("click", onTrustedGesture, { capture: true });
    childWindow.removeEventListener("blur", onBlur);
    wallet.clear();
  });

  return {
    take: () => {
      const credential = wallet.take();
      // Spent: the next press claims for itself, also within the same second and also when focus brought another credential meanwhile.
      if (credential !== undefined) claimedAt = -Infinity;
      return credential;
    },
  };
}
