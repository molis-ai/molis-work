/** The same recovery point before and after the role bundle mounts. */
export function showRoleRetry(body: HTMLElement, retry: () => void, failure?: unknown): void {
  body.removeAttribute("aria-busy");
  const message = document.createElement("p");
  message.role = "alert";
  const fallback = globalThis.t.text("workbench.characters.request-failed");
  if (failure === undefined) message.textContent = fallback;
  else molisWorkRequest.show(message, failure, fallback);
  const button = document.createElement("button");
  button.className = "mw-btn mw-btn--secondary mw-btn--sm";
  button.type = "button";
  button.textContent = globalThis.t.text("common.control.retry");
  button.onclick = () => {
    button.disabled = true;
    body.setAttribute("aria-busy", "true");
    retry();
  };
  body.replaceChildren(message, button);
}
