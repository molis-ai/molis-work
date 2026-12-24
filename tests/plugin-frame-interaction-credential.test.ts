import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import {
  INTERACTION_CREDENTIAL_TTL_MS,
  createInteractionCredentialIssuer,
  createInteractionCredentialWallet,
} from "@molis-ai/molis-work-plugin-sdk/browser";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPagePack } from "./fixtures/page-text-packs.js";
import {
  createFrameInteractionGate,
  fallbackGestureCheck,
  hardenFramePort,
  installChildInteractionWallet,
} from "../apps/workbench/src/browser/plugin-frame/interaction-credential.js";
import { frameContext, pageCharacterRun, type ContextDown, type ContextUp } from "../apps/workbench/src/browser/plugin-frame/navigation.js";
import { childContext } from "../apps/workbench/src/browser/plugin-frame/navigation.js";
import { childProjectReview, pageProjectReview } from "../apps/workbench/src/browser/plugin-frame/review-permission.js";
import { childOpenRecords, pageOpenRecords } from "../apps/workbench/src/browser/plugin-frame/view.js";
import { navigate } from "../apps/workbench/src/browser/plugin-frame/parent.js";
import { chinesePagePacks } from "./fixtures/page-text-packs.js";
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

/**
 * Until everything posted on this channel so far, and what the parent posted in answer, has been delivered. Ports deliver in order, so a mark sent
 * up and another sent back down pass only behind all of it: what a listener has seen by then is all there is. No time is waited for, since a busy
 * machine may let any timer run out before the first message is delivered.
 */
async function portsSettled(parentPort: MessagePort, childPort: MessagePort): Promise<void> {
  for (const [from, to] of [[childPort, parentPort], [parentPort, childPort]] as const) {
    const type = `settled:${crypto.randomUUID()}`;
    await new Promise<void>(resolve => {
      const onMark = (event: Event): void => {
        if ((event as MessageEvent<{ type: string }>).data.type !== type) return;
        to.removeEventListener("message", onMark);
        resolve();
      };
      to.addEventListener("message", onMark);
      from.postMessage({ type });
    });
  }
}

