// Only the update notice records a dismissal. A new project can leave without a write.
const globalError = document.querySelector<HTMLElement>("[data-onboarding-error]");
const dismissButtons = [...document.querySelectorAll<HTMLButtonElement>("[data-onboarding-dismiss]")];
function setGlobalError(message: unknown) {
  if (!globalError) return;
  if (message && typeof message === "object") molisWorkRequest.show(globalError, message);
  else globalError.textContent = String(message || "");
  globalError.hidden = !globalError.textContent;
}

async function dismiss(kind: string) {
  if (document.body.dataset.onboardingMode === "new_project") {
    location.assign("/");
    return;
  }
  dismissButtons.forEach((button) => {
    button.disabled = true;
  });
  setGlobalError("");
  try {
    await molisWorkRequest("/api/onboarding/dismiss", {
      body: { kind },
      fallback: globalThis.t.text("workbench.control.could-not-save-onboarding-progress"),
    });
    location.assign("/");
  } catch (error) {
    setGlobalError(error);
    dismissButtons.forEach((button) => {
      button.disabled = false;
    });
  }
}

for (const button of dismissButtons) {
  button.addEventListener("click", () => void dismiss(button.dataset.onboardingDismiss || "first_run"));
}
window.molisArrival?.settleWordmark(document.querySelector(".arrival-titlebar [data-wordmark]"));
export {};
