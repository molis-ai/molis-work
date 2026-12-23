export function showLoginMark(installationLogin: boolean, failed: boolean) {
  const mark = document.querySelector<HTMLElement>(".ob-greeting-wordmark [data-wordmark]")!;
  // A native WebView can pass through this entry again while it connects to the signed-in window.
  let continuing = false;
  try {
    if (installationLogin || failed) sessionStorage.removeItem("molis-work:login-opening");
    else continuing = sessionStorage.getItem("molis-work:login-opening") === "1";
  } catch {
    /* Storage is optional. */
  }
  mark.dataset.pace = "ritual";
  window.molisArrival!.settleWordmark(mark);
  if (continuing) {
    document.querySelector(".arrival")!.classList.remove("login-page");
    document.querySelector(".opening")!.classList.remove("login-layout");
  } else {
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
  }
  window.molisArrival!.mountCaption(document.querySelector(".opening-caption [data-caption]"));
}