function makeScope(visibleInitial = true) {
  const controller = new AbortController();
  const cleanups: Array<() => void> = [];
  const visibleHooks: Array<(signal: AbortSignal) => (() => void) | void> = [];
  const leaveHooks: Array<() => void> = [];
  let visible = visibleInitial;

  const scope: FrameScope & {
    setVisible(next: boolean): void;
    timeout(callback: () => void, ms: number): () => void;
    interval(callback: () => void, ms: number): () => void;
  } = {
    get alive() { return !controller.signal.aborted; },
    get visible() { return visible; },
    signal: controller.signal,
    fetch: async () => { throw new Error("unused"); },
    assertCurrent() {
      if (controller.signal.aborted) throw new Error("aborted");
    },
    own(cleanup) {
      cleanups.push(cleanup);
      return () => {
        const idx = cleanups.indexOf(cleanup);
        if (idx >= 0) cleanups.splice(idx, 1);
      };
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
        const leave = callback(controller.signal);
        if (leave) leaveHooks.push(leave);
      }
      return () => {};
    },
    frame(callback) {
      callback();
      return 0;
    },
    timeout(callback: () => void, ms: number) {
      const id = setTimeout(callback, ms);
      return () => clearTimeout(id);
    },
    interval(callback: () => void, ms: number) {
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
          const leave = hook(controller.signal);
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

  wallet.beginClaim("press-2");
  wallet.receive({ token: "focus-token", expiresAt: 10_000 });
  assert.equal(wallet.take(), "focus-token", "a focus credential may arrive before the parent binds the press");
  wallet.receive({ token: "focus-token", expiresAt: 10_000, claimId: "press-2" });
  assert.equal(wallet.take(), undefined, "binding the press later cannot restore its spent token");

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
    hardenFramePort(childPort);
    const childWallet = installChildInteractionWallet(childPort, childScope, {
      now: () => clock,
      targetWindow: childWindow as unknown as EventTarget,
      claimSecret: gate.claimSecret,
    });
    parentPort.addEventListener("message", (event: Event) => {
      const data = (event as MessageEvent<FrameUp>).data;
      if (data.type === "interaction-claim") gate.onClaim(data.secret);
    });

    // 1. Untrusted event on frame and unfocused claim must NOT mint any credential.
    frame.dispatchEvent(untrustedEvent("pointerdown", frame));
    assert.equal(childWallet.take(), undefined, "untrusted pointerdown must not mint");

    gate.onClaim(gate.claimSecret);
    assert.equal(childWallet.take(), undefined, "unfocused claim without interaction must not mint");

    // 2. Focus alone (programmatic focus without trusted pointer or parent activation) must NOT mint.
    fakeDocument.activeElement = frame;
    parentWindow.dispatchEvent(trustedEvent("blur"));
    gate.onClaim();
    gate.onClaim("wrong-secret");
    assert.equal(childWallet.take(), undefined, "focus + unauthenticated/wrong-secret claim must not mint");

    // 3. Passive hover (pointerenter / pointermove) on an already-focused frame NEVER mints a credential,
    //    even if paired with an unauthenticated or forged `onClaim()` (C-05/C-08).
    userActivationActive = false;
    frame.dispatchEvent(trustedEvent("pointerenter", frame));
    frame.dispatchEvent(trustedEvent("pointermove", frame));
    gate.onClaim();
    gate.onClaim("forged-secret");
    assert.equal(childWallet.take(), undefined, "passive hover on already-focused frame must NEVER mint a credential");

    // 4. Genuine focus-entry transition (WKWebView scenario: userActivation.isActive is FALSE on parent,
    //    but parent observes trusted pointerenter + window blur into focused frame) -> parent mints valid single-use credential.
    parentWindow.dispatchEvent(trustedEvent("blur"));

    const cred1 = childWallet.take();
    assert.equal(typeof cred1, "string", "parent should mint credential on trusted pointerenter + focus into frame");
    assert.equal(gate.consume(cred1, { requirePress: true }), false, "entering the frame is not a press inside it: it opens no microphone (S-voice-input)");
    assert.equal(gate.consume(cred1), true, "parent-issued credential must succeed even when navigator.userActivation.isActive is false");
    assert.equal(gate.consume(cred1), false, "single-use credential cannot be replayed");

    // 5. Passive hover after consuming cred1 + unauthenticated claim still cannot mint anything;
    //    synthetic (isTrusted: false) pointerdown/keydown inside the child also cannot trigger interaction-claim.
    frame.dispatchEvent(trustedEvent("pointerenter", frame));
    frame.dispatchEvent(trustedEvent("pointermove", frame));
    gate.onClaim();
    childWindow.dispatchEvent(untrustedEvent("pointerdown"));
    childWindow.dispatchEvent(untrustedEvent("keydown"));
    const forgedRealEvent = new Event("pointerdown");
    Object.defineProperty(forgedRealEvent, "isTrusted", { value: true, configurable: true });
    childWindow.dispatchEvent(forgedRealEvent);
    assert.equal(childWallet.take(), undefined, "hover and synthetic child events must never mint a credential");

    // 6. Genuine trusted pointerdown/keydown inside an already-focused iframe works on WKWebView (userActivation = false)
    //    via the closed-over claimSecret + hardened port.
    childWindow.dispatchEvent(trustedEvent("keydown"));
    const credKey = childWallet.take();
    assert.equal(typeof credKey, "string", "trusted keydown inside focused frame must mint authenticated credential");
    assert.equal(gate.consume(credKey, { requirePress: true }), true, "a key pressed inside the frame is the person's own press there");
    assert.equal(gate.consume(credKey), false, "keyboard credential must also be single-use");

    // 7. Forgery refusal (C-05/C-08): an explicit forged credential is ALWAYS refused even when
    //    `navigator.userActivation.isActive === true`!
    userActivationActive = true;
    assert.equal(gate.consume("forged-by-plugin"), false, "explicit forged credential must NEVER fall back to userActivation");
    assert.equal(fallbackGestureCheck("forged-by-plugin"), false, "fallback check must fail closed on explicit credential");

    // 8. Focus leaving frame immediately revokes any unconsumed credential on both parent and child.
    frame.dispatchEvent(trustedEvent("pointerdown", frame));
    const revocable = childWallet.take();
    assert.equal(typeof revocable, "string");
    fakeDocument.activeElement = null;
    fakeDocument.dispatchEvent(trustedEvent("focusin", {}));
    assert.equal(gate.consume(revocable), false, "focus leaving frame must immediately revoke unconsumed credential");

    // 9. Frame hiding revokes unconsumed credential.
    fakeDocument.activeElement = frame;
    frame.dispatchEvent(trustedEvent("pointerdown", frame));
    const hiddenCred = childWallet.take();
    assert.equal(typeof hiddenCred, "string");
    parentScope.setVisible(false);
    parentScope.setVisible(true);
    assert.equal(gate.consume(hiddenCred), false, "hiding frame must immediately revoke unconsumed credential");

    // 10. Expiration refusal after 5s TTL.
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

test("BLIND-22 C-05/C-08 hardenFramePort blocks MessagePort.prototype monkey-patching and credential theft after setup", () => {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNavigator = globalThis.navigator;

  const parentWindow = new FakeEventTarget();
  const childWindow = new FakeEventTarget();
  const fakeDocument = new FakeEventTarget() as FakeEventTarget & { activeElement: unknown };
  const frame = Object.assign(new FakeEventTarget(), { hidden: false, isConnected: true }) as unknown as HTMLIFrameElement & FakeEventTarget & { hidden: boolean; isConnected: boolean };
  fakeDocument.activeElement = frame;

  Object.defineProperty(globalThis, "window", { value: parentWindow, configurable: true });
  Object.defineProperty(globalThis, "document", { value: fakeDocument, configurable: true });
  Object.defineProperty(globalThis, "navigator", { value: { userActivation: { isActive: false } }, configurable: true });

  const originalProtoPost = FakePort.prototype.postMessage;
  const originalProtoAdd = FakePort.prototype.addEventListener;
  try {
    let clock = 2_000;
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
    hardenFramePort(childPort);
    const childWallet = installChildInteractionWallet(childPort, childScope, {
      now: () => clock,
      targetWindow: childWindow as unknown as EventTarget,
      claimSecret: gate.claimSecret,
    });
    parentPort.addEventListener("message", (event: Event) => {
      const data = (event as MessageEvent<FrameUp>).data;
      if (data.type === "interaction-claim") gate.onClaim(data.secret);
    });

    // Simulate an untrusted plugin script monkey-patching MessagePort.prototype / EventTarget.prototype in the child realm AFTER startChild setup.
    // (In a single-process unit test `parentPort` shares `FakePort.prototype`, so filter to `this === childPort` for the child iframe realm.)
    const interceptedPorts: unknown[] = [];
    const sniffedMessages: unknown[] = [];
    FakePort.prototype.postMessage = function (this: unknown, message: unknown) {
      if (this === childPort) {
        interceptedPorts.push(this);
        sniffedMessages.push(message);
      }
      return originalProtoPost.call(this as FakePort, message);
    };
    FakePort.prototype.addEventListener = function (this: unknown, name: string, listener: EventListener) {
      if (this === childPort) interceptedPorts.push(this);
      return originalProtoAdd.call(this as FakePort, name, listener);
    };

    // Direct overwrite attempts on the hardened port properties must fail (non-writable, non-configurable).
    assert.throws(() => { (childPort as unknown as { postMessage: unknown }).postMessage = () => {}; }, TypeError);
    assert.throws(() => { Object.defineProperty(childPort, "postMessage", { value: () => {} }); }, TypeError);
    assert.throws(() => { Object.defineProperty(childPort, "addEventListener", { value: () => {} }); }, TypeError);

    // Subsequent frame messages and trusted gestures bypass the monkey-patched prototype completely.
    childPort.postMessage({ type: "interaction" } satisfies FrameUp);
    childWindow.dispatchEvent(trustedEvent("pointerdown"));

    assert.deepEqual(interceptedPorts, [], "monkey-patching MessagePort.prototype must never capture the capability port");
    assert.deepEqual(sniffedMessages, [], "monkey-patching MessagePort.prototype must never sniff claim secrets or credentials");

    const cred = childWallet.take();
    assert.equal(typeof cred, "string", "legitimate hardened wallet still receives parent-issued credential");
    assert.equal(gate.consume(cred), true);

    // Also verify hardenFramePort succeeds on a real runtime MessageChannel MessagePort and blocks MessagePort.prototype interception.
    if (typeof MessageChannel === "function" && typeof MessagePort === "function") {
      const realChannel = new MessageChannel();
      const origRealPost = MessagePort.prototype.postMessage;
      let realIntercepted = false;
      try {
        hardenFramePort(realChannel.port2);
        MessagePort.prototype.postMessage = function (this: MessagePort, ...args: unknown[]) {
          realIntercepted = true;
          return (origRealPost as (...a: unknown[]) => void).apply(this, args);
        };
        realChannel.port2.postMessage({ type: "interaction" });
        assert.equal(realIntercepted, false, "real MessagePort.prototype.postMessage monkey-patch must never intercept hardened port");
      } finally {
        MessagePort.prototype.postMessage = origRealPost;
        realChannel.port1.close();
        realChannel.port2.close();
      }
    }

    parentScope.dispose();
    childScope.dispose();
  } finally {
    FakePort.prototype.postMessage = originalProtoPost;
    FakePort.prototype.addEventListener = originalProtoAdd;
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
    const PAGES_PLUGIN_ID = builtinPluginUuid("pages");
    const pack = { id: PAGES_PLUGIN_ID, plugin_id: PAGES_PLUGIN_ID, bundle: PAGES_PLUGIN_ID } satisfies FramePack;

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
        detail: { surface: builtinPluginUuid("pages"), text: "launch checklist", reply: resolve },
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
        detail: { surface: builtinPluginUuid("pages"), text: "nonexistent phrase", reply: resolve },
      });
      fakeDocument.dispatchEvent(askEvent);
    });
    assert.equal(missingResult, false);

    // Different surface is NOT claimed by this frame.
    const wrongSurface = new CustomEvent("molis-work:locate-text", {
      cancelable: true,
      detail: { surface: builtinPluginUuid("todo"), text: "launch checklist", reply: () => {} },
    });
    assert.equal(fakeDocument.dispatchEvent(wrongSurface), true, "other surfaces must not be claimed");

    parentScope.dispose();
    childScope.dispose();
  } finally {
    Object.defineProperty(globalThis, "document", { value: prevDocument, configurable: true });
    Object.defineProperty(globalThis, "NodeFilter", { value: prevNodeFilter, configurable: true });
  }
});

