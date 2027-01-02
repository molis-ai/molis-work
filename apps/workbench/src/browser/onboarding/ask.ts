import type { BlueprintLibraryResult } from "@molis-ai/molis-work-contracts/services/blueprints";
import { bar, btn, chip, costNote, errorLine, esc, glyph, layer, layerHead, layerRow, opens, pick, picks, primary, say, sideCard, size, spoken, token, type Step } from "./parts.js";
import { directories, directory, included, sourceIcons, sourceName, type Sources } from "./selection.js";
import { packList } from "./setups.js";
import { failureText, native, type Page, type Progress, type Selection, type Source, type Space } from "./state.js";

export type Pack = BlueprintLibraryResult["packs"][number];
export interface AskHost { selection: Selection; page: Page; progress: Progress; sources: Sources; packs(): readonly Pack[]; space(): Space | null; words(ref: Pack["title"]): string;
  /** What is brought now is for a scene the person picked, which goes on with it. */
  planAhead(): boolean }

/** A row that only chooses files opens the system chooser itself: the inputs stay in the page, out of sight. */
export const picker = (kind: "directory" | "files" | "chat") =>
  `<input id="ob-pick-${kind}" class="mw-sr-only" type="file" multiple tabindex="-1" aria-hidden="true" data-upload="${kind}"${kind === "directory" ? " webkitdirectory directory" : ""}>`;

/** Where another folder is chosen past the first step, a web page needs its chooser there. */
export const folderInput = () => native ? "" : picker("directory");

export function folderName(selection: Selection, source: Source): string {
  if (!directory(source)) return (source.metadata?.files[0]?.path ?? "").split("/")[0] || sourceName(source.kind);
  const path = selection.grants[source.kind]?.path ?? source.path ?? "";
  return path.split("/").filter(Boolean).pop() ?? sourceName(source.kind);
}

export const selectedLabel = (name: string, n: number, total: number) =>
  n < total ? say("workbench.arrange.materials.partial", { name, n }) : name;

/** What a source is called where it stands in a sentence, a chip or the list of materials. */
export function sourceLabel({ selection, sources }: Pick<AskHost, "selection" | "sources">, source: Source): string {
  if (directory(source) || source.kind === "directory") return folderName(selection, source);
  const files = source.metadata?.files ?? [];
  if (source.kind === "files" || source.kind === "chat") {
    const name = files.length === 1 ? files[0]!.path : say("workbench.arrange.files-n", { n: files.length || (source.references?.length ?? 0) });
    return selectedLabel(name, included(source).length, files.length);
  }
  if (source.kind === "browser") return (source.url || source.text?.trim().split("\n")[0] || sourceName("browser")).slice(0, 60);
  if (source.kind === "mail") return sources.mailConnections(source).find(one => one.connection_id === source.connection_id)?.account_label || sources.mailTitle(source);
  return sourceName(source.kind);
}

function broughtChip(host: AskHost, source: Source): string {
  const { sources } = host, label = sourceLabel(host, source), accounts = sources.mailConnections(source);
  const html = source.kind !== "mail" ? undefined : `${accounts.length > 1 ? token(label, { "data-mail-account": true, title: say("workbench.arrange.press-to-change") }) : esc(label)} · ${
    token(say("workbench.context-onboarding.last-n-n", { n: source.days === 7 ? 7 : 30 }), { "data-mail-days": true, title: say("workbench.arrange.press-to-change") })}`;
  return chip({ label, html, icon: sourceIcons[source.kind], remove: { label: say("workbench.context-onboarding.remove-source", { name: label }), attrs: { "data-remove": source.kind } } });
}

export function sessionsNote(selection: Selection): string {
  const counts = selection.sessions;
  if (counts?.error) return say("workbench.arrange.source.sessions-failed");
  return counts?.allowed ? say("workbench.context-onboarding.sessions-n", { n: counts.readable }) : say("workbench.arrange.source.sessions-note");
}

/** Querying the count again does not change the project's permission or select a source. */
export function sessionCountIssue({ selection, sources }: AskHost) {
  const source = selection.source("sessions"), counts = selection.sessions;
  return source?.selected && counts && !sources.ready(source) && (counts.error || counts.allowed) ? counts : null;
}

export function sessionNotice(counts: ReturnType<typeof sessionCountIssue>): string {
  if (!counts) return "";
  const status = counts.error ? errorLine(failureText(counts.error)) : `<p role="status">${esc(say("workbench.context-onboarding.sessions-none"))}</p>`;
  return `<div class="ob-page-text">${status}${btn({ label: say("workbench.arrange.source.sessions-retry"), size: "sm", attrs: { "data-action": "sessions-refresh" } })}</div>`;
}

