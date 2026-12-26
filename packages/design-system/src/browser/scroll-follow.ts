import type { FollowState as State, ScrollFollower as Follower } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { FOLLOW_COOLDOWN_MS, FOLLOW_INPUT_WINDOW_MS, FOLLOW_NEAR_PX, followDistance } from "../micro-rules.js";

/**
 * One owner for a growing conversation's scroll (specs/visual-ui-experience §scroll-ownership, VUX-26):
 * `window.molisFollow(scroller, { onChange })` keeps an explicit `following | detached` state on `data-follow`. The same
 * element always gets the same owner, so another script on the page (restoring a place) talks to the one that follows;
 * only the first caller's `onChange` is kept, a later caller's is not called.
 *
 * - Only the person changes it by scrolling: wheel or keys towards the start, a touch or scrollbar drag that leaves the
 *   end, or selecting text inside detach it; coming back to the end themselves follows again. A scroll the page made
 *   (a pin, a card re-rendering, content shrinking, the trip back to latest) is never read as theirs, also right after
 *   their own: the wheel, a finger and the keys say which way they go, so only a scrollbar is judged by where it took the view.
 * - The page says so in words: `toLatest()` after "new messages" or an explicit send (the one smooth scroll), `resume()`
 *   when a fresh conversation opens (the next pin lands), `restore(top)` when it puts back a saved place (judged by where
 *   that is), `release()` before it scrolls to something to look at.
 * - `pin()` puts the end in view at most once a frame, directly, outside the person's scroll and while no control is pressed.
 *   What waits for the person there and is taller than the view (`data-follow-head`) is shown from its head, not from its foot.
 * - While following, the browser's own scroll anchoring is off (the pin owns that shift); while detached it is on, so an
 *   image decoding or a block opening above keeps the paragraph being read where it is. One mechanism per shift.
 * - `dispose()` lets go of every listener, observer and frame, for a view that unmounts.
 */

const owners = new WeakMap<HTMLElement, Follower>();
const FOLLOWING = "following", DETACHED = "detached";