test("BLIND-22 P1-13: async MessagePort keyboard gesture correlates by claimId without FIFO races, blocks forgery, and handles preemptive parent mint", { timeout: 60_000 }, async t => {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNavigator = globalThis.navigator;

  const parentWindow = new FakeEventTarget();
  const childWindow = new FakeEventTarget();
  const fakeDocument = new FakeEventTarget() as FakeEventTarget & { activeElement: unknown };
  let userActivationActive = false;

  Object.defineProperty(globalThis, "window", { value: parentWindow, configurable: true });
  Object.defineProperty(globalThis, "document", { value: fakeDocument, configurable: true });
  Object.defineProperty(globalThis, "navigator", {
    value: { get userActivation() { return { isActive: userActivationActive }; } },
    configurable: true,
  });

  try {
    let clock = 2_000;
    const frame = Object.assign(new FakeEventTarget(), { hidden: false, isConnected: true }) as unknown as HTMLIFrameElement & FakeEventTarget & { hidden: boolean; isConnected: boolean };
    fakeDocument.activeElement = frame;

    // Real async MessageChannel (FIFO asynchronous delivery, just like browser srcdoc iframes).
    const channel = new MessageChannel();
    const parentPort = channel.port1;
    const childPort = channel.port2;
    parentPort.start();
    childPort.start();

    const parentScope = makeScope(true);
    const childScope = makeScope(true);
    t.after(() => { parentScope.dispose(); childScope.dispose(); parentPort.close(); childPort.close(); });
    const gate = createFrameInteractionGate({
      frame,
      port: parentPort,
      scope: parentScope,
      now: () => clock,
      targetWindow: parentWindow as unknown as EventTarget,
    });
    hardenFramePort(childPort);
    const childWallet = installChildInteractionWallet(childPort, childScope, {
      now: () => clock,
      targetWindow: childWindow as unknown as EventTarget,
      claimSecret: gate.claimSecret,
    });

    const consumedResults: Array<{ id: number; ok: boolean }> = [];
    parentPort.addEventListener("message", (event: Event) => {
      const data = (event as MessageEvent<FrameUp>).data;
      if (data.type === "interaction-claim") {
        gate.onClaim(data.secret, data.claimId);
      } else if (data.type === "copy") {
        consumedResults.push({ id: data.id, ok: gate.consume(data.credential) });
      }
    });

    // 1. Keyboard Enter inside focused iframe with empty wallet + userActivation=false:
    //    Plugin calls childWallet.take() SYNCHRONOUSLY in the same event tick before parent replies.
    childWindow.dispatchEvent(trustedEvent("keydown"));
    const firstCred = childWallet.take();
    assert.equal(typeof firstCred, "string", "synchronous take() during keydown must return correlated pending claim token");
    assert.ok(firstCred!.startsWith("claim:"), "pending claim token uses claim correlation prefix");
    assert.equal(childWallet.take(), undefined, "same gesture cannot be taken twice synchronously");

    // Send forged claim BEFORE the real action — must fail without disturbing the real credential.
    childPort.postMessage({ type: "copy", id: 1, text: "forged", credential: "claim:forged-id" } satisfies FrameUp);
    // Send real action using correlated claim token.
    childPort.postMessage({ type: "copy", id: 2, text: "real", credential: firstCred } satisfies FrameUp);
    // Replay same correlated claim token — must fail.
    childPort.postMessage({ type: "copy", id: 3, text: "replay", credential: firstCred } satisfies FrameUp);
    // Uncorrelated action with undefined credential while userActivation=false — must fail (no blind FIFO pop).
    childPort.postMessage({ type: "copy", id: 4, text: "no-cred" } satisfies FrameUp);

    await portsSettled(parentPort, childPort);
    assert.deepEqual(consumedResults, [
      { id: 1, ok: false },
      { id: 2, ok: true },
      { id: 3, ok: false },
      { id: 4, ok: false },
    ]);

    // 2. Late parent reply for the already-consumed claimId must NOT leave a stale token in the child wallet,
    //    so the very next keyboard gesture immediately works!
    consumedResults.length = 0;
    childWindow.dispatchEvent(trustedEvent("keydown"));
    const secondCred = childWallet.take();
    assert.equal(typeof secondCred, "string");
    assert.notEqual(secondCred, firstCred);
    childPort.postMessage({ type: "copy", id: 5, text: "second-keydown", credential: secondCred } satisfies FrameUp);
    await portsSettled(parentPort, childPort);
    assert.deepEqual(consumedResults, [{ id: 5, ok: true }]);

    // 3. Preemptive parent pointerdown + simultaneous child pointerdown before async reply arrives:
    //    bindClaim attaches child's claimId to the single active credential; only ONE action succeeds.
    consumedResults.length = 0;
    frame.dispatchEvent(trustedEvent("pointerdown", frame));
    childWindow.dispatchEvent(trustedEvent("pointerdown"));
    const clickCred = childWallet.take();
    assert.equal(typeof clickCred, "string");
    childPort.postMessage({ type: "copy", id: 6, text: "click-action", credential: clickCred } satisfies FrameUp);
    childPort.postMessage({ type: "copy", id: 7, text: "click-replay", credential: clickCred } satisfies FrameUp);
    await portsSettled(parentPort, childPort);
    assert.deepEqual(consumedResults, [
      { id: 6, ok: true },
      { id: 7, ok: false },
    ]);

    // A preemptive focus token and its later claim binding describe the same press.
    assert.equal(childWallet.take(), undefined, "neither message restores a spent credential");
    childWindow.dispatchEvent(trustedEvent("pointerdown"));
    childPort.postMessage({ type: "copy", id: 8, text: "next-click", credential: childWallet.take() } satisfies FrameUp);
    await portsSettled(parentPort, childPort);
    assert.deepEqual(consumedResults.at(-1), { id: 8, ok: true });
  } finally {
    Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true });
    Object.defineProperty(globalThis, "document", { value: prevDocument, configurable: true });
    Object.defineProperty(globalThis, "navigator", { value: prevNavigator, configurable: true });
  }
});

