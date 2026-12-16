import type { Field } from "./page.js";
import type { ConnectionPage } from "./page.js";

export function bindDrafts(context: ConnectionPage) {
  const { box, click, unname, detailOf, reveal, byData, expand, remember, recalled, draftKey, template } = context;
  click("[data-connector-add] > summary", (summary) => {
    unname(detailOf(summary) || box);
    summary.parentElement!.querySelectorAll<HTMLElement>("[data-protocol]").forEach((area) => {
      delete area.dataset.connectionId;
      delete area.dataset.replaces;
    });
  });
  // From the row (还不能一键连接, 换密钥) into the service's 高级, where the other ways and the key are.
  const advancedOf = (node: Element) => detailOf(node)?.querySelector<HTMLDetailsElement>("[data-connector-advanced]")!;
  click("[data-connector-advanced-open]", (button) => {
    const advanced = advancedOf(button);
    if (!advanced) return;
    advanced.open = true;
    const first = advanced.querySelector<HTMLElement>("[data-method-choice] > summary") || advanced.querySelector("summary")!;
    reveal(first);
    first?.focus({ preventScroll: true });
  });
  click("[data-connection-replace-open]", (button) => {
    const form = byData("[data-connection-replace]", "connectionReplace", button.dataset.connectionReplaceOpen!);
    if (!form) return;
    expand(form);
    reveal(form);
    form.querySelector("input")?.focus({ preventScroll: true });
  });
  // 高级's unsaved changes stay as a draft in this window (§13.1 ②): names, addresses and settings, never a key or a secret.
  const draftable = (advanced: HTMLElement) =>
    [...advanced.querySelectorAll<Field>("[data-protocol-field], [data-connector-new-name]")].filter(
      (input) => input.type !== "password" && input.type !== "hidden",
    );
  const draftId = (input: Field) =>
    (input.closest<HTMLElement>("[data-method-choice]")?.dataset.methodChoice || "name") +
    ":" +
    (input.dataset.protocolField! || "name");
  // An address keeps only where it points: some services put a key in its query, fragment or user part, and those never stay.
  const bare = (value: string) => {
    try {
      const url = new URL(value);
      if (!/^https?:$/.test(url.protocol) || !(url.search || url.hash || url.username || url.password)) return value;
      url.search = url.hash = url.username = url.password = "";
      return url.href;
    } catch {
      return value;
    }
  };
  const initial = (input: Field) =>
    "options" in input
      ? ([...input.options].find((option) => option.defaultSelected)?.value ?? input.options[0]?.value)
      : input.defaultValue;
  box.querySelectorAll<HTMLDetailsElement>("[data-connector-advanced]").forEach((advanced) => {
    const service = detailOf(advanced)?.dataset.connectorDetail!;
    if (!service) return;
    const save = () => {
      for (const input of draftable(advanced))
        if (input.dataset.prefilled && input.value !== input.dataset.prefilled) delete input.dataset.prefilled;
      const changed = Object.fromEntries(
        draftable(advanced)
          .filter((input) => input.value !== initial(input) && input.value !== input.dataset.prefilled)
          .map((input) => [draftId(input), bare(input.value)]),
      );
      remember(draftKey(service), Object.keys(changed).length ? changed : null);
    };
    advanced.addEventListener("input", save);
    advanced.addEventListener("change", save);
    const draft = recalled<Record<string, string>>(draftKey(service));
    if (!draft || box.dataset.setupId) return;
    const note = template("draft");
    if (!note) return;
    note.querySelector<HTMLElement>("[data-draft-resume]")!.addEventListener("click", () => {
      let first: Field | null = null;
      for (const input of draftable(advanced))
        if (Object.hasOwn(draft, draftId(input))) {
          input.value = draft[draftId(input)];
          expand(input);
          first ||= input;
        }
      note.remove();
      advanced.open = true;
      first?.focus();
    });
    note.querySelector<HTMLElement>("[data-draft-drop]")!.addEventListener("click", () => {
      remember(draftKey(service), null);
      note.remove();
      advanced.querySelector("summary")?.focus();
    });
    advanced.before(note);
  });
}
