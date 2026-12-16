import type { SettingsValues, SettingLayer } from "@molis-ai/molis-work-contracts/platform/settings";

document.addEventListener("submit", async (event) => {
  const form = (event.target as Element).closest?.<HTMLFormElement>("[data-plugin-setting-editor]");
  if (!form || event.defaultPrevented) return;
  event.preventDefault();
  const row = form.closest<HTMLElement>("[data-plugin-setting-key]")!,
    section = form.closest<HTMLElement>("[data-dynamic-plugin-settings]")!;
  const field = form.elements.namedItem("value") as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
    button = form.querySelector<HTMLButtonElement>("[type=submit]")!,
    output = form.querySelector("output")!;
  if (button.disabled) return;
  const identity = section.dataset;
  button.disabled = true;
  try {
    const submitted = field.type === "checkbox" ? (field as HTMLInputElement).checked : field.value;
    const value =
      field.dataset.format === "json"
        ? JSON.parse(submitted as string)
        : field.dataset.original && submitted === (field as HTMLInputElement | HTMLTextAreaElement).defaultValue
          ? JSON.parse(field.dataset.original)
          : submitted;
    const result = await molisWorkRequest<SettingsValues>("/api/settings/plugin-entries/write", {
      body: {
        plugin_id: identity.dynamicPluginSettings,
        project_id: identity.dynamicPluginProject || null,
        scope: identity.pluginScope,
        plugin_install_id: identity.pluginInstallId,
        installation_generation: identity.installationGeneration,
        manifest_digest: identity.manifestDigest,
        key: row.dataset.pluginSettingKey,
        layer: row.dataset.pluginSettingLayer,
        expected_revision: row.dataset.pluginSettingRevision,
        change: { set: value },
        request_id: crypto.randomUUID(),
      },
    });
    const saved = result.values.find((item) => item.key === row.dataset.pluginSettingKey);
    if (!saved || saved.state !== "ok") throw Error(globalThis.t.text("workbench.settings.plugin-value-unavailable"));
    row.dataset.pluginSettingRevision =
      saved.layer_revisions?.[row.dataset.pluginSettingLayer as SettingLayer] || saved.revision;
    row.querySelector("[data-plugin-setting-source]")!.textContent = JSON.parse(identity.settingSources!)[saved.source];
    const unchanged = (field.type === "checkbox" ? (field as HTMLInputElement).checked : field.value) === submitted;
    if (field.type === "checkbox") {
      const checked = saved.value === true;
      (field as HTMLInputElement).defaultChecked = checked;
      if (!unchanged) {
        output.textContent = "";
        return;
      }
      (field as HTMLInputElement).checked = checked;
    } else {
      const formatted = field.dataset.format === "json" ? JSON.stringify(saved.value) : String(saved.value ?? "");
      const displayValue =
        field.tagName === "SELECT" || field.dataset.format === "json" ? formatted : formatted.replace(/\r\n?/g, "\n");
      if (field.tagName === "SELECT") {
        for (const option of (field as HTMLSelectElement).options || [])
          option.defaultSelected = option.value === formatted;
      } else {
        (field as HTMLInputElement | HTMLTextAreaElement).defaultValue = displayValue;
      }
      if (!field.dataset.format && typeof saved.value === "string" && saved.value.includes("\r"))
        field.dataset.original = JSON.stringify(saved.value);
      else delete field.dataset.original;
      if (!unchanged) {
        output.textContent = "";
        return;
      }
      field.value = displayValue;
    }
    output.textContent = globalThis.t.text("workbench.settings.plugin-value-saved");
  } catch (error) {
    if (error instanceof SyntaxError) output.textContent = globalThis.t.text("workbench.settings.plugin-value-invalid");
    else molisWorkRequest.show(output, error);
  } finally {
    button.disabled = false;
  }
});

export {};
