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
 */
export function armPress(selector: string, box: PressBox): string {
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  return `(() => {
    const describe = ${DESCRIBE};
    globalThis.__testKitPress?.stop(); delete globalThis.__testKitPress;
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) return 'the target is gone';
    const now = element.getBoundingClientRect();
    if ([now.x - ${box.x}, now.y - ${box.y}, now.width - ${box.width}, now.height - ${box.height}].some(delta => Math.abs(delta) > 0.5))
      return 'the target moved from ' + ${JSON.stringify([box.x, box.y, box.width, box.height].map(Math.round).join(","))} + ' to ' + [now.x, now.y, now.width, now.height].map(Math.round).join(',');
    const hit = document.elementFromPoint(${x}, ${y});
    if (!element.contains(hit)) return 'at (' + ${Math.round(x)} + ', ' + ${Math.round(y)} + ') is ' + describe(hit);
    const probe = { landed: undefined };
    const record = event => { if (event.isTrusted && probe.landed === undefined) probe.landed = element.contains(event.target) || event.target.closest?.(${JSON.stringify(selector)}) ? null : describe(event.target); };
    document.addEventListener('pointerdown', record, true);
    globalThis.__testKitPress = { probe, stop: () => document.removeEventListener('pointerdown', record, true) };
    return null;
  })()`;
}

/**
 * A page expression run after the press: null when the press reached the target (or went into a frame inside it, or the page it
 * opened replaced this one), otherwise the element it reached instead. A press on the wrong element has already acted, so the caller
 * fails here, naming that element, rather than letting a later wait time out.
 */
export const pressLanding = `(() => { const press = globalThis.__testKitPress; delete globalThis.__testKitPress; press?.stop();
  return press?.probe.landed ?? null; })()`;

/** How many times a target that is not where it was measured is measured again before the click fails, naming what is there. */
export const PRESS_ATTEMPTS = 5;
