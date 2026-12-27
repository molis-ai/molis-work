import assert from "node:assert/strict";
import { pluginPagesFor } from "@molis-ai/molis-work-app-local-host/testing";
import type { TestContext } from "node:test";
import type { Server } from "node:http";
import { renderPluginFrameClientScript } from "@molis-ai/molis-work-app-workbench";
import { PRESS_ATTEMPTS } from "@molis-ai/molis-work-test-kit/browser";
type Browser = {
  command<T = unknown>(method: string, params?: Record<string, unknown>, sessionId?: string, timeoutMs?: number): Promise<T>;
  on(method: string, listener: (params: Record<string, unknown>, sessionId?: string) => void): () => void;
  evaluate<T = unknown>(expression: string, sessionId?: string): Promise<T>;
  readonly sessionId: string;
};
type Context = { id: number; origin?: string; auxData?: { frameId?: string; isDefault?: boolean } };

/** One line about the browser and window an input failure happened in; a value that could not be read is "unavailable". */
export const inputDeliveryDetails = (values: { chrome?: string; window?: string; inner?: string }): string =>
  "; chrome=" + (values.chrome ?? "unavailable") + "; window=" + (values.window ?? "unavailable") + "; inner=" + (values.inner ?? "unavailable");

/** The protocol surface the failure diagnostics need; it is only read after an input was not delivered, never on the happy path. */
export type InputDeliverySource = Pick<Browser, "command" | "evaluate" | "sessionId">;

/** The browser product, its target window bounds and the page viewport; a read that fails is left undefined and reads "unavailable". */
export async function inputDeliveryValues(browser: InputDeliverySource): Promise<{ chrome?: string; window?: string; inner?: string }> {
  const attempt = async <T>(read: () => Promise<T>): Promise<T | undefined> => {
    try { return await read(); }
    catch { /* The delivery failure is reported anyway; a missing diagnostic reads "unavailable". */ return undefined; }
  };
  const version = await attempt(() => browser.command<{ product?: string }>("Browser.getVersion"));
  const target = await attempt(() => browser.command<{ targetInfo?: { targetId?: string } }>("Target.getTargetInfo", {}, browser.sessionId));
  const targetId = target?.targetInfo?.targetId;
  const frame = targetId ? await attempt(() => browser.command<{ bounds?: { left: number; top: number; width: number; height: number } }>("Browser.getWindowForTarget", { targetId })) : undefined;
  const viewport = await attempt(() => browser.evaluate<{ width: number; height: number }>("({width: innerWidth, height: innerHeight})"));
  const bounds = frame?.bounds;
  return {
    chrome: version?.product,
    window: bounds ? bounds.left + "," + bounds.top + " " + bounds.width + "x" + bounds.height : undefined,
    inner: viewport ? viewport.width + "x" + viewport.height : undefined,
  };
}

/** Serve observation before the unmodified production bridge. Opaque srcdoc targets can attach after their scripts ran. */
export function observePluginFrames(server: Server) {
  let source = "";
  const observers = new Map<string, string>();
  const handlers = server.listeners("request"); server.removeAllListeners("request");
  server.on("request", (request, response) => {
    // Wrap only the requested module in this test server. The frame imports the real client at the same address (with `original`),
    // and the observation sees the exact host passed to that client before it subscribes or reads a draft. A plugin's page code is
    // its package's `client.mjs` at the keyed address its page names (129-6 ④a); a platform surface's is its bundle.
    const url = new URL(request.url ?? "/", "http://observed");
    const plugin = /^(?:\/projects\/[^/]+)?\/plugins\/([^/]+)\/client\.mjs$/u.exec(url.pathname)?.[1]
      ?? /^\/assets\/molis-work-plugins\/([^/]+)\.js$/u.exec(url.pathname)?.[1];
    const observer = plugin !== undefined && !url.searchParams.has("original") ? observers.get(decodeURIComponent(plugin)) : undefined;
    if (observer && request.method === "GET") {
      url.searchParams.set("original", "");
      response.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store", "access-control-allow-origin": "null" });
      response.end(`import mount from ${JSON.stringify(url.pathname + url.search)};
        export default function (host) { ${observer} }`);
    } else if (source && request.method === "GET" && request.url === "/assets/molis-work-plugin-frame.js") {
      response.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
      response.end("(()=>{\n" + source + "\n})();\n" + renderPluginFrameClientScript());
    } else for (const handler of handlers) handler.call(server, request, response);
  });
  return {
    setFrameInitScript(value: string) { source = value; },
    observePageClient(plugin: string, body: string, when: "before" | "mounted" = "before") {
      const script = when === "mounted" ? `const page = mount(host);\n${body}\nreturn page;` : body + "\nreturn mount(host);";
      observers.set(plugin, script);
    },
  };
}

