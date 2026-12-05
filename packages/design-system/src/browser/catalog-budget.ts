/// <reference lib="dom" />
// The 组装 chapter's reading: for every stage the board marks, how many framed boxes, shadows, buttons, characters, text
// colours and type sizes are in sight, set beside the budget a screen keeps. A reading, not a gate.
type Limits = Record<string, number>;

const opaque = (colour: string): boolean => {
  if (colour.includes("transparent")) return false;
  const parts = /rgba?\(([^)]+)\)/u.exec(colour)?.[1]?.split(/[ ,/]+/u).filter(Boolean);
  return !parts || parts.length < 4 || Number(parts[3]) > 0.02;
};

function measure(stage: HTMLElement): Limits {
  const colours = new Set<string>(), sizes = new Set<string>();
  let boxes = 0, shadows = 0, buttons = 0, chars = 0;
  for (const el of stage.querySelectorAll<HTMLElement>("*")) {
    if (el.closest("svg") || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const box = el.getBoundingClientRect();
    if (box.width < 4 || box.height < 4) continue;
    const style = getComputedStyle(el);
    const edges = (["Top", "Right", "Bottom", "Left"] as const).filter(side =>
      parseFloat(style[`border${side}Width`]) > 0 && style[`border${side}Style`] !== "none" && opaque(style[`border${side}Color`])).length;
    if (edges >= 3) boxes++;
    if (style.boxShadow !== "none") shadows++;
    if (el.matches("button, [role=button], a.mw-btn")) buttons++;
    const own = [...el.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent?.trim() ?? "").join("");
    if (own) { chars += own.length; colours.add(style.color); sizes.add(style.fontSize); }
  }
  return { boxes, shadows, buttons, chars, colors: colours.size, sizes: sizes.size };
}

export function wireCatalogBudget(): void {
  const read = () => {
    for (const readout of document.querySelectorAll<HTMLElement>("[data-budget-readout]")) {
      const stage = readout.parentElement?.querySelector<HTMLElement>("[data-budget-stage]");
      if (!stage) continue;
      const limits = JSON.parse(readout.dataset.budgetLimits ?? "{}") as Limits, labels = JSON.parse(readout.dataset.budgetLabels ?? "{}") as Record<string, string>;
      const counts = measure(stage);
      readout.replaceChildren(...Object.keys(limits).map((key) => {
        const item = document.createElement("span"), count = document.createElement("b");
        item.textContent = labels[key] ?? key;
        count.textContent = String(counts[key] ?? 0);
        if ((counts[key] ?? 0) > limits[key]!) item.setAttribute("data-over", "");
        item.append(count);
        return item;
      }));
    }
  };
  if (document.readyState === "complete") read();
  else addEventListener("load", read, { once: true });
}
