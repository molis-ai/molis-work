import { element as el } from "../elements.js";
export function assistantRows(root: HTMLElement) {
  const problem = (failure: unknown) => {
    const note = el("p", "settings-form-error");
    molisWorkRequest.show(note, failure);
    return note;
  };
  const note = (text: string) => el("p", "mw-settings-section__note", text);
  // A row this page draws from what it read: a copy of the row the page was served with (the SDK's renderSettingRow), filled in.
  const settingRow = (name: string, hint: string, controls: HTMLElement[], tag = "div", className = "") => {
    const row = root
      .querySelector<HTMLTemplateElement>('template[data-assistant-row="' + tag + '"]')!
      .content.firstElementChild!.cloneNode(true) as HTMLElement;
    if (className) row.classList.add(className);
    const [title, sentence] = row.firstElementChild!.children;
    title.textContent = name;
    if (hint) sentence.textContent = hint;
    else sentence.remove();
    row.lastElementChild!.replaceChildren(...controls);
    return row;
  };
  const switchOf = (checked: boolean, label?: string) => {
    const control = el("span", "mw-switch"),
      toggle = el("input");
    toggle.type = "checkbox";
    toggle.setAttribute("role", "switch");
    toggle.checked = checked;
    const track = el("span", "mw-switch__track");
    track.setAttribute("aria-hidden", "true");
    control.append(toggle, track);
    if (label) toggle.setAttribute("aria-label", label);
    return { control, toggle };
  };

  return { problem, note, settingRow, switchOf };
}
