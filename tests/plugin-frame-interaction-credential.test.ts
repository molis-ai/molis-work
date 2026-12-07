import assert from "node:assert/strict";
import test from "node:test";
import {
  INTERACTION_CREDENTIAL_TTL_MS,
  createInteractionCredentialIssuer,
  createInteractionCredentialWallet,
} from "@molis-ai/molis-work-plugin-sdk/browser";
import {
  createFrameInteractionGate,
  fallbackGestureCheck,
  installChildInteractionWallet,
} from "../apps/workbench/src/browser/plugin-frame/interaction-credential.js";
import { childOpenRecords, pageOpenRecords } from "../apps/workbench/src/browser/plugin-frame/open-record.js";
import type { FrameDown, FramePack, FrameScope, FrameUp } from "../apps/workbench/src/browser/plugin-frame/types.js";

class FakeEventTarget {
  private readonly listeners = new Map<string, Set<EventListener>>();

  addEventListener(name: string, listener: EventListener): void {
    let bucket = this.listeners.get(name);
    if (!bucket) {
      bucket = new Set();
      this.listeners.set(name, bucket);
    }
    bucket.add(listener);
  }

  removeEventListener(name: string, listener: EventListener): void {
    this.listeners.get(name)?.delete(listener);
  }

  dispatchEvent(event: Event): boolean {
    for (const listener of [...(this.listeners.get(event.type) ?? [])]) {
      listener(event);
    }
    return !event.defaultPrevented;
  }
}

class FakePort extends FakeEventTarget {
  peer!: FakePort;
  readonly sent: unknown[] = [];

  postMessage(message: unknown): void {
    this.sent.push(message);
    this.peer.dispatchEvent(new MessageEvent("message", { data: message }));
  }

  close(): void {}
}

function makePortPair(): [MessagePort & FakePort, MessagePort & FakePort] {
  const a = new FakePort();
  const b = new FakePort();
  a.peer = b;
  b.peer = a;
  return [a as unknown as MessagePort & FakePort, b as unknown as MessagePort & FakePort];
}

function makeScope(visibleInitial = true) {
  const controller = new AbortController();
  const cleanups: Array<() => void> = [];
  const visibleHooks: Array<() => (() => void) | void> = [];
  const leaveHooks: Array<() => void> = [];
  let visible = visibleInitial;

  const scope: FrameScope & { setVisible(next: boolean): void } = {
    get alive() { return !controller.signal.aborted; },
    get visible() { return visible; },
    signal: controller.signal,
    assertCurrent() {
      if (controller.signal.aborted) throw new Error("aborted");
    },
    own(cleanup) {
      cleanups.push(cleanup);
    },
    listen(target, name, callback) {
      target.addEventListener(name, callback);
      const off = () => target.removeEventListener(name, callback);
      cleanups.push(off);
      return off;
    },
    observe(observer) {
      cleanups.push(() => observer.disconnect());
      return observer;
    },
    whenVisible(callback) {
      visibleHooks.push(callback);
      if (visible) {
        const leave = callback();
        if (leave) leaveHooks.push(leave);
      }
      return () => {};
    },
    frame(callback) {
      callback();
      return () => {};
    },
    timeout(callback, ms) {
      const id = setTimeout(callback, ms);
      return () => clearTimeout(id);
    },
    interval(callback, ms) {
      const id = setInterval(callback, ms);
      return () => clearInterval(id);
    },
    dispose() {
      if (controller.signal.aborted) return;
      controller.abort();
      for (const fn of cleanups.splice(0)) fn();
    },
    setVisible(next: boolean) {
      if (visible === next) return;
      visible = next;
      if (!next) {
        for (const leave of leaveHooks.splice(0)) leave();
      } else {
        for (const hook of visibleHooks) {
          const leave = hook();
          if (leave) leaveHooks.push(leave);
        }
      }
    },
  };
  return scope;
}

function trustedEvent(type: string, target?: unknown): Event {
  return {
    type,
    isTrusted: true,
    target,
    defaultPrevented: false,
    preventDefault() { (this as { defaultPrevented: boolean }).defaultPrevented = true; },
  } as unknown as Event;
}