/** Publish from the peer's live owner. The shell and the mounted plugin perform the actual delivery. */
export function notifyPluginPage(browser: { homeDirectory: string; projectId: string | null }, plugin: string): void {
  const pages = pluginPagesFor(browser.homeDirectory);
  const live = pages.refreshOwner(plugin, browser.projectId);
  assert.ok(live, "the publishing installation is active");
  pages.events.invalidate(live.owner);
}

/** Inject a peer notice at the registered page callback in client interaction tests. */
export const observePageRefresh = `const registerRefresh=host.onRefresh;
  host.onRefresh=handler=>{window.notifyPageRefresh=()=>handler({trigger:'invalidated',signal:host.scope.signal,target:{topics:['self']}});
    return registerRefresh(handler);};`;

/** Observe the public factory in every actual opaque document, keeping its sandbox and CSP unchanged. */
export async function pluginFrameInitScript(t: TestContext, browser: Browser & { setFrameInitScript(source: string): void }, source: string, prepare?: (session: string) => Promise<void>): Promise<void> {
  browser.setFrameInitScript(source);
  if (!prepare) return;
  const pending: Promise<void>[] = [], failures: unknown[] = [];
  t.after(browser.on("Target.attachedToTarget", params => {
    if ((params.targetInfo as { type: string }).type === "iframe") {
      pending.push(prepare(String(params.sessionId)).catch(error => { failures.push(error); }));
    }
  }));
  t.after(async () => { await Promise.all(pending); if (failures.length) throw new AggregateError(failures, "Plugin frame observation failed"); });
  await prepare(browser.sessionId);
}

type SessionContextTracker = {
  readonly contexts: Map<string, Map<string, { id: number; origin: string }>>;
  readonly attachedSessions: Set<string>;
  readonly pendingEnables: Set<Promise<void>>;
  readonly ready: Promise<void>;
  refs: number;
  dispose(): void;
};

// Share one CDP execution-context tracker per page session so a second `pluginFrameBrowser` (e.g. opened after
// `openGoalBrowser`'s own Goals tracker already enabled Target.setAutoAttach & Runtime.enable) sees frames that
// already mounted before it was called.
const sessionTrackers = new Map<string, SessionContextTracker>();