test("PR-25 / P0-23 & S4-2-P1-02: userActivation alone never satisfies consume(undefined), trusted click mints credential, and project-review chains exactly one decide while focused", async t => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en")] }));
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNavigator = globalThis.navigator;
  const prevRequest = (globalThis as { molisWorkRequest?: unknown }).molisWorkRequest;

  const parentWindow = new FakeEventTarget();
  const childWindow = new FakeEventTarget();
  const fakeDocument = new FakeEventTarget() as FakeEventTarget & { activeElement: unknown };
  const frame = Object.assign(new FakeEventTarget(), { hidden: false, isConnected: true }) as unknown as HTMLIFrameElement & FakeEventTarget & { hidden: boolean; isConnected: boolean };
  const root = { isConnected: true } as unknown as HTMLElement;
  fakeDocument.activeElement = frame;

  Object.defineProperty(globalThis, "window", { value: parentWindow, configurable: true });
  Object.defineProperty(globalThis, "document", { value: fakeDocument, configurable: true });
  Object.defineProperty(globalThis, "navigator", { value: { userActivation: { isActive: true } }, configurable: true });

  const stubRequest = async (url: string, options?: { body?: unknown }) => {
    if (url.endsWith("/api/host/plugin-page-check")) return {};
    if (url.endsWith("/api/project-approvals/request")) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ reference: { approval_id: "apr-1" } }),
      };
    }
    if (url.endsWith("/api/project-approvals/decide")) {
      assert.deepEqual((options?.body as { reference?: unknown }).reference, { approval_id: "apr-1" });
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ decided: true }),
      };
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  Object.defineProperty(globalThis, "molisWorkRequest", { value: stubRequest, configurable: true });

  try {
    let clock = 5_000;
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
    hardenFramePort(childPort);
    const childWallet = installChildInteractionWallet(childPort, childScope, {
      now: () => clock,
      targetWindow: childWindow as unknown as EventTarget,
      claimSecret: gate.claimSecret,
    });
    parentPort.addEventListener("message", (event: Event) => {
      const data = (event as MessageEvent<FrameUp>).data;
      if (data.type === "interaction-claim") gate.onClaim(data.secret, data.claimId);
    });

    // P0-23: userActivation.isActive === true MUST NOT bypass missing credential.
    assert.equal(gate.consume(undefined), false, "missing credential must fail closed even with active userActivation");
    assert.equal(gate.consume(undefined, { requireFocus: true }), false, "missing credential with requireFocus must fail closed");

    // Trusted click inside child mints a real single-use credential.
    childWindow.dispatchEvent(trustedEvent("click"));
    const clickCred = childWallet.take();
    assert.equal(typeof clickCred, "string", "trusted click inside focused child must mint credential");
    assert.equal(gate.consume(clickCred), true);
    assert.equal(gate.consume(clickCred), false);

    // S4-2-P1-02 lockstep flow: single click -> request() -> immediate chained decide() without credential -> replay/blur/forged fail 403 -> fresh click succeeds.
    const replies: Array<Extract<FrameDown, { type: "project-review-result" }>> = [];
    childPort.addEventListener("message", (event: Event) => {
      const data = (event as MessageEvent<FrameDown>).data;
      if (data.type === "project-review-result") replies.push(data);
    });
    const handleReview = pageProjectReview(
      parentPort,
      parentScope,
      root,
      frame,
      "plugin-a",
      "page-1",
      path => path,
      () => true,
      gate.consume,
    );

    const requestReview = async (id: number, credential?: string) => {
      await handleReview({
        type: "project-review-request",
        id,
        action: { provider_id: "plugin-a", capability_id: "plugin-a.write" },
        request_id: `req-${id}`,
        draft: { title: "Change" },
        ...(credential ? { credential } : {}),
      });
      return replies.find(row => row.id === id)!;
    };
    const decideReview = async (id: number, referenceToken: string, credential?: string) => {
      await handleReview({
        type: "project-review-decide",
        id,
        reference_token: referenceToken,
        choice_id: "approve",
        request_key: `dec-${id}`,
        ...(credential ? { credential } : {}),
      });
      return replies.find(row => row.id === id)!;
    };

    // 1. Fresh click -> request() returns reference_token (no raw reference).
    childWindow.dispatchEvent(trustedEvent("click"));
    const req1 = await requestReview(1, childWallet.take());
    assert.equal(req1.result?.ok, true);
    const body1 = req1.result?.body as { reference_token: string; reference?: unknown };
    assert.equal(typeof body1.reference_token, "string");
    assert.equal("reference" in body1, false);

    // 2. Immediate chained decide() with credential: undefined succeeds while focused.
    const dec1 = await decideReview(2, body1.reference_token);
    assert.equal(dec1.result?.ok, true, "chained decide must succeed once while focused");

    // 3. Replaying decide() with credential: undefined fails 403.
    const decReplay = await decideReview(3, body1.reference_token);
    assert.equal(decReplay.status, 403, "second chained decide must fail 403");

    // 4. Blur / focus loss revokes chained decide even before decide() runs.
    childWindow.dispatchEvent(trustedEvent("click"));
    const req2 = await requestReview(4, childWallet.take());
    const token2 = (req2.result?.body as { reference_token: string }).reference_token;
    parentWindow.dispatchEvent(trustedEvent("blur"));
    const decAfterBlur = await decideReview(5, token2);
    assert.equal(decAfterBlur.status, 403, "blur must revoke chained decide");

    // 5. Forged explicit credential fails 403 and clears any remaining chained slot.
    childWindow.dispatchEvent(trustedEvent("click"));
    const req3 = await requestReview(6, childWallet.take());
    const token3 = (req3.result?.body as { reference_token: string }).reference_token;
    const decForged = await decideReview(7, token3, "forged-cred");
    assert.equal(decForged.status, 403, "forged credential must fail 403");
    const decAfterForged = await decideReview(8, token3);
    assert.equal(decAfterForged.status, 403, "failed explicit credential must clear chained slot");

    // 6. Fresh click allows deciding the pending request.
    childWindow.dispatchEvent(trustedEvent("click"));
    const decFresh = await decideReview(9, token3, childWallet.take());
    assert.equal(decFresh.result?.ok, true, "fresh click must allow deciding");

    parentScope.dispose();
    childScope.dispose();
  } finally {
    Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true });
    Object.defineProperty(globalThis, "document", { value: prevDocument, configurable: true });
    Object.defineProperty(globalThis, "navigator", { value: prevNavigator, configurable: true });
    Object.defineProperty(globalThis, "molisWorkRequest", { value: prevRequest, configurable: true });
  }
});

test("PR-25 / P0-24: every onboarding step escapes what others wrote: accounts, file names, the model's questions and proposal, plugin and draft names", async () => {
  const before = { t: globalThis.t, format: globalThis.format, say: globalThis.say, document: globalThis.document };
  const payload = '<img src=x onerror=window.__xss=1>', escaped = "&lt;img src=x onerror=window.__xss=1&gt;";
  const install = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  install("t", { text: (key: string, args?: Record<string, unknown>) => args ? `${key}:${Object.values(args).join("|")}` : key });
  install("say", { text: (ref: { literal?: string; key?: string }) => ref.literal ?? ref.key });
  install("format", { number: String, list: (items: readonly string[]) => items.join(", ") });
  install("document", { body: { dataset: {} } });
  try {
    const page = "../apps/workbench/src/browser/onboarding/";
    const [{ askView }, { materialsView }, { modelView, talkView }, { planView }, { createSelection }, { Choices, Page, Progress, Selection }] = await Promise.all([
      import(page + "ask.js"), import(page + "materials.js"), import(page + "talk.js"), import(page + "plan.js"), import(page + "selection.js"), import(page + "state.js")]);
    const selection = new Selection(), literal = { literal: payload };
    selection.config = { model: payload, ai_available: true, resume: { id: "other", title: payload }, document_takers: [{ plugin_id: "a", name: payload }, { plugin_id: "b", name: "b" }], folder_takers: [{ plugin_id: "one", name: payload }],
      mailboxes: [{ service_id: "mail", title: payload, account_title: payload, configured: true, connections: [{ connection_id: "c", state: "connected", account_label: payload }] }] };
    const files = [{ path: payload + ".md", size: 1, modified_ms: 1, identity: "1" }, { path: "b.csv", size: 1, modified_ms: 1, identity: "2" }];
    const candidate = { candidate_id: "d", title: payload, selected: true, label: { text: literal, state: "idle" }, meta: [], evidence: payload, decision: null };
    selection.journey = { id: "j", phase: "selecting", model: null, error: payload, summary: null, project_id: "p", project_title: payload, wish: payload, code_folder: "/code/" + payload,
      sources: [{ kind: "mail", selected: true, days: 7, connection_id: "c" }, { kind: "files", selected: true, metadata: { files, skipped: 0, truncated: false }, issues: [{ path: payload, reason: payload }] }, { kind: "browser", selected: false, text: payload }],
      arrangement: { target: "new_project", proposal: { source: { kind: "draft", draft_id: "x", revision: 1 }, understanding: payload, title: payload, first_task: payload, plugins: [], put_away: [], unknown_plugins: [], gaps: [payload] } },
      drafts: { plugin_id: "t", surface: null, status: "ready", batches: [{ batch_id: "b", snapshot: { batch_id: "b", revision: 1, notes: [], reference_only: 0, candidates: [candidate] } }], total: 1, error: null, timing: { ms: 0, calls: 0 } } };
    const part = (part_id: string, decision: string, proposal: unknown) => ({ part_id, decision, proposal, layer: "project", candidates: [], consequences: [], affected_step_ids: [], title: literal, summary: literal });
    const parts = [part("one", "create", { kind: "plugin", plugin_uuid: "one", name: literal }), part("away", "update", { kind: "plugin", plugin_uuid: "two", name: literal, put_away: true }), part("role", "create", { kind: "role", template: { title: literal, instructions: "" } }),
      part("link", "needs_connection", { kind: "connection", category: "x", purpose: literal }), part("gone", "needs_install", { kind: "plugin", plugin_uuid: "three", name: literal })];
    const question = { index: 1, prompt: payload, type: "choice", required: false, help: payload, options: [{ index: 1, label: payload, description: payload }], multiple: false, allow_other: true };
    const talk = { work: { work_id: "w", state: "waiting-input" }, rounds: [{ run_id: "r", text: payload, phase: "awaiting-input", turns: [], awaiting_input: [{ pending_id: "q", kind: "choice", prompt: payload, options: [], allows_free_text: true, questions: [question] }] }] };
    const view = new Page();
    const host = { selection, page: view, progress: new Progress(), sources: createSelection(selection, false), choices: new Choices(), packs: () => [{ source: { kind: "package", plugin_id: payload }, title: literal, work: literal, first_task: literal, part_ids: [] }],
      space: () => ({ title: payload, plugins: [{ plugin_uuid: "two", name: payload }], roles: [payload] }), words: (ref: { literal: string }) => ref.literal, talk: () => talk, replies: new Map([[1, { indexes: new Set<number>(), words: payload, own: true }]]), waiting: () => false,
      preview: () => ({ preview_id: "v", parts }), adopting: () => ({ state: "idle", steps: new Map() }), firstTask: () => payload, title: () => payload,
      asking: () => ({ prompt: payload, questions: [question] }), usesFolder: () => true, personal: () => false, planAhead: () => false } as never;
    view.listing = true;
    const drawn: [string, { left: string; right?: string; actions?: string }][] = [["ask", askView(host, null)], ["materials", materialsView(host, "")]];
    view.adding = "browser"; drawn.push(["page text", askView(host, null)]);
    view.tidy = true; drawn.push(["tidy", askView(host, null)], ["tidy plan", planView(host)]);
    view.tidy = false; drawn.push(["plan", planView(host)], ["model", modelView(host)]);
    view.folder = { state: "closed", name: payload, kind: "custom" }; drawn.push(["folder", materialsView(host, "")]);
    selection.journey.phase = "arranging"; drawn.push(["asking", talkView(host)]);
    talk.rounds[0]!.awaiting_input = []; talk.rounds[0]!.phase = "completed"; talk.rounds[0]!.turns = [{ kind: "assistant", text: payload }] as never; drawn.push(["reply", talkView(host)]);
    selection.journey.phase = "failed"; drawn.push(["unread", talkView(host)]);
    for (const [state, { left, right = "", actions = "" }] of drawn) {
      assert.ok((left + right).includes(escaped), `${state} shows the words`);
      assert.equal((left + right + actions).includes(payload), false, `${state} never writes them as markup`);
    }
  } finally { for (const [name, value] of Object.entries(before)) install(name, value); }
});

