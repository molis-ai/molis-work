import { still } from "./still.js";

/** What it says: the new words come clear one after another, and the sentence before has gone. */
export function sayLine(place: HTMLElement, text: string) {
  for (const old of place.querySelectorAll<HTMLElement>(".meet-line")) {
    if (still()) { old.remove(); continue; }
    old.classList.add("is-going"); setTimeout(() => old.remove(), 260);
  }
  const line = document.createElement("span"); line.className = "meet-line";
  // A screen reader hears the sentence, not its letters.
  const heard = document.createElement("span"); heard.className = "mw-sr-only"; heard.textContent = text;
  const seen = document.createElement("span"); seen.setAttribute("aria-hidden", "true");
  [...text].forEach((character, index) => { const one = document.createElement("span"); one.textContent = character; one.style.setProperty("--at", String(index)); seen.append(one); });
  line.append(heard, seen); place.append(line);
}

/** A field written in letters as large as the opening's: the real field lies over them unseen, and what is seen is each letter and the caret. */
export function mirrorGiant(giant: HTMLElement, quiet: boolean) {
  const field = giant.querySelector("input")!, shown = giant.querySelector<HTMLElement>(".meet-letters")!, next = [...field.value], old = [...shown.querySelectorAll<HTMLElement>("i")];
  const caretAt = field === document.activeElement ? [...field.value.slice(0, field.selectionStart ?? field.value.length)].length : next.length;
  let same = 0;
  while (same < old.length && same < next.length && old[same]!.textContent === next[same]) same++;
  old.slice(same).forEach(letter => letter.remove());
  const caret = shown.querySelector<HTMLElement>(".meet-caret") ?? Object.assign(document.createElement("b"), { className: "meet-caret" });
  caret.remove();
  next.slice(same).forEach((character, index) => {
    const letter = document.createElement("i"); letter.textContent = character;
    if (!quiet && !still()) { letter.className = "is-new"; letter.style.animationDelay = index * 40 + "ms"; }
    shown.append(letter);
  });
  shown.insertBefore(caret, shown.children[caretAt] ?? null);
  // A long name is set smaller, never cut.
  giant.style.setProperty("--fit", "1");
  const wide = shown.offsetWidth, room = giant.clientWidth;
  if (wide > room) giant.style.setProperty("--fit", Math.max(.16, room / wide).toFixed(3));
}
