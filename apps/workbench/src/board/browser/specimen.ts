import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";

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
  // A log that keeps growing: it follows while at the end; scrolled up, the lines wait behind the button.
  const log = document.querySelector<HTMLElement>("[data-catalog-follow]"),
    latest = document.querySelector<HTMLElement>("[data-catalog-latest]");
  const follow =
    log &&
    window.molisFollow?.(log, {
      onChange: (state: string) => {
        if (state === "following") latest!.hidden = true;
      },
    });
  let line = 0;
  if (follow)
    setInterval(() => {
      const row = document.createElement("div");
      row.textContent = globalThis.t.text("workbench.catalog-board.core.follow-line", { line: ++line });
      log.append(row);
      if (follow.state === "following") follow.pin();
      else latest!.hidden = false;
    }, 700);
  latest?.addEventListener("click", () => follow?.toLatest());
  // Newly written text, the way a reply comes in: short pieces at a model's pace, the same reveal in both, only the blur differs.
  const sampleLines = () => [
    globalThis.t.text("workbench.catalog-board.core.stream-line-1"),
    globalThis.t.text("workbench.catalog-board.core.stream-line-2"),
    globalThis.t.text("workbench.catalog-board.core.stream-line-3"),
  ];
  const streams = [...document.querySelectorAll<HTMLElement>("[data-catalog-stream]")],
    replay = document.querySelector<HTMLElement>("[data-catalog-stream-replay]");
  let timer: ReturnType<typeof setInterval>;
  const play = () => {
    clearInterval(timer);
    streams.forEach((box) => box.replaceChildren());
    // Pieces are cut by code point, as a model's stream is: an emoji sequence may still arrive in two pieces.
    const parts = sampleLines().map((part) => [...part]),
      total = parts.flat().length;
    let at = 0;
    const html = (upto: number) =>
      parts
        .map((part, i) => part.slice(0, Math.max(0, upto - parts.slice(0, i).flat().length)).join(""))
        .filter(Boolean)
        .map((part) => "<p>" + escapeHtml(part) + "</p>")
        .join("");
    timer = setInterval(() => {
      at = Math.min(total, at + 3 + Math.floor(Math.random() * 4));
      streams.forEach((box) => window.molisStreamText?.(box, html(at), { reveal: at < total }));
      if (at >= total) clearInterval(timer);
    }, 60);
  };
  replay?.addEventListener("click", play);
  document
    .querySelector<HTMLElement>("[data-catalog-stream-slow]")
    ?.addEventListener("change", (event) =>
      streams.forEach((box) => box.toggleAttribute("data-slow", (event.target as HTMLInputElement).checked)),
    );
  if (streams.length) play();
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
