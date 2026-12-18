// What every settings page carries for 设置 › 评测: fetch its program once, when a page shows it (now, or when the settings cover places it).
const load = () => {
  if (!document.querySelector("[data-evaluation-settings]") || document.querySelector("script[data-evaluation-client]")) return;
  const script = document.createElement("script");
  script.src = "/assets/molis-work-evaluation.js";
  script.dataset.evaluationClient = "";
  document.head.append(script);
};
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", load);
else load();
document.addEventListener("molis-work:settings-embed", load);
