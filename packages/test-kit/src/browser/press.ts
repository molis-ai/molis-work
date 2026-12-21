/** A measured element box in the page's viewport coordinates. */
export interface PressBox { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

const DESCRIBE = `node => node ? node.tagName.toLowerCase() + (node.id ? '#' + node.id : '')
  + (typeof node.className === 'string' && node.className.trim() ? '.' + node.className.trim().split(/\\s+/).slice(0, 3).join('.') : '')
  + ' ' + node.outerHTML.slice(0, 200) : 'nothing'`;

/**
 * A page expression run right before a real press at the centre of `box`. The page can still move between measuring and pressing
 * (a line shown above the target, a row sliding in, a layout settling after a viewport change), so it checks the target is still
 * where it was measured and is what is under the point. It returns null when it is, with a recorder armed for `pressLanding`;
 * otherwise what is wrong, naming what is there instead, so the caller measures again.
 *
 * The page can move even after this check, before the press arrives (a reply ending shrinks the composer and the conversation above
 * it drops 65px: WLN-32 on a loaded runner). A press that reaches another element is held back whole, its pointer and mouse events
 * and its click alike, on the window's capture: the page's own listeners never see it (only one the page put there first would),
 * focus stays where it was, and the caller measures again.
 *
 * It can also move between the press and its release (the same reply ending while the button is held: WLN-32 again). The browser
 * then sends the click to what the press and the release have in common, not to the target, so the press did nothing there. When the
 * target is still in the page, has moved from where it was measured, and the release reached something outside it, the rest of the
 * press is held back too and the caller measures again. A release elsewhere over a target that stayed put (a popover opened on the
 * press, say) is left as it is: that target may have acted on the press.
 */
export function armPress(selector: string, box: PressBox): string {
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  return `(() => {
    const describe = ${DESCRIBE};
    globalThis.__testKitPress?.stop(); delete globalThis.__testKitPress;
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) return 'the target is gone';
    const now = element.getBoundingClientRect();
    // Only the centre counts: a target settling its own size about the same centre (a scale-in) is pressed at the same point.
    if (Math.abs(now.x + now.width / 2 - ${x}) > 0.5 || Math.abs(now.y + now.height / 2 - ${y}) > 0.5)
      return 'the target moved from ' + ${JSON.stringify([box.x, box.y, box.width, box.height].map(Math.round).join(","))} + ' to ' + [now.x, now.y, now.width, now.height].map(Math.round).join(',');
    const hit = document.elementFromPoint(${x}, ${y});
    if (!element.contains(hit)) return 'at (' + ${Math.round(x)} + ', ' + ${Math.round(y)} + ') is ' + describe(hit);
    const probe = { landed: undefined };
    const hold = event => { if (event.isTrusted && probe.landed) { event.preventDefault(); event.stopImmediatePropagation(); } };
    const record = event => { if (event.isTrusted && probe.landed === undefined) probe.landed = element.contains(event.target)
      // The target re-rendered between the check and the press: what replaced it counts, another element matching the selector does not.
      || (!element.isConnected && event.target.closest?.(${JSON.stringify(selector)})) ? null : describe(event.target); hold(event); };
    const release = event => {
      if (!event.isTrusted || probe.landed !== null || !element.isConnected || element.contains(event.target)) return;
      const end = element.getBoundingClientRect();
      if (Math.abs(end.x + end.width / 2 - ${x}) > 0.5 || Math.abs(end.y + end.height / 2 - ${y}) > 0.5)
        probe.landed = describe(event.target) + ' (the release: the target had moved to ' + [end.x, end.y, end.width, end.height].map(Math.round).join(',') + ')';
    };
    // Ahead of the page's capture listeners on the document (a menu that closes on a press outside it). A held pointerdown sends no
    // mousedown, so nothing takes focus; the rest of the press is held as it comes.
    const rest = ['mousedown', 'pointerup', 'mouseup', 'click'];
    window.addEventListener('pointerdown', record, true);
    window.addEventListener('pointerup', release, true);
    for (const type of rest) window.addEventListener(type, hold, true);
    globalThis.__testKitPress = { probe, stop: () => { window.removeEventListener('pointerdown', record, true); window.removeEventListener('pointerup', release, true);
      for (const type of rest) window.removeEventListener(type, hold, true); } };
    return null;
  })()`;
}

/**
 * A page expression run after the press: null when the press reached the target (or went into a frame inside it, or the page it
 * opened replaced this one), otherwise the element it reached instead, where it was held back. The caller measures again, and names
 * that element when the last try still misses, rather than letting a later wait time out.
 */
export const pressLanding = `(() => { const press = globalThis.__testKitPress; delete globalThis.__testKitPress; press?.stop();
  return press?.probe.landed ?? null; })()`;

/**
 * True when reading the press recorder failed because the press opened another page (the page's context is gone): nothing was
 * recorded there, as for a press into a frame. Any other failure is real.
 */
export function pressReadLost(error: unknown): boolean {
  return /Execution context was destroyed|Cannot find (default execution )?context|Inspected target navigated or closed|Session with given id not found/i
    .test(error instanceof Error ? error.message : String(error));
}

/** How many times a target that is not where it was measured, or a press held back elsewhere, is measured again before the click fails, naming what is there. */
export const PRESS_ATTEMPTS = 5;
