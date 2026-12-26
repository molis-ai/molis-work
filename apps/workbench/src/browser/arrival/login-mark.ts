export function showLoginMark(installationLogin: boolean, _failed: boolean) {
  const mark = document.querySelector<HTMLElement>(".ob-greeting-wordmark [data-wordmark]")!;
  mark.dataset.pace = "ritual";
  window.molisArrival!.settleWordmark(mark);
  // Group the existing letters on either side of the space in the brand name.
  const letters = [...mark.querySelectorAll(".mw-wordmark__l")];
  const split = "Molis".length;
  const first = document.createElement("span"),
    second = document.createElement("span");
  first.className = second.className = "login-word";
  first.append(...letters.slice(0, split));
  second.append(...letters.slice(split + 1), mark.querySelector(".mw-wordmark__caret")!);
  letters[split].classList.add("login-space");
  mark.replaceChildren(first, letters[split], second);
  if (installationLogin && !window.molisArrival!.still()) {
    document.querySelector(".login-layout")!.classList.add("login-moving");
  }
  window.molisArrival!.mountCaption(document.querySelector(".opening-caption [data-caption]"));
}
