import { accountRequests } from "./account-auth-state.js";
import { mountAccount } from "./account-login-controller.js";
const themeButton = document.querySelector<HTMLButtonElement>("[data-account-theme]");
if (themeButton)
  themeButton.onclick = () => {
    const root = document.documentElement;
    const next = root.dataset.resolvedTheme === "dark" ? "light" : "dark";
    root.dataset.theme = root.dataset.resolvedTheme = next;
    try {
      localStorage.setItem(themeButton.dataset.accountTheme!, next);
    } catch {
      /* Keep the current page usable. */
    }
  };
const language = document.querySelector<HTMLSelectElement>("[data-account-language]");
if (language)
  language.onchange = () => {
    document.cookie =
      language.dataset.accountLanguage +
      "=" +
      encodeURIComponent(language.value) +
      "; Path=/; Max-Age=31536000; SameSite=Lax";
    location.reload();
  };
const client = accountRequests();
const { directEntry } = client;
let opened: HTMLElement | null = null;
document.addEventListener("click", (event) => {
  const trigger =
    event.target instanceof Element ? event.target.closest<HTMLElement>("[data-unified-account-link]") : null;
  if (!trigger) return;
  event.preventDefault();
  if (opened) {
    opened.focus();
    return;
  }
  const local = document.body.hasAttribute("data-local-workbench") || trigger.hasAttribute("data-sync-login");
  opened = mountAccount(local ? accountRequests(true) : client, trigger, () => {
    opened = null;
  });
});
if (client.nonce || directEntry) document.querySelector<HTMLElement>("[data-unified-account-link]")?.click();
