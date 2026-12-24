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