function untrustedEvent(type: string, target?: unknown): Event {
  return {
    type,
    isTrusted: false,
    target,
    defaultPrevented: false,
    preventDefault() { (this as { defaultPrevented: boolean }).defaultPrevented = true; },
  } as unknown as Event;
}

test("BLIND-22 SDK credential issuer enforces single-use, 5s TTL, anti-stockpiling, and forgery refusal", () => {
  let clock = 10_000;
  const issuer = createInteractionCredentialIssuer({ now: () => clock });
  assert.equal(INTERACTION_CREDENTIAL_TTL_MS, 5_000);

  const first = issuer.issue();
  assert.equal(first.expiresAt, 15_000);
  assert.equal(issuer.hasActive(), true);

  // Issuing again replaces the prior unconsumed token so one gesture cannot stockpile actions.
  const second = issuer.issue();
  assert.notEqual(second.token, first.token);
  assert.equal(issuer.consume(first.token), false, "superseded token must be refused");

  // Forged and malformed tokens are refused and do not disturb the valid token.
  assert.equal(issuer.consume("forged-token"), false);
  assert.equal(issuer.consume(""), false);
  assert.equal(issuer.consume(null), false);
  assert.equal(issuer.consume(123), false);

  // Valid token succeeds exactly once; replay is refused.
  assert.equal(issuer.consume(second.token), true);
  assert.equal(issuer.consume(second.token), false, "replayed token must be refused");
  assert.equal(issuer.hasActive(), false);

  // Expiry refusal after 5s TTL.
  const expiring = issuer.issue();
  clock += INTERACTION_CREDENTIAL_TTL_MS + 1;
  assert.equal(issuer.hasActive(), false);
  assert.equal(issuer.consume(expiring.token), false, "expired token must be refused");
});

test("BLIND-22 SDK wallet holds a single valid token and never exposes expired or reused tokens", () => {
  let clock = 5_000;
  const wallet = createInteractionCredentialWallet({ now: () => clock });
  assert.equal(wallet.take(), undefined);

  wallet.receive({ token: "tok-1", expiresAt: 10_000 });
  assert.equal(wallet.hasValid(), true);
  assert.equal(wallet.take(), "tok-1");
  assert.equal(wallet.take(), undefined, "wallet take must be single-use");

  wallet.receive({ token: "tok-2", expiresAt: 10_000 });
  clock = 10_001;
  assert.equal(wallet.hasValid(), false);
  assert.equal(wallet.take(), undefined, "expired credential must not be handed out");
});

