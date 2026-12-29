(() => {
  document.addEventListener("click", (event) => {
    const copy = (event.target as HTMLElement).closest<HTMLElement>("[data-catalog-copy]");
    if (copy) window.molisCopy?.(copy, () => (copy.dataset.catalogCopy === "ok" ? "Molis Work" : Promise.reject(new Error("refused"))));
  });
  const elapsed = document.querySelector<HTMLElement>("[data-catalog-elapsed]");
  let seconds = 0;
  const paintElapsed = () => {
    if (elapsed)
      elapsed.textContent =
        seconds < 60
          ? globalThis.t.text("workbench.catalog-board.core.elapsed-sec", { seconds })
          : globalThis.t.text("workbench.catalog-board.core.elapsed-min-sec", { minutes: Math.floor(seconds / 60), seconds: seconds % 60 });
  };
  if (elapsed)
    setInterval(() => {
      seconds = (seconds + 7) % 3600;
      paintElapsed();
    }, 400);
  // The gallery shows one example at a time. Start on first sight and
  // keep replays local to the visible example, with a finite number of steps.
  function playback(view: HTMLElement, interval: number | (() => number), frame: (step: number) => boolean) {
    let timer: ReturnType<typeof setInterval>;
    const play = () => {
      first.disconnect(); clearInterval(timer);
      let step = 0;
      frame(step);
      timer = setInterval(() => { if (!frame(++step)) clearInterval(timer); }, typeof interval === "number" ? interval : interval());
    };
    const first = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) play();
    });
    first.observe(view);
    view.closest("figure")!.querySelector("[data-catalog-replay]")!.addEventListener("click", play);
    window.addEventListener("pagehide", event => { if (!event.persisted) { first.disconnect(); clearInterval(timer); } });
    return play;
  }
  const log = document.querySelector<HTMLElement>("[data-catalog-follow]"),
    latest = document.querySelector<HTMLElement>("[data-catalog-latest]");
  if (log && latest && window.molisFollow) {
    const follow = window.molisFollow(log, { onChange: state => { latest.hidden = state === "following"; } });
    latest.addEventListener("click", () => follow.toLatest());
    playback(log, 700, line => {
      if (!line) { log.replaceChildren(); follow.resume(); return true; }
      const row = document.createElement("div");
      row.textContent = globalThis.t.text("workbench.catalog-board.core.follow-line", { line });
      log.append(row);
      follow.pin();
      return line < 28; // The CUI-16 example, at the board's normal log cadence.
    });
    window.addEventListener("pagehide", event => { if (!event.persisted) follow.dispose(); });
  }
  const sample = document.querySelector("[data-catalog-bursts]");
  if (sample) {
    const bursts = JSON.parse(sample.textContent!) as string[][];
    for (const box of document.querySelectorAll<HTMLElement>("[data-catalog-stream]")) {
      const slow = box.closest("figure")!.querySelector<HTMLInputElement>("[data-catalog-stream-slow]")!;
      const replay = playback(box, () => slow.checked ? 240 : 60, step => {
        if (!step) {
          window.molisStreamText?.(box, "");
          box.style.setProperty("--mw-ink-rate", slow.checked ? "0.25" : "1");
        }
        else for (const html of bursts[step - 1]!) window.molisStreamText?.(box, html, { reveal: true, pace: true });
        return step < bursts.length;
      });
      slow.addEventListener("change", replay);
    }
  }
  // The media zoom: the button says what it does next, as a preview's own control would.
  const media = document.querySelector<HTMLElement>("[data-catalog-media]"),
    button = document.querySelector<HTMLElement>("[data-catalog-media-zoom]");
  const paintZoom = (state: string) => {
    if (button)
      button.textContent = globalThis.t.text(
        state === "fit" ? "workbench.primitive-catalog.actual-size" : "workbench.primitive-catalog.fit-window",
      );
  };
  const zoom = media && window.molisMediaZoom?.(media, media.querySelector<HTMLImageElement>("img")!, { onChange: paintZoom });
  button?.addEventListener("click", () => {
    if (zoom) zoom.state() === "fit" ? zoom.actual() : zoom.fit();
  });
})();
(() => {
  const arrival = window.molisArrival;
  if (!arrival) return;
  const wordmark = document.querySelector<HTMLElement>("[data-arrival-wordmark]");
  arrival.settleWordmark(wordmark);
  document.querySelectorAll<HTMLElement>("[data-caption]").forEach((button) => arrival.mountCaption(button));
  document.addEventListener("click", (event) => {
    if ((event.target as HTMLElement).closest<HTMLElement>('[data-arrival-demo="wordmark"]'))
      arrival.typeWordmark(wordmark, { pace: "ritual", delay: 200 });
  });
})();
