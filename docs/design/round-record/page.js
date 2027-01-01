const at = { scene: location.hash.slice(1) || "ending", side: "both", theme: "light" }, $ = one => document.querySelector(one);
$('[data-k=scene]').innerHTML = SCENES.map(one => `<button data-v="${one.id}">${one.name}</button>`).join("");
let fading;
const toast = text => { $("#toast").textContent = text; $("#toast").toggleAttribute("data-on", true); clearTimeout(fading); fading = setTimeout(() => $("#toast").toggleAttribute("data-on", false), 3200); };
function draw() {
  const scene = SCENES.find(one => one.id === at.scene) ?? SCENES[0], sides = at.side === "both" ? ["now", "then"] : [at.side];
  for (const button of document.querySelectorAll(".rr-seg button")) button.setAttribute("aria-pressed", String(at[button.parentElement.dataset.k] === button.dataset.v));
  document.documentElement.dataset.resolvedTheme = at.theme; document.documentElement.style.colorScheme = at.theme;
  $("#why").textContent = scene.why;
  $("#app").style.setProperty("--cols", sides.length);
  $("#app").innerHTML = sides.map(side => `<section class="rr-side"><h2>${side === "now" ? "现在" : "改后"}</h2>${scene[side]}</section>`).join("");
}
document.addEventListener("click", event => {
  const button = event.target.closest("button"); if (!button) return;
  const group = button.parentElement.dataset.k;
  if (group) { at[group] = button.dataset.v; if (group === "scene") history.replaceState(null, "", "#" + at.scene); return draw(); }
  const { madeChanges, fix, verdict } = button.dataset;
  if (madeChanges) {
    const open = button.getAttribute("aria-expanded") !== "true", box = button.closest("li,.mw-made__row,[class*=mw-made]")?.parentElement.querySelector(`[id="${button.getAttribute("aria-controls")}"]`) ?? document.getElementById(button.getAttribute("aria-controls"));
    button.setAttribute("aria-expanded", String(open)); const label = button.querySelector("span") ?? button; label.textContent = open ? button.dataset.closeLabel : button.dataset.openLabel;
    if (box) box.hidden = !open;
  } else if (fix) toast(`已交给 AI：「${fix}」没过，连同输出一起。它接着在这段对话里修。`);
  else if (verdict) { const side = button.closest(".rr-side"), notes = side.querySelector("[data-notes]"); if (verdict === "rework" && !notes.value.trim()) { side.querySelector("[data-status]").textContent = "先写一句哪里不对。"; return notes.focus(); } side.querySelector("[data-status]").textContent = verdict === "accepted" ? "你验收通过了。它的记录不变。" : "已记下要返工，可以据此调整计划。"; const rework = side.querySelector("[data-rework]"); if (rework) rework.disabled = verdict !== "rework"; }
});
draw();