function sourceMenu({ selection, sources }: AskHost): string {
  const mail = selection.source("mail"), connected = sources.mailConnections(mail).length > 0;
  const folders = native ? directories.map(kind => layerRow({
    label: kind === "custom" ? say("workbench.arrange.source.folder") : sourceName(kind),
    note: selection.grants[kind]?.path ?? (kind === "custom" ? say("workbench.arrange.source.folder-note") : undefined),
    checked: Boolean(selection.source(kind)?.selected), attrs: { "data-bring": kind },
  })) : [layerRow({ icon: "folder", label: say("workbench.arrange.source.folder"), note: say("workbench.arrange.source.folder-note"), attrs: { "data-choose": "directory" } })];
  const more = [
    layerRow({ icon: "mail", label: say("workbench.arrange.source.mail"), note: connected || sources.mailConfigured(mail) ? say("workbench.arrange.source.mail-note") : say("workbench.arrange.source.mail-missing"),
      attrs: { "data-bring": "mail", disabled: !connected && !sources.mailConfigured(mail) } }),
    layerRow({ icon: "globe", label: say("workbench.arrange.source.page"), note: say("workbench.arrange.source.page-note"), attrs: { "data-bring": "browser" } }),
    layerRow({ icon: "message", label: say("workbench.context-onboarding.chat-history"), note: say("workbench.arrange.source.chat-note"), attrs: { "data-choose": "chat" } }),
    ...(selection.existing() ? [layerRow({ icon: "history", label: say("workbench.arrange.source.sessions"), note: sessionsNote(selection), attrs: { "data-bring": "sessions" } })] : []),
  ];
  return layer("ob-sources", say("workbench.arrange.bring"),
    layerRow({ icon: "file", label: say("workbench.arrange.source.files"), attrs: { "data-choose": "files" } }) + folders.join("") + layerHead(say("workbench.arrange.source.more")) + more.join(""));
}

const pageField = (source: Source) => `<div class="ob-page-text"><label class="ob-label" for="ob-page-text">${esc(say("workbench.context-onboarding.page-text"))}</label>
  <textarea class="mw-textarea" id="ob-page-text" rows="4" data-source-field="text" placeholder="${esc(say("workbench.context-onboarding.copy-content-need-page-paste-here"))}">${esc(source.text ?? "")}</textarea>
  <input type="url" class="mw-input" id="ob-page-url" data-source-field="url" aria-label="${esc(say("workbench.context-onboarding.page-address-optional"))}" placeholder="${esc(say("workbench.context-onboarding.page-address-optional"))}" value="${esc(source.url ?? "")}">
  <p class="ob-quiet">${esc(say("workbench.context-onboarding.only-pasted-text-used-other-tabs-history-never"))}</p>${btn({ label: say("workbench.arrange.source.page-done"), size: "sm", attrs: { "data-action": "page-done" } })}</div>`;

const sessionsPermit = () => `<div class="ob-page-text"><p>${esc(say("workbench.context-onboarding.sessions-permit-off"))}</p><p class="ob-quiet">${esc(say("workbench.context-onboarding.sessions-permit-note"))}</p>${
  btn({ label: say("workbench.context-onboarding.sessions-permit-allow"), icon: "shield", size: "sm", attrs: { "data-action": "sessions-permit" } })}</div>`;

/** A large folder is counted first; how far, and a way to stop with what is there. */
function counting({ progress: { counting: now, pausedUploads }, selection }: AskHost, paused: Source | null): string {
  if (now?.saving) return `<p class="ob-quiet" role="status">${esc(say("workbench.context-onboarding.list-large-being-saved"))}</p>`;
  if (now) return `<div class="ob-count" role="status">${now.nativeDir ? "" : bar(now.done, now.total, say("workbench.context-onboarding.count"))}<p class="ob-quiet">${esc(say(now.nativeDir ? "workbench.context-onboarding.counting-folder-progress" : "workbench.context-onboarding.seen-done-total-keeping-kept-size",
    { done: now.done, total: now.total, kept: now.kept, size: size(now.bytes) }))}</p>${btn({ label: say("workbench.context-onboarding.stop-counting"), size: "sm", attrs: { "data-action": "stop-scan" } })}</div>`;
  const pending = [...pausedUploads.keys()].filter(kind => selection.source(kind)?.metadata?.cancelled);
  if (paused) pending.push(paused.kind);
  if (!pending.length) return "";
  const buttons = pending.map(kind => {
    const name = kind === "files" ? say("workbench.arrange.source.files") : kind === "chat" ? sourceName(kind) : folderName(selection, selection.source(kind)!);
    return btn({ label: say("workbench.context-onboarding.continue-counting", { name }), size: "sm", attrs: { "data-action": "continue-scan", "data-kind": kind } });
  });
  return `<div class="ob-count"><p class="ob-quiet">${esc(say("workbench.context-onboarding.partial-scan-saved-note"))}</p>${buttons.join("")}</div>`;
}