function acquireSessionTracker(t: TestContext, browser: Browser): SessionContextTracker {
  const existing = sessionTrackers.get(browser.sessionId);
  if (existing) {
    existing.refs += 1;
    t.after(() => {
      existing.refs -= 1;
      if (existing.refs <= 0 && sessionTrackers.get(browser.sessionId) === existing) {
        sessionTrackers.delete(browser.sessionId);
        existing.dispose();
      }
    });
    return existing;
  }
  // Keep live default contexts keyed by (frameId, session) and evict destroyed/detached contexts so a fast OOPIF srcdoc
  // target is never clobbered by a late pre-swap about:blank executionContextCreated from the parent renderer process.
  const contexts = new Map<string, Map<string, { id: number; origin: string }>>();
  const attachedSessions = new Set<string>();
  const pendingEnables = new Set<Promise<void>>();
  const trackEnable = (session: string) => {
    const task = browser.command("Runtime.enable", {}, session).then(() => {}, () => {}).finally(() => { pendingEnables.delete(task); });
    pendingEnables.add(task);
  };
  const clearSession = (session: string | undefined) => {
    if (!session) return;
    attachedSessions.delete(session);
    for (const [frameId, bySession] of contexts) {
      if (bySession.delete(session) && !bySession.size) contexts.delete(frameId);
    }
  };
  const stops = [
    browser.on("Runtime.executionContextCreated", (params, session) => {
      const context = params.context as Context;
      const frameId = context.auxData?.frameId;
      if (!context.auxData?.isDefault || !frameId || !session) return;
      let bySession = contexts.get(frameId);
      if (!bySession) { bySession = new Map(); contexts.set(frameId, bySession); }
      bySession.set(session, { id: context.id, origin: context.origin ?? "" });
    }),
    browser.on("Runtime.executionContextDestroyed", (params, session) => {
      const id = params.executionContextId as number | undefined;
      if (!session || id === undefined) return;
      for (const [frameId, bySession] of contexts) {
        if (bySession.get(session)?.id === id) {
          bySession.delete(session);
          if (!bySession.size) contexts.delete(frameId);
        }
      }
    }),
    browser.on("Runtime.executionContextsCleared", (_params, session) => clearSession(session)),
    browser.on("Target.detachedFromTarget", params => clearSession(typeof params.sessionId === "string" ? params.sessionId : undefined)),
    browser.on("Target.attachedToTarget", params => {
      const info = params.targetInfo as { type?: string };
      if (info.type === "iframe" && typeof params.sessionId === "string") {
        attachedSessions.add(params.sessionId);
        trackEnable(params.sessionId);
      }
    }),
  ];
  const dispose = () => { for (const stop of stops) stop(); };
  const ready = (async () => {
    await browser.command("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, browser.sessionId);
    await browser.command("Runtime.enable", {}, browser.sessionId);
    if (pendingEnables.size > 0) await Promise.all([...pendingEnables]);
  })();
  const tracker: SessionContextTracker = { contexts, attachedSessions, pendingEnables, ready, refs: 1, dispose };
  sessionTrackers.set(browser.sessionId, tracker);
  ready.catch(() => {
    if (sessionTrackers.get(browser.sessionId) === tracker) {
      sessionTrackers.delete(browser.sessionId);
      dispose();
    }
  });
  t.after(() => {
    tracker.refs -= 1;
    if (tracker.refs <= 0 && sessionTrackers.get(browser.sessionId) === tracker) {
      sessionTrackers.delete(browser.sessionId);
      dispose();
    }
  });
  return tracker;
}

/** Operate the real child execution context through DevTools; never pierce it through the owner's DOM. */
export async function pluginFrameBrowser(t: TestContext, browser: Browser, surface?: string, ownerFrame?: string, frameSelector?: string) {
  const tracker = acquireSessionTracker(t, browser);
  await tracker.ready;
  const { contexts } = tracker;
  const selector = frameSelector ?? (surface ? `iframe[data-plugin-frame=${JSON.stringify(surface)}]` : "iframe[data-plugin-frame]");
  // A side view or split pane has a trusted owner document around its opaque plugin frame. Only that owner is
  // reached through the parent's DOM; all plugin inspection still runs in its own DevTools execution context.
  const owner = `const owner = ${ownerFrame ? `document.querySelector(${JSON.stringify(ownerFrame)})` : "null"};
    const doc = owner ? owner.contentDocument : document;
    if (!doc) throw Error('Missing trusted owner document');`;
  // Emulation set on the page does not reach a plugin frame: each frame is its own out-of-process target. Before every
  // command into a frame, the frame takes the page's current prefers-reduced-motion, so a page held still also holds the
  // frame still and a press and its release land on the same unmoved element (BL-1074). A page left as it is leaves its
  // frames as they are, for tests about motion.
  const heldStill = new Set<string>();
  async function followPageMotion(session: string) {
    // A frame in the page's own process already has the page's media, and setting it here would replace the page's
    // other emulated features (setEmulatedMedia sets all of them at once).
    if (session === browser.sessionId) return;
    const still = await browser.evaluate<boolean>("matchMedia('(prefers-reduced-motion: reduce)').matches");
    if (still === heldStill.has(session)) return;
    await browser.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: still ? "reduce" : "no-preference" }] }, session);
    if (still) heldStill.add(session); else heldStill.delete(session);
  }
  async function context() {
    const object = await browser.command<{ result: { objectId?: string } }>("Runtime.evaluate", {
      expression: `(()=>{${owner}return doc.querySelector(${JSON.stringify(selector)});})()`, returnByValue: false,
    }, browser.sessionId);
    assert.ok(object.result.objectId, `Missing frame: ${surface}`);
    const { node } = await browser.command<{ node: { frameId?: string } }>("DOM.describeNode", { objectId: object.result.objectId }, browser.sessionId);
    await browser.command("Runtime.releaseObject", { objectId: object.result.objectId }, browser.sessionId);
    assert.ok(node.frameId, "frame owner must identify a real child");
    if (tracker.pendingEnables.size > 0) await Promise.all([...tracker.pendingEnables]);
    const pick = () => {
      const bySession = contexts.get(node.frameId!);
      const entries = bySession ? [...bySession.entries()] : [];
      const chosen = entries.find(([session, entry]) => session !== browser.sessionId && (entry.origin === "null" || entry.origin === ""))
        ?? entries.find(([session]) => session !== browser.sessionId)
        ?? entries.at(-1);
      return chosen ? { id: chosen[1].id, session: chosen[0] } : undefined;
    };
    let current = pick();
    if (!current) {
      // Fallback: if Runtime was already enabled before our listeners attached (e.g. a caller enabled Runtime externally),
      // toggling disable->enable forces Chrome to re-emit Runtime.executionContextCreated for every live frame.
      for (const session of [browser.sessionId, ...tracker.attachedSessions]) {
        await browser.command("Runtime.disable", {}, session).catch(() => {});
        await browser.command("Runtime.enable", {}, session).catch(() => {});
      }
      if (tracker.pendingEnables.size > 0) await Promise.all([...tracker.pendingEnables]);
      current = pick();
    }
    assert.ok(current, `Missing child execution context: ${node.frameId}`);
    await followPageMotion(current.session);
    return { ...current, frameId: node.frameId };
  }
  /**
   * `as: "person"` runs the expression as if the person had just pressed inside the frame (transient user activation), the way
   * their click into a document precedes the caret it places. On the Linux runners' Chrome 158 a plugin frame's `focus()` without
   * one left focus where it was, so a selection placed by script alone never reached the page. Nothing else gets an activation.
   */
  async function evaluate<T = unknown>(expression: string, timeoutMs?: number, as?: "person"): Promise<T> {
    const current = await context();
    const result = await browser.command<{ result: { value: T }; exceptionDetails?: unknown }>("Runtime.evaluate", {
      expression, contextId: current.id, returnByValue: true, awaitPromise: true, ...(as === "person" ? { userGesture: true } : {}),
    }, current.session, timeoutMs);
    assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }
  async function waitFor(expression: string, timeoutMs = 10000): Promise<void> {
    const end = Date.now() + timeoutMs; let failure: unknown;
    while (Date.now() < end) {
      try { if (await evaluate(`Boolean(${expression})`)) return; } catch (error) { failure = error; }
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    const hostState = await browser.evaluate(`(()=>{${owner}const root=doc.querySelector('[data-work-surface='+${JSON.stringify(JSON.stringify(surface))}+']');return {surface:document.body.dataset.desktopSurface,root:root?{...root.dataset}:null,hidden:root?.hidden,parent:root?.parentElement?.className,text:root?.innerText?.slice(-400),frames:[...doc.querySelectorAll('iframe[data-plugin-frame]')].map(frame=>frame.dataset.pluginFrame)}})()`).catch(() => null);
    throw new Error(expression + " " + JSON.stringify(hostState), { cause: failure });
  }
  /**
   * Wait until the frame's client is connected. While the owner surface is "loading" (on CI up to a second after a reload),
   * the child may still be drawing its page or attaching listeners. The owner is
   * inert, so real input cannot reach it. A DOM read then measures 0, and a click dispatched with `evaluate` is silently
   * dropped, which puts every later toggle out of step. As the owner's own click waits (#150), the selection the frame was
   * opened with is delivered only when the mount settles.
   */
  async function clientReady(timeoutMs = 10000, target = selector): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    const settled = `(()=>{${owner}const frame=doc.querySelector(${JSON.stringify(selector)});return Boolean(frame)&&!frame.closest('[data-ui-client-state="loading"]');})()`;
    while (!await browser.evaluate<boolean>(settled)) {
      if (Date.now() >= deadline) throw new Error("Plugin frame surface is still loading its client: " + target);
      await new Promise(resolve => setTimeout(resolve, 40));
    }
  }
  // `at: "start"` takes the point 1px inside the target's left edge instead of its centre: in a text block that puts the caret before its
  // first character, where a centre click puts it after the text a short line ends with.
  async function withPoint<T>(target: string, consume: (position: {x:number; y:number}, landed: () => Promise<string | null>) => Promise<T>, at: "center" | "start" = "center", timeoutMs = 10000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    const remaining = () => Math.max(1, deadline - Date.now());
    // The page's own wait for a hittable target ends this much before the protocol call's, so its reason is reported.
    const pageMargin = 500;
    await waitFor(`document.querySelector(${JSON.stringify(target)})`, remaining());
    await clientReady(remaining(), target);
    const current = await context();
    // The DOM hit can be ready before Chromium routes input to the opaque child. Keep the receipt in a
    // temporary remote object, never on window; a previous move or another document cannot satisfy it.
    const receipt = await browser.command<{ result: { objectId?: string }; exceptionDetails?: unknown }>("Runtime.evaluate", {
      expression: `(() => {
        let expected = null, received = null, pressed = null, released = null, held = null;
        const describe = node => node?.outerHTML ? node.outerHTML.slice(0, 200) : 'nothing';
        const matches = target => [...document.querySelectorAll(${JSON.stringify(target)})].find(element => element.contains(target));
        const listener = event => {
          if (!expected || !event.isTrusted || event.pointerType !== 'mouse') return;
          const element = matches(event.target);
          if (event.type !== 'pointermove') {
            const receipt = {element, x:event.clientX, y:event.clientY, button:event.button, buttons:event.buttons};
            const {element: aimed} = received ?? {};
            if (event.type === 'pointerdown') {
              pressed = receipt;
              // The page can still move between the last look and the press. A press that reaches something else is held back whole.
              if (!element || aimed?.isConnected && element !== aimed) held = 'the press reached ' + describe(event.target);
            } else {
              released = receipt;
              // It can also move under the button: the target is still there, elsewhere, and the browser would send it no click.
              if (!held && pressed?.element?.isConnected && element !== pressed.element) {
                const box = pressed.element.getBoundingClientRect();
                if (event.clientX < box.left || event.clientX >= box.right || event.clientY < box.top || event.clientY >= box.bottom)
                  held = 'the target moved away under the press; the release reached ' + describe(event.target);
              }
            }
            hold(event);
            return;
          }
          if (event.buttons !== 0) return;
          // CSS coordinates can be fractional; the input event may round them to a pixel.
          if (element && Math.abs(event.clientX - expected.x) < 1 && Math.abs(event.clientY - expected.y) < 1)
            received = {element, x: expected.x, y: expected.y};
        };
        const hold = event => { if (held && event.isTrusted) { event.preventDefault(); event.stopImmediatePropagation(); } };
        const types = ['pointermove', 'pointerdown', 'pointerup'], rest = ['mousedown', 'mouseup', 'click'];
        // On the window, ahead of the page's own listeners.
        for (const type of types) window.addEventListener(type, listener, true);
        for (const type of rest) window.addEventListener(type, hold, true);
        const remove = () => { for (const type of types) window.removeEventListener(type, listener, true); for (const type of rest) window.removeEventListener(type, hold, true); };
        // Bound the listeners even if the protocol response carrying their object handle is lost.
        const expiry = setTimeout(remove, ${remaining()});
        return {
          arm(x, y) { expected = {x, y}; received = pressed = released = held = null; },
          arrived(x, y) {
            if (!received || received.x !== x || received.y !== y) return false;
            const element = received.element, box = element.getBoundingClientRect();
            return element.isConnected && !element.disabled && box.width > 0 && box.height > 0
              && x >= box.left && x < box.right && y >= box.top && y < box.bottom
              && [...document.querySelectorAll(${JSON.stringify(target)})].includes(element)
              && element.contains(document.elementFromPoint(x, y));
          },
          // Null once both reached the target; "held: …" for a press the page never got, which can be made again; anything else for good.
          landed(x, y) {
            if (held) return 'held: ' + held;
            const targetElement = received?.element?.isConnected ? received.element : pressed?.element;
            if (received && targetElement && [pressed, released].every(event => event && event.element === targetElement
              && event.button === 0 && Math.abs(event.x - x) < 1 && Math.abs(event.y - y) < 1)
              && pressed.buttons === 1 && released.buttons === 0) return null;
            if (!pressed || !released) return 'no ' + (pressed ? 'release' : 'press') + ' came';
            return pressed.element && !pressed.element.isConnected ? 'the target was drawn again under the press; the release reached ' + describe(released.element) : 'pointerdown/pointerup target mismatch';
          },
          dispose() { clearTimeout(expiry); remove(); expected = received = pressed = released = null; }
        };
      })()`, contextId: current.id, returnByValue: false,
    }, current.session, remaining());
    assert.equal(receipt.exceptionDetails, undefined, JSON.stringify(receipt.exceptionDetails));
    assert.ok(receipt.result.objectId, 'Missing child input receipt');
    const objectId = receipt.result.objectId;
    const callReceipt = async <R = boolean>(functionDeclaration: string, point: {x:number; y:number}) => {
      const result = await browser.command<{result:{value: R}; exceptionDetails?: unknown}>("Runtime.callFunctionOn", {
        objectId, functionDeclaration, arguments: [{value:point.x}, {value:point.y}], returnByValue:true,
      }, current.session, remaining());
      assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    let movedTo: {x:number; y:number} | undefined;
    const move = async (point: {x:number; y:number}, offset: {x:number; y:number}) => {
      await callReceipt('function(x,y){this.arm(x,y);}', point);
      const position = {x:offset.x + point.x, y:offset.y + point.y};
      if (movedTo?.x === position.x && movedTo?.y === position.y) {
        await browser.command("Input.dispatchMouseEvent", { type: "mouseMoved", x: Math.max(0, position.x - 1), y: Math.max(0, position.y - 1) }, browser.sessionId, remaining());
      }
      await browser.command("Input.dispatchMouseEvent", { type: "mouseMoved", ...position }, browser.sessionId, remaining());
      movedTo = position;
    };
    const failures: unknown[] = [];
    try {
      // Open the containing menu and hover the actual row before checking the final hit target.
      const hover = await evaluate<{ x: number; y: number } | null>(`(async()=>{
        const shown=()=>[...document.querySelectorAll(${JSON.stringify(target)})].find(node=>node.getClientRects().length);
        let element=shown()??document.querySelector(${JSON.stringify(target)});if(!element)return null;
        const menu=element.closest('details:not([open])');
        if(menu&&!menu.querySelector(':scope > summary')?.contains(element))menu.querySelector(':scope > summary')?.click();
        // An open record takes the whole plugin page and the list is the page behind it (36A-3): what is in the list is
        // reached by going back first, as a person does.
        const stage=element.closest('[data-expanded="true"]');
        if(stage&&!element.getClientRects().length&&!element.closest('.plugin-stage-workspace')){
          [...stage.querySelectorAll('.plugin-stage-back')].find(key=>key.getClientRects().length)?.click();
          // Going back may first save what is open, and the list may be drawn anew: the target is looked up again once it is there.
          for(const until=Date.now()+3000;Date.now()<until;await new Promise(resolve=>setTimeout(resolve,50))){
            const found=shown();if(found){element=found;break;}
          }
        }
        element.scrollIntoView({block:'center',behavior:'instant'});const box=element.getBoundingClientRect();
        return box.width&&box.height?{x:box.x+box.width/2,y:box.y+box.height/2}:null;
      })()`, remaining());
      if (hover) {
        const offset = await browser.evaluate<{ x: number; y: number }>(`(()=>{${owner}
          const box=doc.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(),outer=owner?(()=>{const r=owner.getBoundingClientRect();return{x:r.x+owner.clientLeft,y:r.y+owner.clientTop};})():{x:0,y:0};
          return{x:outer.x+box.x,y:outer.y+box.y};})()`);
        await move(hover, offset);
      }
      let covered: unknown;
      while (Date.now() < deadline) {
        // A control shown only while its row is hovered (pointer-events none until then) stays unhittable if the pointer is no longer on
        // the row, e.g. the side panel was still sliding in when it was hovered. The page answers within a second with where the target is
        // now, and the pointer is moved there again, as a person would; past the page's budget its reason is the failure.
        const found = await evaluate<{ x: number; y: number } | { miss: string; at: { x: number; y: number } | null }>(`(async()=>{const deadline=Date.now()+${Math.max(1, Math.min(1000, remaining() - pageMargin))};let last='Missing target',at=null;
          for(;;){const element=[...document.querySelectorAll(${JSON.stringify(target)})].find(node=>node.getClientRects().length);
            if(element){element.scrollIntoView({block:'center',behavior:'instant'});
              await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
              const box=element.getBoundingClientRect(),x=box.x+(${JSON.stringify(at)}==='start'?Math.min(1,box.width/2):box.width/2);
              const y=[box.y+box.height/2,box.top+8,box.bottom-8].find(y=>element.contains(document.elementFromPoint(x,y)));
              if(element.isConnected&&box.width&&box.height&&!element.disabled&&y!==undefined)return{x,y};
              at=box.width&&box.height?{x,y:box.y+box.height/2}:null;
              last=JSON.stringify({target:element.outerHTML,box:box.toJSON()});}
            else {at=null;const item=document.querySelector(${JSON.stringify(target)});last=JSON.stringify({target:${JSON.stringify(target)},hidden:item?.hidden,ancestors:item?[item,...(()=>{const a=[];let n=item.parentElement;while(n&&a.length<5){a.push(n);n=n.parentElement}return a})()].map(n=>({tag:n.tagName,class:n.className,hidden:n.hidden,display:getComputedStyle(n).display})):[]});}
            if(Date.now()>=deadline)return{miss:last,at};
            await new Promise(resolve=>setTimeout(resolve,40));
          }})()`, remaining());
        if ("miss" in found) {
          if (remaining() <= pageMargin) throw new Error("Target is hidden, disabled or covered: " + found.miss);
          if (found.at) {
            const offset = await browser.evaluate<{ x: number; y: number }>(`(()=>{${owner}
              const box=doc.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(),outer=owner?(()=>{const r=owner.getBoundingClientRect();return{x:r.x+owner.clientLeft,y:r.y+owner.clientTop};})():{x:0,y:0};
              return{x:outer.x+box.x,y:outer.y+box.y};})()`);
            await move(found.at, offset);
          }
          continue;
        }
        const point = found;
        const frame = await browser.evaluate<{ x: number; y: number; covered?: unknown }>(`(()=>{${owner}
          const frame=doc.querySelector(${JSON.stringify(selector)}), box=frame.getBoundingClientRect(), outer=owner?(()=>{const r=owner.getBoundingClientRect();return{x:r.x+owner.clientLeft,y:r.y+owner.clientTop,toJSON:()=>r.toJSON()};})():{x:0,y:0,toJSON:()=>({x:0,y:0})};
          const hit=doc.elementFromPoint(box.x+${point.x},box.y+${point.y});
          if(hit!==frame)return{covered:{target:${JSON.stringify(target)},point:${JSON.stringify(point)},frame:box.toJSON(),hit:hit?.outerHTML.slice(0,600),viewport:[doc.defaultView.innerWidth,doc.defaultView.innerHeight]}};
          const ownerHit=owner&&document.elementFromPoint(outer.x+box.x+${point.x},outer.y+box.y+${point.y});
          if(owner&&ownerHit!==owner)return{covered:{owner:outer.toJSON(),hit:ownerHit?.outerHTML.slice(0,600)}};
          return{x:outer.x+box.x,y:outer.y+box.y};})()`);
        if (Date.now() >= deadline) break;
        if (!frame.covered) {
          const position = {x:frame.x + point.x, y:frame.y + point.y};
          if (movedTo && movedTo.x === position.x && movedTo.y === position.y
            && await callReceipt('function(x,y){return this.arrived(x,y);}', point) && Date.now() < deadline) {
            // Consume the guarded point before cleanup yields to another layout. CDP dispatch itself is
            // not atomic with this guard; the trusted down/up receipt detects that remaining gap and holds such a press back.
            return await consume(position, () => callReceipt<string | null>('function(x,y){return this.landed(x,y);}', point));
          }
          await move(point, frame);
        }
        covered = frame.covered;
        // The child can be ready before its owner finishes a tab switch or resize. Never dispatch through an overlay.
        await new Promise(resolve => setTimeout(resolve, 40));
      }
      throw new Error("Input was not delivered to plugin frame: " + target + "; covered=" + JSON.stringify(covered) + inputDeliveryDetails(await inputDeliveryValues(browser)));
    } catch (error) {
      // Within the margin the budget is spent; the page's reason ("hidden, disabled or covered: …") stays as the cause.
      const failure = Date.now() >= deadline - pageMargin ? new Error(`Input was not delivered to plugin frame within ${timeoutMs}ms: ` + target + inputDeliveryDetails(await inputDeliveryValues(browser)), {cause:error}) : error;
      failures.push(failure);
      throw failure;
    } finally {
      // A destroyed context has already removed its listener. Attempt both cleanup steps without losing the input failure.
      const inputFailures = failures.length;
      const cleanup = async (method: string, params: Record<string, unknown>) => {
        try { await browser.command(method, params, current.session); }
        catch (error) { if (!/Cannot find context|Cannot find object|Could not find object|Session with given id not found|Target closed/.test(String(error))) failures.push(error); }
      };
      await cleanup("Runtime.callFunctionOn", {objectId, functionDeclaration:'function(){this.dispose();}'});
      await cleanup("Runtime.releaseObject", {objectId});
      if (failures.length > inputFailures) {
        if (failures.length === 1) throw failures[0];
        throw new AggregateError(failures, "Plugin frame operation failed", {cause: failures[0]});
      }
    }
  }
  // Public coordinates are only a snapshot; click keeps its receipt alive while consuming them.
  async function point(target: string, at: "center" | "start" = "center"): Promise<{ x: number; y: number }> {
    return withPoint(target, async position => position, at);
  }
  async function click(target: string, clickCount = 1, at: "center" | "start" = "center", timeoutMs = 10000): Promise<void> {
    for (let count = 1, attempt = 1; count <= clickCount; count++) {
      const missed = await withPoint(target, async (position, landed) => {
        const input = {...position, button: "left", clickCount: count};
        try { await browser.command("Input.dispatchMouseEvent", {type:"mousePressed", ...input}, browser.sessionId); }
        finally { await browser.command("Input.dispatchMouseEvent", {type:"mouseReleased", ...input}, browser.sessionId); }
        return landed();
      }, at, timeoutMs);
      if (missed === null) continue;
      // Only a press the page never got is made again; any other may already have done something there.
      if (!missed.startsWith("held: ") || attempt++ === PRESS_ATTEMPTS) throw new Error("Input was not delivered to plugin frame: " + target + "; " + missed);
      count--;
    }
  }
  async function command<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const current = await context();
    return browser.command<T>(method, method === "Runtime.evaluate" ? { ...params, contextId: current.id } : params, current.session);
  }
  async function setFiles(selector: string, files: readonly string[]): Promise<void> {
    const current = await context();
    const { result } = await browser.command<{ result: { objectId?: string } }>("Runtime.evaluate", {
      expression: `document.querySelector(${JSON.stringify(selector)})`, contextId: current.id, returnByValue: false,
    }, current.session);
    assert.ok(result.objectId, `Missing file input: ${selector}`);
    try { await browser.command("DOM.setFileInputFiles", { objectId: result.objectId, files }, current.session); }
    finally { await browser.command("Runtime.releaseObject", { objectId: result.objectId }, current.session); }
  }
  return { evaluate, waitFor, clientReady, click, point, setFiles, frameCommand: command, frameId: async () => (await context()).frameId };
}