test("BLIND-22 C-05/C-08 parent gate mints only on genuine parent-observed interaction, works when userActivation is false, and refuses forgery/unfocused claims", () => {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNavigator = globalThis.navigator;

  const parentWindow = new FakeEventTarget();
  const childWindow = new FakeEventTarget();
  const fakeDocument = new FakeEventTarget() as FakeEventTarget & { activeElement: unknown };
  fakeDocument.activeElement = null;
  let userActivationActive = false;

  Object.defineProperty(globalThis, "window", { value: parentWindow, configurable: true });
  Object.defineProperty(globalThis, "document", { value: fakeDocument, configurable: true });
  Object.defineProperty(globalThis, "navigator", {
    value: { get userActivation() { return { isActive: userActivationActive }; } },
    configurable: true,
  });

  try {
    let clock = 1_000;
    const frame = Object.assign(new FakeEventTarget(), { hidden: false, isConnected: true }) as unknown as HTMLIFrameElement & FakeEventTarget & { hidden: boolean; isConnected: boolean };
    const [parentPort, childPort] = makePortPair();
    const parentScope = makeScope(true);
    const childScope = makeScope(true);

    const gate = createFrameInteractionGate({
      frame,
      port: parentPort,
      scope: parentScope,
      now: () => clock,
      targetWindow: parentWindow as unknown as EventTarget,
    });
    const childWallet = installChildInteractionWallet(childPort, childScope, {
      now: () => clock,
      targetWindow: childWindow as unknown as EventTarget,
    });

    // 1. Untrusted event on frame and unfocused claim must NOT mint any credential.
    frame.dispatchEvent(untrustedEvent("pointerdown", frame));
    assert.equal(childWallet.take(), undefined, "untrusted pointerdown must not mint");

    gate.onClaim();
    assert.equal(childWallet.take(), undefined, "unfocused claim without interaction must not mint");

    // 2. Focus alone (programmatic focus without trusted pointer or parent activation) must NOT mint.
    fakeDocument.activeElement = frame;
    parentWindow.dispatchEvent(trustedEvent("blur"));
    gate.onClaim();
    assert.equal(childWallet.take(), undefined, "focus without trusted pointer or activation must not mint");

    // 3. WKWebView scenario: userActivation.isActive is FALSE on parent, but parent observes trusted
    //    pointer entering frame + window blur into focused frame -> parent mints valid single-use credential.
    userActivationActive = false;
    frame.dispatchEvent(trustedEvent("pointerenter", frame));
    parentWindow.dispatchEvent(trustedEvent("blur"));

    const cred1 = childWallet.take();
    assert.equal(typeof cred1, "string", "parent should mint credential on trusted pointer + focus into frame");
    assert.equal(gate.consume(cred1), true, "parent-issued credential must succeed even when navigator.userActivation.isActive is false");
    assert.equal(gate.consume(cred1), false, "single-use credential cannot be replayed");

    // 4. Anti-stockpiling / anti-spam: a compromised focused child cannot mint a second token via
    //    `interaction-claim` off the same already-consumed pointer event when userActivation is false.
    gate.onClaim();
    assert.equal(childWallet.take(), undefined, "same pointer timestamp cannot mint a second credential");

    // 5. Forgery refusal (C-05/C-08): an explicit forged credential is ALWAYS refused even when
    //    `navigator.userActivation.isActive === true`!
    userActivationActive = true;
    assert.equal(gate.consume("forged-by-plugin"), false, "explicit forged credential must NEVER fall back to userActivation");
    assert.equal(fallbackGestureCheck("forged-by-plugin"), false, "fallback check must fail closed on explicit credential");

    // 6. Focus leaving frame immediately revokes any unconsumed credential on both parent and child.
    frame.dispatchEvent(trustedEvent("pointerdown", frame));
    const revocable = childWallet.take();
    assert.equal(typeof revocable, "string");
    fakeDocument.activeElement = null;
    fakeDocument.dispatchEvent(trustedEvent("focusin", {}));
    assert.equal(gate.consume(revocable), false, "focus leaving frame must immediately revoke unconsumed credential");

    // 7. Frame hiding revokes unconsumed credential.
    fakeDocument.activeElement = frame;
    frame.dispatchEvent(trustedEvent("pointerdown", frame));
    const hiddenCred = childWallet.take();
    assert.equal(typeof hiddenCred, "string");
    parentScope.setVisible(false);
    parentScope.setVisible(true);
    assert.equal(gate.consume(hiddenCred), false, "hiding frame must immediately revoke unconsumed credential");

    // 8. Expiration refusal after 5s TTL.
    frame.dispatchEvent(trustedEvent("pointerdown", frame));
    const expiredCred = childWallet.take();
    assert.equal(typeof expiredCred, "string");
    clock += INTERACTION_CREDENTIAL_TTL_MS + 10;
    assert.equal(gate.consume(expiredCred), false, "expired credential must be refused");

    parentScope.dispose();
    childScope.dispose();
  } finally {
    Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true });
    Object.defineProperty(globalThis, "document", { value: prevDocument, configurable: true });
    Object.defineProperty(globalThis, "navigator", { value: prevNavigator, configurable: true });
  }
});