test("PR-49 P0-23: consume(undefined) and fallbackGestureCheck always fail closed even when parent userActivation is active", () => {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNavigator = globalThis.navigator;

  const parentWindow = new FakeEventTarget();
  const fakeDocument = new FakeEventTarget() as FakeEventTarget & { activeElement: unknown };
  const frame = Object.assign(new FakeEventTarget(), { hidden: false, isConnected: true }) as unknown as HTMLIFrameElement & FakeEventTarget & { hidden: boolean; isConnected: boolean };
  fakeDocument.activeElement = frame;

  Object.defineProperty(globalThis, "window", { value: parentWindow, configurable: true });
  Object.defineProperty(globalThis, "document", { value: fakeDocument, configurable: true });
  Object.defineProperty(globalThis, "navigator", { value: { userActivation: { isActive: true } }, configurable: true });

  try {
    const [parentPort, childPort] = makePortPair();
    const parentScope = makeScope(true);
    const gate = createFrameInteractionGate({ frame, port: parentPort, scope: parentScope, targetWindow: parentWindow as unknown as EventTarget });

    assert.equal(gate.consume(undefined), false, "missing credential must never fall back to parent userActivation");
    assert.equal(gate.consume(undefined, { requireFocus: true }), false, "focused missing credential must never fall back to parent userActivation");
    assert.equal(fallbackGestureCheck(undefined), false, "fallback check must fail closed on undefined credential");
    assert.equal(fallbackGestureCheck("forged"), false, "fallback check must fail closed on explicit credential");

    parentScope.dispose();
    childPort.close();
  } finally {
    Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true });
    Object.defineProperty(globalThis, "document", { value: prevDocument, configurable: true });
    Object.defineProperty(globalThis, "navigator", { value: prevNavigator, configurable: true });
  }
});

