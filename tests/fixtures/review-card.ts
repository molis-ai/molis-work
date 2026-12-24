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
 * `cardStands`, and then on until the press on `control`: a page can still stall between the two, and then asking again is right. Gives, for after
 * the press, whether it did, and what else was seen of the card: that is no excuse, it says where to look.
 */
export async function cardStandsUntilPressed(browser: { evaluate<T = unknown>(expression: string): Promise<T> }, control: string): Promise<() => Promise<{ stalled: boolean; saw: string }>> {
  await browser.evaluate(`void (() => {
    const control = ${JSON.stringify(control)}, saw = [], boxOf = card => { const { x, y, width, height } = card.getBoundingClientRect(); return [x, y, width, height].join(); };
    let drawn = performance.now(), stalledAt = -Infinity, downAt = null, card = null, box = "";
    delete window.cardPress;
    const say = what => saw.push(Math.round(performance.now()) + " ms: " + what);
    const words = new MutationObserver(records => say("written again in " + records[0].target.nodeName + "." + (records[0].target.className ?? "")));
    // The Host looks every 100 ms and gives up a card it could not look at for 500 ms (framed-area.ts), so no shorter stall than this is one to it.
    const look = () => {
      const now = performance.now(), found = document.querySelector(control)?.closest("[data-agent-review-item]") ?? null, at = found ? boxOf(found) : "";
      if (now - drawn > 400) { stalledAt = now; say("stalled for " + Math.round(now - drawn) + " ms"); }
      if (found !== card) { say(!found ? "no card" : card ? "another card in its place" : "the card"); words.disconnect(); if (found) words.observe(found.closest("[data-host-review-slot]") ?? found, { subtree: true, childList: true, characterData: true }); }
      else if (at !== box) say("moved to " + at);
      drawn = now; card = found; box = at;
    };
    const press = event => {
      if (!event.target.closest?.(control)) return;
      look(); say(event.type);
      if (event.type === "pointerdown") { downAt = performance.now(); return; }
      for (const over of document.querySelectorAll(":is([data-toast], [data-molis-host-toast]).is-visible")) say("shown too: " + over.className + " at " + boxOf(over));
      // A card counts again once it has been there for half a second after the stall; the look that starts it can come 100 ms late.
      window.cardPress = { stalled: stalledAt > (downAt ?? performance.now()) - 600, saw: saw.join("; ") };
      words.disconnect(); for (const type of ["pointerdown", "click"]) window.removeEventListener(type, press, true);
    };
    for (const type of ["pointerdown", "click"]) window.addEventListener(type, press, true);
    const go = () => { if (!window.cardPress) { look(); requestAnimationFrame(go); } };
    go();
  })()`);
  await cardStands(browser, control);
  return async () => {
    const press = await browser.evaluate<{ stalled: boolean; saw: string } | null>("window.cardPress ?? null");
    if (!press) throw new Error("The press never reached " + control);
    return press;
  };
}