test("BLIND-21 locate-text roundtrips over MessagePort and highlights/scrolls matching text inside opaque frame", async () => {
  const prevDocument = globalThis.document;
  const prevNodeFilter = globalThis.NodeFilter;
  const fakeDocument = new FakeEventTarget() as FakeEventTarget & {
    documentElement: { dataset: Record<string, string> };
    body: HTMLElement;
    createTreeWalker(root: unknown): { nextNode(): unknown };
    createRange(): { setStart(): void; setEnd(): void };
    querySelector(): null;
    head: { append(): void };
    defaultView: {
      NodeFilter: { SHOW_TEXT: number };
      getSelection(): { removeAllRanges(): void; addRange(range: unknown): void };
      setTimeout: typeof setTimeout;
    };
  };
  let scrolled = false;
  let selectedRange: unknown = null;
  const fakeTextNode = {
    nodeValue: "Quarterly launch checklist for Molis Work",
    parentElement: {
      getClientRects: () => [{ width: 100, height: 18 }],
      closest: () => null,
      scrollIntoView: () => { scrolled = true; },
    },
  };
  fakeDocument.documentElement = { dataset: {} };
  fakeDocument.body = {} as HTMLElement;
  fakeDocument.defaultView = {
    NodeFilter: { SHOW_TEXT: 4 },
    getSelection: () => ({
      removeAllRanges() { selectedRange = null; },
      addRange(range: unknown) { selectedRange = range; },
    }),
    setTimeout,
  };
  fakeDocument.head = { append() {} };
  fakeDocument.querySelector = () => null;
  fakeDocument.createRange = () => ({ setStart() {}, setEnd() {} });
  fakeDocument.createTreeWalker = () => {
    let index = 0;
    return { nextNode: () => (index++ === 0 ? fakeTextNode : null) };
  };

  Object.defineProperty(globalThis, "document", { value: fakeDocument, configurable: true });
  Object.defineProperty(globalThis, "NodeFilter", { value: { SHOW_TEXT: 4 }, configurable: true });

  try {
    const [parentPort, childPort] = makePortPair();
    const parentScope = makeScope(true);
    const childScope = makeScope(true);
    const root = { isConnected: true, ownerDocument: fakeDocument } as unknown as HTMLElement;
    const pack = { id: "pages", plugin_id: "pages", bundle: "pages", assets: [] } satisfies FramePack;

    const receiveUp = pageOpenRecords(parentPort, parentScope, root, pack, () => true, Promise.resolve());
    const childRecords = childOpenRecords(childPort, childScope, async () => false, root);

    parentPort.addEventListener("message", (event: Event) => {
      const data = (event as MessageEvent<FrameUp>).data;
      if (data.type === "open-record-result" || data.type === "locate-text-result") receiveUp(data);
    });
    childPort.addEventListener("message", (event: Event) => {
      const data = (event as MessageEvent<FrameDown>).data;
      if (data.type === "locate-text") childRecords.locate(data);
    });

    const foundResult = await new Promise<boolean>((resolve) => {
      const askEvent = new CustomEvent("molis-work:locate-text", {
        cancelable: true,
        detail: { surface: "pages", text: "launch checklist", reply: resolve },
      });
      const notClaimed = fakeDocument.dispatchEvent(askEvent);
      assert.equal(notClaimed, false, "visible matching frame must claim molis-work:locate-text");
    });

    assert.equal(foundResult, true);
    assert.equal(scrolled, true, "matched text inside opaque frame must be scrolled into view");
    assert.notEqual(selectedRange, null, "matched range must be highlighted/selected");
    assert.equal(fakeDocument.documentElement.dataset.searchHit, "launch checklist");

    // Non-matching query returns false cleanly.
    const missingResult = await new Promise<boolean>((resolve) => {
      const askEvent = new CustomEvent("molis-work:locate-text", {
        cancelable: true,
        detail: { surface: "pages", text: "nonexistent phrase", reply: resolve },
      });
      fakeDocument.dispatchEvent(askEvent);
    });
    assert.equal(missingResult, false);

    // Different surface is NOT claimed by this frame.
    const wrongSurface = new CustomEvent("molis-work:locate-text", {
      cancelable: true,
      detail: { surface: "todo", text: "launch checklist", reply: () => {} },
    });
    assert.equal(fakeDocument.dispatchEvent(wrongSurface), true, "other surfaces must not be claimed");

    parentScope.dispose();
    childScope.dispose();
  } finally {
    Object.defineProperty(globalThis, "document", { value: prevDocument, configurable: true });
    Object.defineProperty(globalThis, "NodeFilter", { value: prevNodeFilter, configurable: true });
  }
});
