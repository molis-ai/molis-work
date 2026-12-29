// What every settings page carries for Work Records: fetch its program once, when a page shows it (now, or when the settings cover places it).
const load = () => {
  if (!document.querySelector("[data-work-records-settings]") || document.querySelector("script[data-work-records-client]")) return;
  const script = document.createElement("script");
  script.src = "/assets/molis-work-work-records.js";
  script.dataset.workRecordsClient = "";
  // The server-rendered tabs can be pressed while this script is in flight. Keep the latest choice on its own page.
  const remember = (event: MouseEvent) => {
    const tab = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-wr-tab]") : null;
    const page = tab?.closest<HTMLElement>("[data-work-records-settings]");
    if (page && tab?.dataset.wrTab) page.dataset.wrInitialTab = tab.dataset.wrTab;
  };
  const done = () => document.removeEventListener("click", remember);
  document.addEventListener("click", remember);
  script.addEventListener("load", done, { once: true });
  script.addEventListener("error", done, { once: true });
  document.head.append(script);
};
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", load);
else load();
document.addEventListener("molis-work:settings-embed", load);
