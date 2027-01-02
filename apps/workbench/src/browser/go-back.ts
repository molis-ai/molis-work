import type { PluginInUseBy, PluginUninstallTarget } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { PERMISSION_WORDS, permissionWords } from "../permission-words.js";
import { agreedEverywhere, inUseWords, type ReplaceFacts, replaceLines, replaceLinesHtml, replaceNote, talkOf } from "../replace-details.js";
import { installOnceFree } from "./install-once-free.js";
import { openTalk, talksHere } from "./open-talk.js";
import { actionButton, element as el } from "./settings/elements.js";

interface GoBack {
  /** The space the plugin is in, as its address: `/projects/<id>`. */
  route(path: string): string;
  readonly plugin_id: string;
  readonly target: PluginUninstallTarget;
  /** Why this press does not count, already in words; null where it does. */
  refused?(): string | null;
  /** They are on the version before now. */
  done(): unknown;
  /** They leave it as it is. */
  leave(): unknown;
}
type Shown = ReplaceFacts & { readonly preview_id: string; readonly asks_here?: readonly string[]; readonly local_access?: { readonly files: boolean; readonly network: boolean; readonly reason: string };
  readonly preview: { readonly permissions: readonly { readonly permission: string; readonly reason: string }[] } };

/**
 * Going back to the version before, asked right where it is missed: over the plugin's page, or in the place of one that does not start. What it does is the
 * Host's own account of it, its permissions included, and it goes in like any version that takes another's place.
 */
export async function askGoBack({ route, plugin_id, target, refused, done, leave }: GoBack): Promise<HTMLElement> {
  const read = globalThis.t.text, api = <T>(path: string, body: object, signal?: AbortSignal) => molisWorkRequest<T>(route("/api/plugin-trust" + path), { body, ...(signal ? { signal } : {}) });
  const shown = await api<Shown>("/install/preview", { previous: { plugin_id, target } }), { local_access: local } = shown;
  const box = el("div", "go-back"), problem = el("p", "settings-form-error"), actions = el("div", "mw-alert__actions");
  box.setAttribute("role", "group");
  problem.setAttribute("role", "alert");
  problem.hidden = true;
  const title = el("strong", "", read("workbench.plugin-update.back-title", { name: shown.name }));
  title.tabIndex = -1;
  box.setAttribute("aria-label", title.textContent!);
  box.append(title);
  box.insertAdjacentHTML("beforeend", replaceLinesHtml(replaceLines(shown)));
  // Made by somebody else: what goes for every plugin from elsewhere goes for the version before it too.
  if (shown.goes_back?.untried) box.append(el("p", "mw-alert mw-alert--warning", read("workbench.plugins.install.not-fully-separated")));
  // New is what nobody has agreed to in this space, whatever the version that is there asks for.
  const asked = [...shown.preview.permissions, ...(["files", "network"] as const).flatMap(name => local?.[name] ? [{ permission: `local:${name}`, reason: local.reason }] : [])];
  const names = (fresh: boolean) => asked.filter(({ permission }) => shown.asks_here?.includes(permission) === fresh)
    .map(({ permission, reason }) => { const words = permissionWords(PERMISSION_WORDS, permission), item = el("li"); item.append(el("span", "", words.label(read)), el("small", "", reason || words.describe(read, permission))); return item; });
  const fresh = names(true), same = names(false);
  const list = (items: readonly HTMLElement[]) => { const rows = el("ul", "go-back__permissions"); rows.append(...items); return rows; };
  if (fresh.length) box.append(el("p", "", read("workbench.plugin-update.new-permissions")), list(fresh));
  const everywhere = agreedEverywhere(shown);
  if (everywhere) box.append(el("p", "settings-muted", everywhere));
  const fold = el("details");
  fold.append(el("summary", "", same.length ? read(fresh.length ? "workbench.plugin-update.other-permissions-same" : "workbench.plugin-update.permissions-same", { count: same.length }) : read("workbench.plugin-update.nothing-more")), ...(same.length ? [list(same)] : []));
  const note = el("p", "settings-muted", replaceNote(shown));
  const yes = actionButton(read("workbench.plugin-update.restore"), "primary", "sm"), no = actionButton(read("workbench.plugin-update.not-now"), "ghost", "sm");
  yes.dataset.goBackNow = "";
  no.addEventListener("click", () => void leave());
  const press = (what: () => void) => () => {
    const refusal = refused?.();
    problem.hidden = !refusal;
    if (refusal) problem.textContent = refusal; else what();
  };
  yes.addEventListener("click", press(async () => {
    yes.disabled = no.disabled = true;
    yes.setAttribute("aria-busy", "true");
    const asks = [...box.childNodes];
    const now = actionButton(read("workbench.plugin-update.switch-now"), "secondary", "sm"), stay = actionButton(read("workbench.plugin-update.not-now"), "ghost", "sm");
    let work: string | undefined;
    const { preview_id } = shown, said = el("p"), talk = actionButton(read("workbench.plugin-update.open-talk"), "secondary", "sm"), waits = [el("strong", "", read("workbench.plugin-update.waiting-title")), said, el("p", "settings-muted", read("workbench.plugin-update.waiting-note"))];
    const going = installOnceFree<object>({
      confirm: at_once => api<{ in_use?: readonly PluginInUseBy[] }>("/install/confirm", { preview_id, consent: true, ...(at_once ? {} : { unless_in_use: true }) }),
      wait: signal => api("/install/wait", { preview_id }, signal),
      stands: () => box.isConnected,
      waiting: by => { said.textContent = inUseWords(by); work = talksHere() ? talkOf(by) : undefined; talk.hidden = work === undefined; if (!said.isConnected) { box.replaceChildren(...waits, actions, problem); actions.replaceChildren(now, talk, stay); now.focus({ preventScroll: true }); } },
    });
    talk.addEventListener("click", press(() => { if (work !== undefined) openTalk(work); }));
    now.addEventListener("click", press(() => { now.disabled = stay.disabled = true; going.now(); }));
    stay.addEventListener("click", () => { now.disabled = stay.disabled = true; going.leave(); });
    try {
      if (!await going.done) { await leave(); return; }
      window.molisToast?.(read("workbench.plugin-update.restored"));
      await done();
    } catch (failure) {
      yes.disabled = no.disabled = false;
      yes.removeAttribute("aria-busy");
      actions.replaceChildren(yes, no);
      box.replaceChildren(...asks);
      molisWorkRequest.show(problem, failure);
      problem.hidden = false;
    }
  }));
  actions.append(yes, no);
  box.append(fold, note, actions, problem);
  return box;
}
