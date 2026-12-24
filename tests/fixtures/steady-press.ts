/**
 * A mouse press that a framed area's steady time must refuse, made provably inside that time.
 *
 * The steady time is `FRAMED_AREA_STEADY_MS` (500 ms) in `apps/workbench/src/browser/plugin-frame/framed-area.ts`. An area that was
 * just shown or just moved does not act on a press until it has held still that long. The guard times a press from its pointerdown as
 * the browser stamped it (the moment the person pressed), never from when the press reaches the page: on a busy machine a person's
 * press can arrive late, and the guard still judges it by when it was made.
 *
 * So this helper stamps the press itself. It watches the area, and once it has seen it appear or move it presses the control with a
 * pointerdown stamped within `LEAD_MS` of that moment (and never later than the moment it was seen), whenever the press then reaches
 * the page. How slow the runner is changes when the press arrives, not when it was made, so the press is inside the steady time on
 * any runner. (An earlier version raced the clock instead, pressing as fast as it could and checking afterwards; on a loaded CI
 * runner the round trips to the browser took longer than the steady time and it gave up: ASC-68 C3-4 in the merge queue on 11-24
 * and on four PRs on 12-10.)
 *
 * Read back from the page: the pointerdown landed on the control with the stamp asked for. A press that reached something else (the
 * area moved again before it arrived) is released away from every area, so nothing is pressed, and the scene is set again.
 */

interface Page {
  readonly sessionId?: string;
  command<T = unknown>(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<T>;
  evaluate<T = unknown>(expression: string): Promise<T>;
}

/**
 * The framed area's steady time, `FRAMED_AREA_STEADY_MS` in `apps/workbench/src/browser/plugin-frame/framed-area.ts` (a browser module
 * the browser tests cannot import; `tests/plugin-frame-browser-diagnostics.test.ts` checks these numbers agree). Waits in tests that hinge on
 * it are worked out from this one number.
 */
export const STEADY_MS = 500;
/**
 * The framed area's floor, `FRAMED_AREA_BODY_LEAST` in the same module: below it a scrolling part of the area shows less than this
 * (or less than all it holds) and the area is cramped. Tests work out the heights around the floor from this and what they measure.
 */
export const BODY_LEAST = 80;
/** How often the platform looks at a card that stands there, and how long without a look starts the steady time again (`plugin-frame/card-cover.ts`). */
export const LOOK_MS = 100, UNSEEN_MS = 500;
/** How soon after the area was seen to appear or move the press is stamped: well inside the steady time. */
const LEAD_MS = STEADY_MS * 0.1;
/** The most the pointerdown's stamp may be from the one asked for (the page's clock and the browser's differ by rounding only). */
const STAMP_SLACK_MS = 20;
/** A point away from every framed area, where a release clicks nothing. */
const AWAY = { x: 1, y: 1 };

/** In the page: note, for each surface matching `surface`, the last moment it moved or was shown (measured every frame). */
const watch = (surface: string) => `(() => {
  window.__steadyPress?.stop();
  const moved = new WeakMap(), boxes = new WeakMap();
  let frame = 0;
  const box = element => { const r = element.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; };
  const same = (a, b) => Boolean(a && b) && a.every((value, index) => Math.abs(value - b[index]) < .5);
  // What is there already is the starting place, not a move; an area that appears later moved when it is first seen. The guard
  // measures the same box every frame and restarts its steady time in the same frame.
  for (const element of document.querySelectorAll(${JSON.stringify(surface)})) boxes.set(element, box(element));
  const look = () => {
    for (const element of document.querySelectorAll(${JSON.stringify(surface)})) {
      const now = box(element);
      if (!same(now, boxes.get(element))) { boxes.set(element, now); moved.set(element, performance.now()); }
    }
    frame = requestAnimationFrame(look);
  };
  look();
  window.__steadyPress = { moved, control: null, pressAt: null, stop() { cancelAnimationFrame(frame); } };
  if (!window.__steadyPressListening) {
    window.__steadyPressListening = true;
    addEventListener("pointerdown", event => {
      const state = window.__steadyPress;
      if (event.isTrusted && state?.control?.contains(event.target) && state.pressAt === null) state.pressAt = event.timeStamp;
    }, true);
  }
})()`;

/**
 * In the page: once a surface this attempt saw appear or move holds the control, the control's centre and the press's stamp: `LEAD_MS`
 * after that move, or now if that is sooner (a stamp is never in the future), in ms since the epoch as the browser's input takes it.
 */
const movedControl = (surface: string, locate: string) => `new Promise(resolve => {
  const look = () => {
    const control = (${locate}), area = control?.closest(${JSON.stringify(surface)}), moved = area && window.__steadyPress.moved.get(area);
    if (control && moved !== undefined) {
      const at = Math.min(performance.now(), moved + ${LEAD_MS});
      window.__steadyPress.control = control;
      window.__steadyPress.stop();
      const box = control.getBoundingClientRect();
      resolve({ x: box.x + box.width / 2, y: box.y + box.height / 2, at, epoch: performance.timeOrigin + at });
    } else requestAnimationFrame(look);
  };
  look();
})`;

/** In the page: when the pointerdown on the control was stamped (null when the press reached something else). */
const pressedAt = `window.__steadyPress.pressAt`;

/**
 * Sets `scene` (shows or moves the area) and presses the control `locate` finds in it, stamped within `LEAD_MS` of the area appearing
 * or moving there. `locate` is a page expression for the control element; `surface` selects the area surfaces (the element the
 * guard measures and marks `data-unready`). `scene` is told the attempt (from 0), so a move can go somewhere new each time; `reset`
 * undoes a scene before the next attempt, which is made only when the press reached something other than the control.
 */
export async function pressWhileSettling(page: Page, options: {
  surface: string; locate: string; scene: (attempt: number) => Promise<void>; reset?: () => Promise<void>; attempts?: number;
}): Promise<void> {
  const attempts = options.attempts ?? 5;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await page.evaluate(watch(options.surface));
    // Observe before the scene starts so its CDP round trips cannot hide the move.
    const [press] = await Promise.all([
      page.evaluate<{ x: number; y: number; at: number; epoch: number }>(movedControl(options.surface, options.locate)),
      options.scene(attempt),
    ]);
    const point = { x: press.x, y: press.y };
    // CDP takes the stamp in seconds since the epoch; the page reads it back as its own clock.
    await page.command("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1, timestamp: press.epoch / 1000 }, page.sessionId);
    const at = await page.evaluate<number | null>(pressedAt);
    await page.command("Input.dispatchMouseEvent", { type: "mouseReleased", ...(at === null ? AWAY : point), button: "left", clickCount: 1 }, page.sessionId);
    if (at !== null) {
      if (Math.abs(at - press.at) > STAMP_SLACK_MS) throw new Error(`the browser stamped the press at ${at.toFixed(1)} ms, not at ${press.at.toFixed(1)} ms as asked: the press cannot be placed inside the steady time`);
      return;
    }
    await options.reset?.();
  }
  throw new Error(`in ${attempts} tries the press never reached the control: the area kept moving between being seen and being pressed`);
}