export function askView(host: AskHost, pausedFolder: Source | null): Step {
  const { selection, page, progress, sources } = host, journey = selection.journey!, name = journey.project_title ?? "";
  const brought = selection.picked().filter(source => source.kind !== "browser" || page.adding !== "browser");
  const browser = selection.source("browser"), wish = journey.wish ?? "", tidy = page.tidy, existing = selection.existing();
  const heading = tidy ? say("workbench.arrange.ask.tidy", { name }) : existing ? say("workbench.arrange.ask.add", { name }) : document.body.dataset.onboardingMode === "first_run" ? say("workbench.arrange.ask.first") : say("workbench.arrange.ask.new");
  const ready = Boolean(wish.trim()) || brought.some(sources.ready);
  const compose = `<div class="ob-compose" data-ob-drop><textarea data-fit id="ob-wish" rows="3" aria-label="${esc(heading)}" placeholder="${esc(say(tidy ? "workbench.arrange.ask.tidy-example" : "workbench.arrange.ask.example"))}">${esc(wish)}</textarea>${
    brought.length ? `<div class="ob-brought">${brought.map(source => broughtChip(host, source)).join("")}</div>` : ""}<div class="ob-compose__foot">${
    tidy ? "" : `<button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only" data-slot="button" aria-label="${esc(say("workbench.arrange.bring"))}" title="${esc(say("workbench.arrange.bring"))}"${Object.entries(opens("ob-sources")).map(([key, value]) => value === true ? " " + key : ` ${key}="${value}"`).join("")}>${glyph("plus")}</button>${
      brought.length ? "" : `<span class="ob-quiet ob-hint">${esc(say("workbench.arrange.ask.hint"))}</span>`}`}<span class="ob-grow"></span>${
    primary(say("workbench.arrange.start"), "begin", { disabled: !ready || page.busy || !!progress.counting })}</div></div>`;
  const side = page.adding === "browser" && browser ? pageField(browser) : selection.sessions && !selection.sessions.allowed && !selection.sessions.error && selection.source("sessions")?.selected ? sessionsPermit() : sessionNotice(sessionCountIssue(host));
  const pending = journey.oauth_status === "pending" ? `<div class="ob-notice" role="status"><span>${esc(say("workbench.context-onboarding.finish-mail-authorization-browser", { provider: sources.mailAccountTitle(selection.source("mail")) }))}</span>${
    btn({ label: say("workbench.arrange.source.mail-skip"), size: "sm", attrs: { "data-action": "skip-auth" } })}</div>` : "";
  const resume = selection.config.resume && selection.config.resume.id !== journey.id && !wish && !brought.length ? `<p class="ob-resume">${glyph("history")}<span>${esc(selection.config.resume.title
    ? say("workbench.arrange.resume-named", { title: selection.config.resume.title }) : say("workbench.arrange.resume"))}</span>${btn({ variant: "link", size: "sm", label: say("workbench.arrange.resume-go"), attrs: { "data-action": "resume" } })}</p>` : "";
  const quick = tidy && !wish ? picks(heading, [say("workbench.arrange.tidy.finish"), say("workbench.arrange.tidy.next"), say("workbench.arrange.tidy.slim")].map(words => pick({ label: words, on: false, small: true, start: true, attrs: { "data-wish": words } }))) : "";
  // A folder opened as the project is another way to begin, so it stands with the sentence and not among the scenes.
  const folder = tidy || existing || document.body.dataset.onboardingMode === "first_run" ? "" : `<button type="button" class="su-folder" data-open-folder ${native ? 'data-bring="custom"' : 'data-choose="directory"'}>${glyph("folder")}<span>${esc(say("workbench.arrange.or-folder"))}</span></button>`;
  const cost = selection.config.ai_available && (tidy || ready) ? costNote() : "";
  const left = spoken(esc(heading), tidy ? say("workbench.arrange.ask.tidy-sub") : "", compose + cost + folder + quick + side + counting(host, pausedFolder) + pending + errorLine(page.error ? failureText(page.error) : "") + resume)
    + (tidy ? "" : sourceMenu(host) + (native ? "" : picker("directory")) + picker("files") + picker("chat"));
  return { id: "ask", view: tidy ? "tidy" : "ask", left, still: Boolean(page.sorting), right: tidy ? stateCard(host) : packList(host), back: document.body.dataset.onboardingMode === "first_run" && !existing };
}

/** The project as it is now, said the way the person would look at it: what is open, who helps, nothing else. */
export function stateCard(host: AskHost): string {
  const { spaceError } = host.page, space = host.space();
  if (spaceError) return sideCard(say("workbench.arrange.tidy.now"), errorLine(failureText(spaceError)) + btn({ label: say("common.control.retry"), attrs: { "data-action": "space-again" } }));
  if (!space) return sideCard(say("workbench.arrange.tidy.now"), `<div class="ob-plan"><p class="ob-quiet" role="status">${esc(say("workbench.arrange.tidy.reading"))}</p></div>`);
  return sideCard(say("workbench.arrange.tidy.now"), `<div class="ob-plan"><p>${esc(space.plugins.length ? say("workbench.arrange.tidy.open-n", { n: space.plugins.length }) : say("workbench.arrange.tidy.open-none"))} ${
    space.plugins.map(plugin => chip({ label: plugin.name })).join(" ")}</p><p>${esc(space.roles.length ? say("workbench.arrange.tidy.roles", { roles: globalThis.format.list(space.roles) }) : say("workbench.arrange.tidy.roles-none"))}</p></div>`);
}