function molisFollow(scroller: HTMLElement, options: { onChange?: (state: State) => void } = {}): Follower {
  const known = owners.get(scroller);
  if (known) return known;
  let state: State = followDistance(scroller) <= FOLLOW_NEAR_PX ? FOLLOWING : DETACHED;
  let lastInput = -Infinity, lastBar = -Infinity, frame = 0, cooldownTimer = 0, pinPending = false, before = followDistance(scroller), top = scroller.scrollTop;
  let pressed: number | null = null, capturedOn: Element | null = null, holdingScrollbar = false;
  /** Where the last landing left the view. Anywhere else, the person or the focus they moved has gone on from there. */
  let landed = -1;
  scroller.dataset.follow = state;
  const clearTimers = () => {
    if (frame) { cancelAnimationFrame(frame); frame = 0; }
    if (cooldownTimer) { clearTimeout(cooldownTimer); cooldownTimer = 0; }
  };
  const set = (next: State) => {
    if (state === next) return;
    state = next;
    scroller.dataset.follow = next;
    if (next !== FOLLOWING) { pinPending = false; clearTimers(); }
    listenForWheel();
    options.onChange?.(next);
  };
  const input = () => { lastInput = performance.now(); };
  const leave = () => {
    // Leaving the tail abandons the previous gesture and any smooth trip back.
    lastInput = lastBar = -Infinity;
    if (state === FOLLOWING) scroller.scrollTo({ top: scroller.scrollTop, behavior: "instant" });
    set(DETACHED);
  };
  const listening = new AbortController(), signal = listening.signal, passive = { passive: true, signal };

  const wheel = (event: WheelEvent) => { if (event.deltaY < 0) leave(); else input(); };
  function listenForWheel() {
    scroller.removeEventListener("wheel", wheel);
    // Stop our trip before the browser applies the wheel. Detached readers keep compositor scrolling.
    scroller.addEventListener("wheel", wheel, { passive: state === DETACHED, signal });
  }
  listenForWheel();
  let finger: number | undefined;
  scroller.addEventListener("touchstart", event => { finger = event.touches[0]?.clientY; }, passive);
  scroller.addEventListener("touchmove", event => {
    const y = event.touches[0]?.clientY;
    if (finger !== undefined && y !== undefined && y > finger) leave(); else input();
    finger = y;
  }, passive);
  // Keep the pressed target still until the browser can deliver its click. Only a scrollbar press owns the scroll itself.
  scroller.addEventListener("pointerdown", event => {
    if (event.button !== 0 || pressed !== null) return;
    pressed = event.pointerId; holdingScrollbar = event.target === scroller;
    if (holdingScrollbar) { input(); lastBar = lastInput; }
    else if (event.target instanceof Element && typeof event.target.setPointerCapture === "function") {
      try { event.target.setPointerCapture(event.pointerId); capturedOn = event.target; } catch { capturedOn = null; }
    }
  }, { capture: true, signal });
  const releaseHold = () => {
    const id = pressed, target = capturedOn;
    if (holdingScrollbar) lastBar = performance.now();
    pressed = null; capturedOn = null; holdingScrollbar = false;
    if (id !== null && target && typeof target.releasePointerCapture === "function") {
      try { if (target.hasPointerCapture?.(id)) target.releasePointerCapture(id); } catch { /* already released */ }
    }
    if (pinPending) { pinPending = false; follower.pin(); }
  };
  for (const event of ["pointerup", "pointercancel", "lostpointercapture"] as const) {
    addEventListener(event, pointer => { if (pointer.pointerId === pressed) releaseHold(); }, { capture: true, signal });
  }
  addEventListener("pointermove", pointer => {
    if (pressed !== null && pointer.pointerId === pressed && (pointer.buttons & 1) === 0) releaseHold();
  }, { capture: true, signal });
  // Focus moving between controls after pointerdown is not the window losing focus.
  addEventListener("blur", releaseHold, { signal });
  document.addEventListener("visibilitychange", () => { if (document.hidden) releaseHold(); }, { signal });
  scroller.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || (event.target instanceof HTMLElement &&
      (event.target.isContentEditable || event.target.closest("input, textarea, select, [role=textbox]")))) return;
    if (["PageUp", "ArrowUp", "Home"].includes(event.key) || (event.key === " " && event.shiftKey)) leave();
    else if (["PageDown", "ArrowDown", "End", " "].includes(event.key)) input();
  }, { signal });
  document.addEventListener("selectionchange", () => {
    const selection = getSelection();
    if (selection && !selection.isCollapsed && selection.anchorNode && scroller.contains(selection.anchorNode)) leave();
  }, { signal });
  /** Where the newest line is brought: the end, or the head of what waits there when the end would show only its foot. */
  const landing = () => {
    const end = scroller.scrollHeight - scroller.clientHeight;
    const head = [...scroller.querySelectorAll("[data-follow-head]")].find(one => one.getClientRects().length > 0);
    return head ? Math.min(end, Math.floor(scroller.scrollTop + head.getBoundingClientRect().top - scroller.getBoundingClientRect().top)) : end;
  };
  // Under the person's input, reaching the end follows and dragging the scrollbar away from it detaches (the wheel, a finger and
  // the keys have said so themselves, `leave`); moving towards the end, as on the way back to latest, changes nothing until it
  // gets there. Away means upwards: content growing while the person scrolls down also leaves the end further away. Content that
  // folds and grows again before this is told does both, and with a wheel turned down a moment ago that is not them leaving.
  scroller.addEventListener("scroll", () => {
    const now = performance.now(), distance = followDistance(scroller), theirs = holdingScrollbar || now - lastInput <= FOLLOW_INPUT_WINDOW_MS;
    if (theirs && landing() - scroller.scrollTop <= FOLLOW_NEAR_PX) set(FOLLOWING);
    else if ((holdingScrollbar || now - lastBar <= FOLLOW_INPUT_WINDOW_MS) && distance > before + 1 && scroller.scrollTop < top) set(DETACHED);
    before = distance; top = scroller.scrollTop;
  }, passive);

  const follower: Follower = {
    get state() { return state; },
    pin() {
      if (state !== FOLLOWING || frame) {
        return;
      }
      if (pressed !== null) {
        pinPending = true;
        return;
      }
      const cooldown = FOLLOW_COOLDOWN_MS - (performance.now() - lastInput);
      if (cooldown > 0) {
        if (!cooldownTimer) {
          cooldownTimer = window.setTimeout(() => { cooldownTimer = 0; follower.pin(); }, Math.ceil(cooldown));
        }
        return;
      }
      if (cooldownTimer) { clearTimeout(cooldownTimer); cooldownTimer = 0; }
      const instant = () => matchMedia("(prefers-reduced-motion: reduce)").matches
        || document.documentElement.hasAttribute("data-craft-still")
        || Boolean(navigator.webdriver);
      const land = () => {
        frame = 0;
        if (state !== FOLLOWING) {
          return;
        }
        if (pressed !== null) {
          pinPending = true;
          return;
        }
        const wait = FOLLOW_COOLDOWN_MS - (performance.now() - lastInput);
        if (wait > 0) {
          if (!cooldownTimer) {
            cooldownTimer = window.setTimeout(() => { cooldownTimer = 0; follower.pin(); }, Math.ceil(wait));
          }
          return;
        }
        const to = landing(), gap = to - scroller.scrollTop;
        // Past the head, the person is reading on down to the foot. Still where it landed, it is something above that has gone.
        if (gap < 0 && scroller.scrollTop !== landed) return;
        if (gap <= 2 || gap > 420 || instant()) {
          scroller.scrollTop = to;
          landed = scroller.scrollTop;
          return;
        }
        scroller.scrollTop += Math.min(gap, Math.max(2, Math.ceil(gap * 0.32)));
        landed = scroller.scrollTop;
        if (landing() - scroller.scrollTop > 1) {
          frame = requestAnimationFrame(land);
        }
      };
      frame = requestAnimationFrame(land);
    },
    toLatest() {
      const still = matchMedia("(prefers-reduced-motion: reduce)").matches
        || document.documentElement.hasAttribute("data-craft-still")
        || Boolean(navigator.webdriver);
      const animate = state === DETACHED && !still;
      follower.resume();
      landed = landing();
      scroller.scrollTo({ top: landed, behavior: animate ? "smooth" : "instant" });
    },
    resume() { lastInput = lastBar = -Infinity; set(FOLLOWING); },
    restore(place) {
      lastInput = lastBar = -Infinity;
      scroller.scrollTop = place;
      before = followDistance(scroller); top = scroller.scrollTop;
      set(before <= FOLLOW_NEAR_PX ? FOLLOWING : DETACHED);
    },
    release: leave,
    dispose() {
      listening.abort(); resizing.disconnect(); pinPending = false; clearTimers();
      owners.delete(scroller); delete scroller.dataset.follow;
    },
  };
  // The input growing or the window changing size moves the end; following, the last line stays in view.
  const resizing = new ResizeObserver(() => follower.pin());
  resizing.observe(scroller);
  owners.set(scroller, follower);
  return follower;
}

window.molisFollow ??= molisFollow;
