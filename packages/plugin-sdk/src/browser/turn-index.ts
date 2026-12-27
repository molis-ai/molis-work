/// <reference lib="dom" />
/// <reference lib="dom.iterable" />

type TurnIndex = {
  label: string;
  name: (n: number, round: HTMLElement) => string;
  round: string;
  prompt: string;
  reply: string;
  go: (top: number) => void;
};

/** Keep the index outside the log, so a jump never adds content to a conversation or changes its scroll height. */
export function mountTurnIndex(thread: HTMLElement, options: TurnIndex): () => void {
  const doc = thread.ownerDocument, index = doc.createElement("nav"), marks = doc.createElement("div"), preview = doc.createElement("div");
  const prompt = doc.createElement("strong"), answer = doc.createElement("span");
  index.className = "mw-turn-index"; index.setAttribute("aria-label", options.label);
  marks.className = "mw-turn-index__marks"; preview.className = "mw-turn-index__preview";
  preview.setAttribute("aria-hidden", "true"); preview.append(prompt, answer);
  index.hidden = preview.hidden = true;
  index.append(marks, preview); thread.after(index);
  let rounds: HTMLElement[] = [], buttons: HTMLButtonElement[] = [], current = -1, checking = -1, frame = 0;
  let chosen: { at: number; top: number } | undefined;
  const highlight = (at: number) => {
    for (let i = Math.max(at - 4, 0); i < Math.min(at + 5, buttons.length); i++) {
      buttons[i]!.style.setProperty("--distance", String(Math.abs(at - i)));
    }
  };
  const mark = (at: number) => {
    const prior = checking < 0 ? current : checking;
    for (let i = Math.max(prior - 4, 0); i < Math.min(prior + 5, buttons.length); i++) buttons[i]!.style.removeProperty("--distance");
    highlight(at);
  };
  const read = () => {
    const round = rounds[checking];
    if (!round) return;
    prompt.textContent = round.querySelector(options.prompt)?.textContent || options.name(checking + 1, round);
    // A superseded claim must not reappear as a preview, even after somebody expands the original.
    const reply = round.querySelector(options.reply);
    const lines = reply && !reply.querySelector("[data-reading-original]")
      ? reply.querySelectorAll("p, h1, h2, h3, h4, h5, h6, li:not(:has(p, li))") : [];
    answer.textContent = Array.from(lines, line => line.textContent).join(" ");
  };
  // Only the round being previewed can change the two lines, e.g. when its final receipt arrives.
  const update = new MutationObserver(read);
  const hide = () => {
    if (checking < 0) return;
    update.disconnect();
    mark(current); checking = -1; preview.hidden = true;
    prompt.textContent = answer.textContent = "";
  };
  const show = (at: number) => {
    update.disconnect();
    mark(at); checking = at;
    read();
    update.observe(rounds[at]!, { childList: true, characterData: true, subtree: true });
    preview.hidden = false;
  };
  const activate = (at: number) => {
    const before = buttons[current], next = buttons[at]!;
    const visible = marks.contains(doc.activeElement) ? doc.activeElement as HTMLElement : next;
    if (at !== current || visible.offsetTop < marks.scrollTop || visible.offsetTop + visible.offsetHeight > marks.scrollTop + marks.clientHeight) {
      marks.scrollTop = visible.offsetTop - (marks.clientHeight - visible.offsetHeight) / 2;
    }
    if (at === current) return;
    if (before) { before.tabIndex = -1; before.removeAttribute("aria-current"); }
    if (checking < 0) mark(at);
    current = at; next.tabIndex = 0; next.setAttribute("aria-current", "location");
  };
  const measure = () => {
    frame = 0;
    const height = thread.clientHeight;
    index.hidden = rounds.length < 2 || !height;
    if (index.hidden) { hide(); return; }
    index.style.top = thread.offsetTop + height / 2 + "px";
    index.style.setProperty("--index-room", Math.max(0, thread.clientWidth - 70) + "px");
    marks.style.maxHeight = Math.max(44, Math.min(240, height * .6)) + "px";
    // A short turn can share the reading line with the next one. Keep a jump until scrolling resumes.
    if (chosen && chosen.top === thread.scrollTop) { activate(chosen.at); return; }
    chosen = undefined;
    if (thread.scrollTop <= 0 && thread.scrollHeight > height) { activate(0); return; }
    const line = thread.getBoundingClientRect().top + height * .18;
    let lo = 0, hi = rounds.length;
    if (thread.scrollHeight - height - thread.scrollTop <= 2) lo = hi - 1;
    while (hi - lo > 1) {
      const mid = (hi + lo) >> 1;
      if (rounds[mid]!.getBoundingClientRect().top <= line) lo = mid;
      else hi = mid;
    }
    activate(lo);
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
  const button = (round: HTMLElement, at: number) => {
    const tick = doc.createElement("button");
    tick.type = "button"; tick.tabIndex = -1; tick.setAttribute("aria-label", options.name(at + 1, round));
    tick.addEventListener("pointerenter", event => { if (event.pointerType !== "touch") show(at); });
    tick.addEventListener("focus", () => show(at));
    tick.addEventListener("keydown", event => {
      if (event.key === "Escape") { hide(); event.stopPropagation(); return; }
      const dest = { ArrowUp: at - 1, ArrowDown: at + 1, Home: 0, End: buttons.length - 1 }[event.key];
      if (dest === undefined) return;
      event.preventDefault();
      const target = buttons[dest];
      if (!target) return;
      marks.scrollTop = target.offsetTop - (marks.clientHeight - target.offsetHeight) / 2;
      target.focus({ preventScroll: true });
    });
    tick.addEventListener("click", () => {
      if (round.parentElement !== thread) return;
      hide();
      options.go(thread.scrollTop + round.getBoundingClientRect().top - thread.getBoundingClientRect().top);
      round.tabIndex = -1; round.focus({ preventScroll: true });
      chosen = { at, top: thread.scrollTop };
      schedule();
    });
    return tick;
  };
  const size = new ResizeObserver(schedule);
  const refresh = () => {
    const items = Array.from(thread.querySelectorAll<HTMLElement>(options.round));
    if (items.length === rounds.length && items.every((item, i) => item === rounds[i])) return;
    const focused = rounds[buttons.findIndex(tick => tick === doc.activeElement)];
    hide(); current = -1; chosen = undefined; rounds = items;
    buttons = items.map(button); marks.replaceChildren(...buttons);
    if (focused && items.length > 1) buttons[items.indexOf(focused)]?.focus({ preventScroll: true });
    size.disconnect(); size.observe(thread);
    for (const item of items) size.observe(item);
    schedule();
  };
  const changes = new MutationObserver(refresh);
  changes.observe(thread, { childList: true });
  marks.addEventListener("pointerleave", hide);
  marks.addEventListener("focusout", hide);
  const scroll = () => { hide(); schedule(); };
  thread.addEventListener("scroll", scroll, { passive: true });
  refresh();
  return () => {
    changes.disconnect(); update.disconnect(); size.disconnect(); cancelAnimationFrame(frame);
    thread.removeEventListener("scroll", scroll); index.remove();
  };
}