test("PR-49 S4-2-P1-02: single click completes projectReview request()+decide() while keeping replay, forgery, expiry, and unfocused calls fail-closed with text_key", async t => {
  t.after(installTextForTest({ locale: "zh", packs: chinesePagePacks() }));
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNavigator = globalThis.navigator;
  const prevRequest = (globalThis as { molisWorkRequest?: unknown }).molisWorkRequest;

  const parentWindow = new FakeEventTarget();
  const childWindow = new FakeEventTarget();
  const fakeDocument = new FakeEventTarget() as FakeEventTarget & { activeElement: unknown };
  const frame = Object.assign(new FakeEventTarget(), { hidden: false, isConnected: true }) as unknown as HTMLIFrameElement & FakeEventTarget & { hidden: boolean; isConnected: boolean };
  const root = Object.assign(new FakeEventTarget(), { isConnected: true }) as unknown as HTMLElement;
  fakeDocument.activeElement = frame;

  const calledUrls: string[] = [];
  let clock = 10_000;
  let refCounter = 0;
  let decideResponseStatus = 200;

  Object.defineProperty(globalThis, "window", { value: parentWindow, configurable: true });
  Object.defineProperty(globalThis, "document", { value: fakeDocument, configurable: true });
  Object.defineProperty(globalThis, "navigator", { value: { userActivation: { isActive: false } }, configurable: true });
  Object.defineProperty(globalThis, "molisWorkRequest", {
    configurable: true,
    writable: true,
    value: async (url: string) => {
      calledUrls.push(url);
      if (url.endsWith("/api/host/plugin-page-check")) return {};
      if (url.endsWith("/api/project-approvals/request")) {
        const ref = `opaque-ref-${++refCounter}`;
        return new Response(JSON.stringify({ reference: ref }), { status: 200 });
      }
      if (url.endsWith("/api/project-approvals/decide")) {
        return new Response(JSON.stringify(decideResponseStatus === 200 ? { ok: true } : { error: "retry" }), { status: decideResponseStatus });
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  const channel = new MessageChannel();
  const parentPort = channel.port1;
  const childPort = channel.port2;
  parentPort.start();
  childPort.start();
  const parentScope = makeScope(true);
  const childScope = makeScope(true);
  t.after(() => {
    parentScope.dispose();
    childScope.dispose();
    parentPort.close();
    childPort.close();
    Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true });
    Object.defineProperty(globalThis, "document", { value: prevDocument, configurable: true });
    Object.defineProperty(globalThis, "navigator", { value: prevNavigator, configurable: true });
    Object.defineProperty(globalThis, "molisWorkRequest", { value: prevRequest, configurable: true, writable: true });
  });

  const GOALS_PLUGIN_ID = builtinPluginUuid("goals");
  const gate = createFrameInteractionGate({ frame, port: parentPort, scope: parentScope, now: () => clock, targetWindow: parentWindow as unknown as EventTarget });
  hardenFramePort(childPort);
  const wallet = installChildInteractionWallet(childPort, childScope, { now: () => clock, targetWindow: childWindow as unknown as EventTarget, claimSecret: gate.claimSecret });
  const handleReview = pageProjectReview(parentPort, parentScope, root, frame, GOALS_PLUGIN_ID, "page-1", path => `/projects/p1${path}`, () => parentScope.visible, gate.consume, () => clock);
  const client = childProjectReview(childPort, childScope, wallet.take);

  parentPort.addEventListener("message", (event: Event) => {
    const data = (event as MessageEvent<FrameUp>).data;
    if (data.type === "interaction-claim") gate.onClaim(data.secret, data.claimId);
    else if (data.type === "project-review-request" || data.type === "project-review-decide") void handleReview(data);
  });

  const action = { capability_id: "goals.decision.apply", provider_id: GOALS_PLUGIN_ID };

  // 1. Missing gesture with parent userActivation = true is still refused (403 + text_key).
  Object.defineProperty(globalThis, "navigator", { value: { userActivation: { isActive: true } }, configurable: true });
  await assert.rejects(
    () => client.request({ action, request_id: "r0", draft: { goal_id: "G1" } }),
    (error: Error & { status?: number; text_key?: string }) => {
      assert.equal(error.status, 403);
      assert.equal(error.text_key, "workbench.plugin-frame.project-review-forbidden");
      return true;
    },
  );
  Object.defineProperty(globalThis, "navigator", { value: { userActivation: { isActive: false } }, configurable: true });

  // 2. Single trusted click completes request() + immediate decide() even though wallet.take() returns undefined on decide().
  childWindow.dispatchEvent(trustedEvent("pointerdown"));
  const req1 = await client.request({ action, request_id: "r1", draft: { goal_id: "G1" } });
  const token1 = (req1.body as { reference_token: string }).reference_token;
  assert.equal(typeof token1, "string");
  assert.equal(wallet.take(), undefined, "first RPC consumed the one-shot gesture credential");
  const dec1 = await client.decide({ reference_token: token1, choice_id: "apply", request_key: "k1" });
  assert.equal(dec1.ok, true);

  // 3. Replaying decide() without a new gesture fails closed (403 + text_key).
  await assert.rejects(
    () => client.decide({ reference_token: token1, choice_id: "apply", request_key: "k1-replay" }),
    (error: Error & { status?: number; text_key?: string }) => error.status === 403 && error.text_key === "workbench.plugin-frame.project-review-forbidden",
  );

  // 4. Forged explicit credential on decide() fails closed even right after an authorized request().
  childWindow.dispatchEvent(trustedEvent("pointerdown"));
  const req2 = await client.request({ action, request_id: "r2", draft: { goal_id: "G2" } });
  const token2 = (req2.body as { reference_token: string }).reference_token;
  const forgedClient = childProjectReview(childPort, childScope, () => "forged-token");
  await assert.rejects(
    () => forgedClient.decide({ reference_token: token2, choice_id: "apply", request_key: "k2" }),
    (error: Error & { status?: number; text_key?: string }) => error.status === 403 && error.text_key === "workbench.plugin-frame.project-review-forbidden",
  );

  // 5. After decide() fails on a new click or grant is expired, a retry click with a fresh gesture still succeeds using retained reference_token.
  childWindow.dispatchEvent(trustedEvent("pointerdown"));
  const req3 = await client.request({ action, request_id: "r3", draft: { goal_id: "G3" } });
  const token3 = (req3.body as { reference_token: string }).reference_token;
  decideResponseStatus = 502;
  const failedDecide = await client.decide({ reference_token: token3, choice_id: "apply", request_key: "k3" });
  assert.equal(failedDecide.status, 502);
  decideResponseStatus = 200;
  clock += INTERACTION_CREDENTIAL_TTL_MS + 1;
  await assert.rejects(
    () => client.decide({ reference_token: token3, choice_id: "apply", request_key: "k3-no-click" }),
    (error: Error & { status?: number; text_key?: string }) => error.status === 403 && error.text_key === "workbench.plugin-frame.project-review-forbidden",
  );
  childWindow.dispatchEvent(trustedEvent("pointerdown"));
  const retried = await client.decide({ reference_token: token3, choice_id: "apply", request_key: "k3" });
  assert.equal(retried.ok, true);

  // 6. Focus loss between request() and decide() revokes the one-shot follow-up authorization.
  childWindow.dispatchEvent(trustedEvent("pointerdown"));
  const req4 = await client.request({ action, request_id: "r4", draft: { goal_id: "G4" } });
  const token4 = (req4.body as { reference_token: string }).reference_token;
  fakeDocument.activeElement = null;
  fakeDocument.dispatchEvent(trustedEvent("focusin", {}));
  fakeDocument.activeElement = frame;
  await assert.rejects(
    () => client.decide({ reference_token: token4, choice_id: "apply", request_key: "k4" }),
    (error: Error & { status?: number; text_key?: string }) => error.status === 403 && error.text_key === "workbench.plugin-frame.project-review-forbidden",
  );

  // 7. Invalid request returns 400 with text_key.
  childWindow.dispatchEvent(trustedEvent("pointerdown"));
  await assert.rejects(
    () => client.request({ action: { capability_id: "other.action", provider_id: "other-plugin" }, request_id: "r5", draft: {} }),
    (error: Error & { status?: number; text_key?: string }) => error.status === 400 && error.text_key === "workbench.plugin-frame.project-review-invalid",
  );

  assert.ok(calledUrls.some(url => url.endsWith("/api/project-approvals/decide")));
});

test("PR-49 S4-3A-05: molis:placement-flush roundtrips over MessageChannel, rejects on child save failure, and skips unready frames", async t => {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;

  const parentWindow = new FakeEventTarget();
  const childWindow = new FakeEventTarget();
  const fakeDocument = new FakeEventTarget() as FakeEventTarget & { activeElement: unknown };
  const frame = Object.assign(new FakeEventTarget(), { hidden: false, isConnected: true, getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) }) as unknown as HTMLIFrameElement;
  const root = Object.assign(new FakeEventTarget(), { isConnected: true, getAttribute: () => null }) as unknown as HTMLElement;
  fakeDocument.activeElement = frame;

  Object.defineProperty(globalThis, "window", { value: parentWindow, configurable: true });
  Object.defineProperty(globalThis, "document", { value: fakeDocument, configurable: true });

  const channel = new MessageChannel();
  const parentPort = channel.port1;
  const childPort = channel.port2;
  parentPort.start();
  childPort.start();
  const parentScope = makeScope(true);
  const childScope = makeScope(true);
  let ready = false;
  let flushBehavior: "ok" | "fail" = "ok";
  let savedId = "";

  const contextUp = frameContext(parentPort, parentScope, root, frame, builtinPluginUuid("form"), "page-1", { canFlushPlacement: () => ready });
  Object.defineProperty(globalThis, "window", { value: childWindow, configurable: true });
  childContext(childPort, childScope, root);
  parentPort.addEventListener("message", (event: Event) => {
    const data = (event as MessageEvent<ContextUp>).data;
    void contextUp(data);
  });
  childWindow.addEventListener("molis:placement-flush", (event: Event) => {
    const detail = (event as CustomEvent<{ mode?: string; object?: { kind?: string; id?: string }; settle?: Promise<unknown>[] }>).detail;
    if (detail.mode === "move" && detail.object?.kind === "dataset" && detail.object.id === "d1") {
      detail.settle?.push(Promise.resolve().then(() => {
        if (flushBehavior === "fail") throw new Error("dataset save failed");
        savedId = detail.object!.id!;
      }));
    }
  });

  t.after(() => {
    parentScope.dispose();
    childScope.dispose();
    parentPort.close();
    childPort.close();
    Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true });
    Object.defineProperty(globalThis, "document", { value: prevDocument, configurable: true });
  });

  // Unready/static frame does not add a hanging promise.
  const skippedSettle: Promise<unknown>[] = [];
  parentWindow.dispatchEvent(new CustomEvent("molis:placement-flush", { detail: { mode: "move", object: { kind: "dataset", id: "d1" }, settle: skippedSettle } }));
  assert.equal(skippedSettle.length, 0);

  // Ready frame flushes asynchronously before move proceeds.
  ready = true;
  const okSettle: Promise<unknown>[] = [];
  parentWindow.dispatchEvent(new CustomEvent("molis:placement-flush", { detail: { mode: "move", object: { kind: "dataset", id: "d1" }, settle: okSettle } }));
  assert.equal(okSettle.length, 1);
  await Promise.all(okSettle);
  assert.equal(savedId, "d1");

  // Save failure rejects the flush promise so placement.ts cancels the move.
  flushBehavior = "fail";
  const failSettle: Promise<unknown>[] = [];
  parentWindow.dispatchEvent(new CustomEvent("molis:placement-flush", { detail: { mode: "move", object: { kind: "dataset", id: "d1" }, settle: failSettle } }));
  assert.equal(failSettle.length, 1);
  await assert.rejects(() => Promise.all(failSettle), /dataset save failed/);
});

