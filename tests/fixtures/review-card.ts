/**
 * Until the review card `control` stands in has been there for as long as one press takes to count (S-47): the same card, in one place, with the same
 * words, and the page drawing all the while. A page that stalled looked at nothing, and the card is asked about again, as it should be.
 */
export const cardStands = (browser: { evaluate<T = unknown>(expression: string): Promise<T> }, control: string): Promise<unknown> => browser.evaluate(`new Promise(resolve => {
  let since = 0, last = "", card = null, drawn = 0;
  const look = () => {
    const now = performance.now(), found = document.querySelector(${JSON.stringify(control)})?.closest("[data-agent-review-item]") ?? null, box = found?.getBoundingClientRect(), seen = box ? [box.x, box.y, box.width, box.height, found.innerText].join() : "";
    if (!seen || found !== card || seen !== last || now - drawn > 200) { since = now; card = found; last = seen; }
    drawn = now;
    if (now - since > 900) resolve(true); else requestAnimationFrame(look);
  };
  look();
})`);

/**
 * `cardStands`, and then on until the press on `control`: a page can stall, or draw the card anew, after it was seen to stand and before the press
 * arrives, and then asking again is right. Gives, for after the press, whether the card had stood without a break when it was pressed.
 */
export async function cardStandsUntilPressed(browser: { evaluate<T = unknown>(expression: string): Promise<T> }, control: string): Promise<() => Promise<boolean>> {
  await browser.evaluate(`void (() => {
    const control = ${JSON.stringify(control)}; let since = 0, last = "", card = null, drawn = 0, pressed = false;
    window.cardStoodAtPress = false;
    const words = new MutationObserver(() => { since = performance.now(); });
    const look = () => {
      const now = performance.now(), found = document.querySelector(control)?.closest("[data-agent-review-item]") ?? null, box = found?.getBoundingClientRect(), seen = box ? [box.x, box.y, box.width, box.height].join() : "";
      if (words.takeRecords().length || !seen || found !== card || seen !== last || now - drawn > 200) since = now;
      if (found !== card) { words.disconnect(); if (found) words.observe(found, { subtree: true, childList: true, characterData: true }); }
      card = found; last = seen; drawn = now;
      return now - since > 500;
    };
    const press = event => { if (event.target.closest?.(control)) { pressed = true; window.cardStoodAtPress = look(); words.disconnect(); window.removeEventListener("click", press, true); } };
    window.addEventListener("click", press, true);
    const go = () => { if (!pressed) { look(); requestAnimationFrame(go); } };
    go();
  })()`);
  await cardStands(browser, control);
  return () => browser.evaluate<boolean>("window.cardStoodAtPress");
}
