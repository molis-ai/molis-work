import {
  INTERACTION_CREDENTIAL_TTL_MS,
  createInteractionCredentialIssuer,
  createInteractionCredentialWallet,
} from "@molis-ai/molis-work-plugin-sdk/browser";
import type { FrameDown, FrameScope, FrameUp } from "./types.js";

export type FrameGestureCheck = (credential?: unknown, options?: { readonly requireFocus?: boolean }) => boolean;
export type TakeInteractionCredential = () => string | undefined;

export interface FrameInteractionGate {
  /** Verify and consume a parent-issued single-use credential (or live parent userActivation when omitted). */
  consume: FrameGestureCheck;
  /** Handle a child's `interaction-claim` after independently verifying parent-side frame focus & trusted activity. */
  onClaim(): void;
  /** Immediately revoke any outstanding credential for this frame. */
  revoke(): void;
}

/**
 * Parent-side BLIND-22 interaction credential gate for one opaque `srcdoc` plugin frame.
 *
 * Security model (C-05 / C-08):
 * - Only the parent mints credentials; the child can never self-issue.
 * - Credentials are minted only when the frame is live & visible AND the parent observes genuine trusted user
 *   interaction targeting this frame (trusted pointer/mouse event on the frame, or window blur into this focused
 *   frame backed by live `userActivation` or a recent trusted pointer over the frame).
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
  let lastTrustedPointerAt = 0;
  let lastMintedPointerAt = 0;

  const isFrameLive = () => scope.alive && scope.visible && !frame.hidden && frame.isConnected;
  const hasParentActivation = () => Boolean(navigator.userActivation?.isActive);
  const hasFreshPointer = () => lastTrustedPointerAt > lastMintedPointerAt && now() - lastTrustedPointerAt <= ttlMs;

  const mint = (): void => {
    if (!isFrameLive()) return;
    const issued = issuer.issue();
    port.postMessage({ type: "interaction-credential", token: issued.token, expiresAt: issued.expiresAt } satisfies FrameDown);
  };

  const revoke = (): void => {
    if (!issuer.hasActive()) return;
    issuer.revokeAll();
    if (scope.alive) port.postMessage({ type: "interaction-credential-clear" } satisfies FrameDown);
  };

  const notePointer = (event: Event): void => {
    if (!event.isTrusted || !isFrameLive()) return;
    lastTrustedPointerAt = now();
  };
  const onFramePress = (event: Event): void => {
    if (!event.isTrusted || !isFrameLive()) return;
    lastTrustedPointerAt = now();
    lastMintedPointerAt = lastTrustedPointerAt;
    mint();
  };
  const onWindowBlur = (): void => {
    if (!isFrameLive() || document.activeElement !== frame) return;
    const freshPointer = hasFreshPointer();
    if (hasParentActivation() || freshPointer) {
      if (freshPointer) lastMintedPointerAt = lastTrustedPointerAt;
      mint();
    }
  };
  const revokeIfUnfocused = (event?: Event): void => {
    if (event?.target === frame) return;
    if (document.activeElement !== frame) revoke();
  };

  scope.listen(frame, "pointerenter", notePointer);
  scope.listen(frame, "pointermove", notePointer);
  scope.listen(frame, "pointerdown", onFramePress);
  scope.listen(frame, "mousedown", onFramePress);
  scope.listen(hostWindow, "blur", onWindowBlur);
  scope.listen(hostWindow, "focus", () => revokeIfUnfocused());
  scope.listen(document, "focusin", revokeIfUnfocused);
  scope.listen(document, "pointerdown", revokeIfUnfocused);
  scope.whenVisible(() => () => revoke());
  scope.own(() => issuer.revokeAll());

  return {
    consume(credential?: unknown, checkOptions?: { readonly requireFocus?: boolean }): boolean {
      if (!isFrameLive()) return false;
      if (checkOptions?.requireFocus && document.activeElement !== frame) return false;
      if (credential !== undefined) return issuer.consume(credential);
      return hasParentActivation();
    },
    onClaim(): void {
      if (!isFrameLive() || document.activeElement !== frame || issuer.hasActive()) return;
      const freshPointer = hasFreshPointer();
      if (!hasParentActivation() && !freshPointer) return;
      if (freshPointer) lastMintedPointerAt = lastTrustedPointerAt;
      mint();
    },
    revoke,
  };
}

/**
 * Default fallback gesture check for direct unit callers that do not pass a parent gate.
 * Explicit non-undefined credentials still fail closed without a real parent issuer.
 */
export function fallbackGestureCheck(credential?: unknown): boolean {
  if (credential !== undefined) return false;
  return Boolean(navigator.userActivation?.isActive);
}

/**
 * Child-side closed-over interaction wallet (installed BEFORE plugin scripts load in `child.ts`).
 * Captures the browser-native `Event.prototype.isTrusted` getter before plugin code can run and
 * requests a parent-issued credential on genuine trusted user gestures when the wallet is empty.
 */
export function installChildInteractionWallet(
  port: MessagePort,
  scope: FrameScope,
  options?: { readonly now?: () => number; readonly targetWindow?: EventTarget },
): { readonly take: TakeInteractionCredential } {
  const childWindow = options?.targetWindow ?? window;
  const wallet = createInteractionCredentialWallet({ now: options?.now });
  const nativeIsTrusted = Object.getOwnPropertyDescriptor(Event.prototype, "isTrusted")?.get;
  const isTrusted = (event: Event): boolean => nativeIsTrusted ? Boolean(nativeIsTrusted.call(event)) : event.isTrusted === true;

  const onMessage = (event: MessageEvent<FrameDown>): void => {
    const data = event.data;
    if (!data || typeof data !== "object") return;
    if (data.type === "interaction-credential") wallet.receive({ token: data.token, expiresAt: data.expiresAt });
    else if (data.type === "interaction-credential-clear") wallet.clear();
  };
  port.addEventListener("message", onMessage);

  const onTrustedGesture = (event: Event): void => {
    if (!scope.alive || !scope.visible || !isTrusted(event) || wallet.hasValid()) return;
    port.postMessage({ type: "interaction-claim" } satisfies FrameUp);
  };
  const onBlur = (): void => { wallet.clear(); };
  childWindow.addEventListener("pointerdown", onTrustedGesture, { capture: true, passive: true });
  childWindow.addEventListener("keydown", onTrustedGesture, { capture: true, passive: true });
  childWindow.addEventListener("blur", onBlur);

  scope.own(() => {
    port.removeEventListener("message", onMessage);
    childWindow.removeEventListener("pointerdown", onTrustedGesture, { capture: true });
    childWindow.removeEventListener("keydown", onTrustedGesture, { capture: true });
    childWindow.removeEventListener("blur", onBlur);
    wallet.clear();
  });

  return { take: () => wallet.take() };
}