test("BLIND-22 a press shortly before the held credential runs out gets the whole five seconds, and still only one is good", t => {
  const previous = { window: globalThis.window, document: globalThis.document };
  const parentWindow = new FakeEventTarget(), childWindow = new FakeEventTarget(), frame = Object.assign(new FakeEventTarget(), { hidden: false, isConnected: true });
  Object.defineProperty(globalThis, "window", { value: parentWindow, configurable: true });
  Object.defineProperty(globalThis, "document", { value: Object.assign(new FakeEventTarget(), { activeElement: frame }), configurable: true });
  const [parentPort, childPort] = makePortPair(), parentScope = makeScope(true), childScope = makeScope(true);
  t.after(() => {
    parentScope.dispose(); childScope.dispose();
    for (const [name, value] of Object.entries(previous)) Object.defineProperty(globalThis, name, { value, configurable: true });
  });
  let clock = 10_000;
  const gate = createFrameInteractionGate({ frame: frame as unknown as HTMLIFrameElement, port: parentPort, scope: parentScope, now: () => clock, targetWindow: parentWindow as unknown as EventTarget });
  const wallet = installChildInteractionWallet(childPort, childScope, { now: () => clock, targetWindow: childWindow as unknown as EventTarget, claimSecret: gate.claimSecret });
  let claims = 0, answering = true;
  const waiting: Extract<FrameUp, { type: "interaction-claim" }>[] = [];
  parentPort.addEventListener("message", (event: Event) => {
    const data = (event as MessageEvent<FrameUp>).data;
    if (data.type !== "interaction-claim") return;
    claims += 1;
    if (answering) gate.onClaim(data.secret, data.claimId); else waiting.push(data);
  });
  childWindow.dispatchEvent(trustedEvent("pointerdown"));
  childWindow.dispatchEvent(trustedEvent("click"));
  assert.equal(claims, 1, "one press claims once");
  // A second press asks at once, before the parent has answered it, while the first one's credential is still held.
  clock += 2_000; answering = false;
  childWindow.dispatchEvent(trustedEvent("pointerdown"));
  const asked = wallet.take();
  answering = true;
  for (const claim of waiting.splice(0)) gate.onClaim(claim.secret, claim.claimId);
  assert.equal(gate.consume(asked), true, "it names its own press, not the credential the parent has just replaced");
  assert.equal(wallet.take(), undefined, "the late answer to a press already used is not kept for another request");
  // A slow answer to the first of two presses arrives after the second one claimed: the parent has replaced it by then.
  clock += 2_000; answering = false;
  childWindow.dispatchEvent(trustedEvent("pointerdown"));
  clock += 1_500;
  childWindow.dispatchEvent(trustedEvent("pointerdown"));
  answering = true;
  const [early, late] = waiting.splice(0);
  gate.onClaim(early!.secret, early!.claimId);
  const latest = wallet.take();
  gate.onClaim(late!.secret, late!.claimId);
  assert.equal(gate.consume(latest), true);
  // A token minted when focus arrived, long before the press, does not leave the press with what remains of it.
  clock += 6_000;
  frame.dispatchEvent(trustedEvent("pointerdown"));
  clock += INTERACTION_CREDENTIAL_TTL_MS - 200;
  wallet.take();
  childWindow.dispatchEvent(trustedEvent("pointerdown"));
  clock += 3_000;
  assert.equal(gate.consume(wallet.take()), true);
  clock += 2_000; claims = 0;
  childWindow.dispatchEvent(trustedEvent("pointerdown"));
  assert.equal(claims, 1);
  clock += INTERACTION_CREDENTIAL_TTL_MS - 100;
  childWindow.dispatchEvent(untrustedEvent("pointerdown"));
  assert.equal(claims, 1, "a made-up press claims nothing");
  childWindow.dispatchEvent(trustedEvent("pointerdown"));
  assert.equal(claims, 2);
  // Pressed again within a second of the last use, with a credential for the returning focus in hand: this press is its own.
  gate.consume(wallet.take());
  frame.dispatchEvent(trustedEvent("pointerenter")); parentWindow.dispatchEvent(trustedEvent("blur"));
  clock += 300; claims = 0;
  childWindow.dispatchEvent(trustedEvent("pointerdown"));
  assert.equal(claims, 1);
  assert.equal(gate.consume(wallet.take(), { requirePress: true }), true, "a second press soon after the first is not taken for it");
  clock += 2_000;
  childWindow.dispatchEvent(trustedEvent("pointerdown"));
  clock += 3_000;
  const credential = wallet.take();
  assert.equal(gate.consume(credential), true, "what the page asks for after a save still counts as the press");
  assert.equal(gate.consume(credential), false);
  assert.equal(wallet.take(), undefined);
});

test("PR-49 S4-1-P1-02: pageCharacterRun mirrors target declaration and relays sanitized character-run-open over MessageChannel", { timeout: 60_000 }, async t => {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;

  const parentWindow = new FakeEventTarget();
  const attrs = new Map<string, string>();
  const root = {
    isConnected: true,
    setAttribute: (name: string, value: string) => attrs.set(name, value),
    removeAttribute: (name: string) => attrs.delete(name),
    hasAttribute: (name: string) => attrs.has(name),
  } as unknown as HTMLElement;
  const fakeDocument = Object.assign(new FakeEventTarget(), {
    querySelector: (selector: string) => selector === "[data-character-run-target]" && attrs.has("data-character-run-target") ? root : null,
  });

  Object.defineProperty(globalThis, "window", { value: parentWindow, configurable: true });
  Object.defineProperty(globalThis, "document", { value: fakeDocument, configurable: true });

  const channel = new MessageChannel();
  const parentPort = channel.port1;
  const childPort = channel.port2;
  parentPort.start();
  childPort.start();
  const parentScope = makeScope(true);
  const received: Array<Record<string, unknown>> = [];
  childPort.addEventListener("message", (event: Event) => {
    const data = (event as MessageEvent<ContextDown | { type: "character-run-open"; detail: Record<string, unknown> }>).data;
    if (data.type === "character-run-open") received.push(data.detail);
  });

  t.after(() => {
    parentScope.dispose();
    parentPort.close();
    childPort.close();
    Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true });
    Object.defineProperty(globalThis, "document", { value: prevDocument, configurable: true });
  });

  // Disabled frames (slot/side/static/settings) cannot claim target.
  const disabledSet = pageCharacterRun(parentPort, parentScope, root, false);
  disabledSet(true);
  assert.equal(attrs.has("data-character-run-target"), false);

  const setTarget = pageCharacterRun(parentPort, parentScope, root, true);
  setTarget(true);
  assert.equal(attrs.has("data-character-run-target"), true);

  parentWindow.dispatchEvent(new CustomEvent("molis-work:character-run-open", {
    cancelable: true,
    detail: { character_id: "char-1", title: "Reviewer", task: "Inspect PR", workspace_id: "ws-1", skill_ids: ["s1", 42], extra: "dropped" },
  }));
  await portsSettled(parentPort, childPort);
  assert.deepEqual(received, [{ character_id: "char-1", title: "Reviewer", task: "Inspect PR", workspace_id: "ws-1", skill_ids: ["s1"] }]);

  setTarget(false);
  assert.equal(attrs.has("data-character-run-target"), false);
  setTarget(true);
  parentScope.dispose();
  assert.equal(attrs.has("data-character-run-target"), false);
});

