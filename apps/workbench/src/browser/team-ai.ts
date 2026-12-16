export function teamAiPanel(signal: AbortSignal) {
  const t = globalThis.t.text;
  const panel = document.createElement("fieldset");
  const title = document.createElement("legend");
  title.textContent = t("workbench.team-ai.title");
  const track = document.createElement("select");
  track.className = "mw-input";
  track.setAttribute("aria-label", t("workbench.team-ai.track"));
  track.add(new Option(t("workbench.team-ai.managed"), "managed"));
  track.add(new Option(t("workbench.team-ai.byok"), "byok"));
  const prompt = document.createElement("textarea");
  prompt.className = "mw-input";
  prompt.placeholder = t("workbench.team-ai.prompt");
  prompt.setAttribute("aria-label", prompt.placeholder);
  const run = document.createElement("button");
  run.type = "button";
  run.className = "mw-btn mw-btn--secondary";
  run.textContent = t("workbench.team-ai.invoke");
  const output = document.createElement("p");
  output.setAttribute("role", "status");
  let attempt: {requestId:string; prompt:string; track:string} | undefined;
  const unchanged = () => attempt?.prompt === prompt.value && attempt.track === track.value;
  const submit = async () => {
    if (!prompt.value.trim() || run.disabled) return;
    if (!attempt || attempt.prompt !== prompt.value || attempt.track !== track.value) {
      attempt = {requestId:crypto.randomUUID(), prompt:prompt.value, track:track.value};
    }
    run.disabled = true;
    output.textContent = t("workbench.team-ai.running");
    try {
      const result = await molisWorkRequest<{label:string; text:string}>("/api/team-ai", {method:"POST", body:attempt, key:attempt.requestId, signal});
      output.textContent = result.label + "\n" + result.text;
      attempt = undefined;
    } catch (error) {
      if (!signal.aborted) molisWorkRequest.show(output, error, t("workbench.spaces.unavailable"),
        unchanged() ? { retry: () => { if (unchanged()) void submit(); } } : undefined);
    } finally { run.disabled = false; }
  };
  const edited = () => {
    if (attempt && !unchanged()) {
      output.querySelector("[data-molis-failure-step=retry]")?.remove();
    }
  };
  prompt.addEventListener("input", edited);
  track.addEventListener("change", edited);
  run.addEventListener("click", submit);
  panel.append(title, track, prompt, run, output);
  return panel;
}