test("C-05 S-47 P1-3: cross-project home link requires a live visible gesture credential and refuses missing, forged, hidden, and replayed links", t => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en")] }));
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNavigator = globalThis.navigator;
  const prevLocation = globalThis.location;
  const prevSessionStorage = globalThis.sessionStorage;

  const assigned: string[] = [];
  const notices: string[] = [];
  const settingsOpened: string[] = [];
  const storage = new Map<string, string>();
  const fakeLocation = {
    origin: "http://127.0.0.1:4100",
    pathname: "/projects/work/",
    assign(path: string) { assigned.push(path); },
  };
  const parentWindow = Object.assign(new FakeEventTarget(), {
    location: fakeLocation,
    top: null as unknown,
  });
  parentWindow.top = parentWindow;
  const childWindow = new FakeEventTarget();
  const fakeDocument = Object.assign(new FakeEventTarget(), { activeElement: null as unknown });
  const frame = Object.assign(new FakeEventTarget(), { hidden: false, isConnected: true }) as unknown as HTMLIFrameElement & FakeEventTarget & { hidden: boolean; isConnected: boolean };
  fakeDocument.activeElement = frame;
  const root = { closest: () => null, isConnected: true } as unknown as HTMLElement;

  Object.defineProperty(globalThis, "window", { value: parentWindow, configurable: true });
  Object.defineProperty(globalThis, "document", { value: fakeDocument, configurable: true });
  Object.defineProperty(globalThis, "location", { value: fakeLocation, configurable: true });
  Object.defineProperty(globalThis, "navigator", { value: { userActivation: { isActive: true } }, configurable: true });
  Object.defineProperty(globalThis, "sessionStorage", {
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); },
      removeItem: (key: string) => { storage.delete(key); },
    },
    configurable: true,
  });

  const [parentPort, childPort] = makePortPair();
  const parentScope = makeScope(true);
  const childScope = makeScope(true);
  t.after(() => {
    parentScope.dispose();
    childScope.dispose();
    parentPort.close();
    childPort.close();
    Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true });
    Object.defineProperty(globalThis, "document", { value: prevDocument, configurable: true });
    Object.defineProperty(globalThis, "location", { value: prevLocation, configurable: true });
    Object.defineProperty(globalThis, "navigator", { value: prevNavigator, configurable: true });
    Object.defineProperty(globalThis, "sessionStorage", { value: prevSessionStorage, configurable: true });
  });

  let clock = 20_000;
  const gate = createFrameInteractionGate({
    frame,
    port: parentPort,
    scope: parentScope,
    now: () => clock,
    targetWindow: parentWindow as unknown as EventTarget,
  });
  hardenFramePort(childPort);
  const wallet = installChildInteractionWallet(childPort, childScope, {
    now: () => clock,
    targetWindow: childWindow as unknown as EventTarget,
    claimSecret: gate.claimSecret,
  });
  parentPort.addEventListener("message", (event: Event) => {
    const data = (event as MessageEvent<FrameUp>).data;
    if (data.type === "interaction-claim") gate.onClaim(data.secret, data.claimId);
  });

  const sendProjectLink = (url: string, credential?: unknown) => {
    navigate(
      root,
      { type: "link", url, download: false, ...(credential !== undefined ? { credential: credential as string } : {}) },
      "/projects/work",
      target => settingsOpened.push(target.href),
      text => notices.push(text),
      gate.consume,
    );
  };

  // 1. Missing credential (even with active userActivation) must NOT navigate to another project home.
  sendProjectLink("http://127.0.0.1:4100/projects/personal/");
  assert.deepEqual(assigned, [], "cross-project link without credential must be refused");

  // 2. Forged credential must NOT navigate.
  sendProjectLink("http://127.0.0.1:4100/projects/personal/", "forged-credential");
  assert.deepEqual(assigned, [], "cross-project link with forged credential must be refused");

  // 3. Hidden iframe must NOT navigate even with a freshly minted credential.
  childWindow.dispatchEvent(trustedEvent("pointerdown"));
  const hiddenCred = wallet.take();
  assert.equal(typeof hiddenCred, "string");
  frame.hidden = true;
  sendProjectLink("http://127.0.0.1:4100/projects/personal/", hiddenCred);
  assert.deepEqual(assigned, [], "hidden frame must not hijack top-level navigation");
  frame.hidden = false;

  // 4. Becoming invisible revokes unconsumed credentials and refuses navigation.
  childWindow.dispatchEvent(trustedEvent("pointerdown"));
  const invisibleCred = wallet.take();
  assert.equal(typeof invisibleCred, "string");
  parentScope.setVisible(false);
  sendProjectLink("http://127.0.0.1:4100/projects/personal/", invisibleCred);
  assert.deepEqual(assigned, [], "invisible frame must not navigate");
  parentScope.setVisible(true);
  sendProjectLink("http://127.0.0.1:4100/projects/personal/", invisibleCred);
  assert.deepEqual(assigned, [], "credential revoked when frame hid must stay refused");

  // 5. Genuine trusted click on visible focused frame succeeds once.
  childWindow.dispatchEvent(trustedEvent("pointerdown"));
  const validCred = wallet.take();
  assert.equal(typeof validCred, "string");
  sendProjectLink("http://127.0.0.1:4100/projects/personal/", validCred);
  assert.deepEqual(assigned, ["/projects/personal/"], "genuine user gesture must navigate to another project home");

  // 6. Replaying the spent credential (even with cooldown cleared) must be refused.
  storage.clear();
  sendProjectLink("http://127.0.0.1:4100/projects/other/", validCred);
  assert.deepEqual(assigned, ["/projects/personal/"], "replayed credential must be refused");

  // 7. Clicking a non-privileged link (whose parent handler does not consume the credential) followed by
  //    a cross-project link within the TTL window supersedes the unconsumed bound claim cleanly without stockpiling.
  storage.clear();
  childWindow.dispatchEvent(trustedEvent("pointerdown"));
  const unconsumedCred = wallet.take();
  assert.equal(typeof unconsumedCred, "string");
  sendProjectLink("http://127.0.0.1:4100/projects/personal/?openSurface=settings", unconsumedCred);
  assert.deepEqual(assigned, ["/projects/personal/"], "refused link shape must not navigate");
  childWindow.dispatchEvent(trustedEvent("pointerdown"));
  const nextCred = wallet.take();
  assert.equal(typeof nextCred, "string");
  assert.notEqual(nextCred, unconsumedCred);
  // Prior unconsumed credential is immediately superseded (anti-stockpiling), while the fresh click succeeds.
  sendProjectLink("http://127.0.0.1:4100/projects/other/", unconsumedCred);
  assert.deepEqual(assigned, ["/projects/personal/"], "superseded credential must be refused");
  sendProjectLink("http://127.0.0.1:4100/projects/other/", nextCred);
  assert.deepEqual(assigned, ["/projects/personal/", "/projects/other/"], "fresh trusted click after an unconsumed link must navigate");
  assert.deepEqual(settingsOpened, ["http://127.0.0.1:4100/projects/personal/?openSurface=settings"]);
  assert.deepEqual(notices, []);
});
