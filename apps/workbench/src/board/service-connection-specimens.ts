import { readFileSync } from "node:fs";
import type { UiConnectionNeedTarget } from "@molis-ai/molis-work-contracts/platform/ui";
import { t as uiText, escapeHtml, renderAlert, renderButton, renderCheckbox, renderChoice, renderField, renderRadioGroup, renderStatusMark } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  CONNECTION_NEED_AREA_STYLES, CONNECTION_NEED_HEIGHTS, LETTER_AREA_STYLES, LETTER_CARD_HEIGHTS, PACKAGE_INSTALL_AREA_STYLES, SERVICE_CONNECTION_PART_STYLES,
  connectionNeedHtml, letterCardHtml, packageInstallHeight, packageInstallHtml, renderConnectionCard, renderConnectionItem,
  renderConnectionProgress, renderConnectionUseMatrix, renderConnectorMark,
  type ConnectionNeedView, type ConnectionProgressState, type LetterCardView, type PackageInstallPermission, type PackageInstallSheet, type PackageInstallView,
} from "@molis-ai/molis-work-app-workbench/board-parts";

const USE_WORD = {
  source_pull: "workbench.connection-uses.source-pull",
  document_import: "workbench.connection-uses.document-import",
  assistant_read: "workbench.connection-uses.assistant-read",
  web_search: "workbench.connection-uses.web-search",
  category: "workbench.connection-uses.category",
} as const;

/**
 * The component board's 服务连接 section: the three parts plan A of the service-connection decision added
 * (specs/assistant-service-connections §13.1; the prototype is docs/design/service-connections/), each in every state it
 * has — not started, under way, signed out, switching account, not one-click yet, refused, cancelled, rate limited, done. The
 * services, accounts and keys are sample data;
 * nothing signs in or is stored. The two 试一下 specimens move on timers, the way a real connection would.
 */
type Say = (text: string, values?: Record<string, string | number>) => string;

const signInSteps = () => [uiText.text("workbench.service-connection-specimens.sign-in"), uiText.text("workbench.service-connection-specimens.see-what-it-can-do"), uiText.text("workbench.service-connection-parts.ready")] as const;
const keySteps = () => [uiText.text("workbench.service-connection-parts.add-key"), uiText.text("workbench.service-connection-parts.verify-key"), uiText.text("workbench.service-connection-parts.ready")] as const;

function figure(caption: string, body: string): string {
  return `<figure class="mw-catalog__specimen"><figcaption>${escapeHtml(caption)}</figcaption>${body}</figure>`;
}

function steps(readText: Say, names: readonly string[], at: number, state: ConnectionProgressState, live?: boolean): string {
  return renderConnectionProgress({ steps: names, at, state, live }, readText);
}

function feedback(status: string, body: string): string {
  return `<div class="settings-connector-feedback" role="status">${status}<p>${escapeHtml(body)}</p></div>`;
}

function primary(label: string, attrs: Record<string, string> = {}): string {
  return renderButton({ label, variant: "primary", key: "↵", attrs });
}

function capabilities(can: readonly string[], not?: string): string {
  return `<ul class="settings-connector-capabilities">${can.map((one) => `<li data-fulfillment="live"><span>${escapeHtml(uiText.text("workbench.service-connection-specimens.can"))}</span>${escapeHtml(one)}</li>`).join("")}${not ? `<li data-fulfillment="not"><span>${escapeHtml(uiText.text("workbench.service-connection-specimens.not-asked"))}</span>${escapeHtml(not)}</li>` : ""}</ul>`;
}

const state = (tone: string, ring: string, label: string) => `<span class="settings-state settings-state--${tone}" data-mw-state="${ring}">${escapeHtml(label)}</span>`;
const running = (label: string) => renderStatusMark({ label, state: "running", tone: "progress", plain: true });
const actions = (body: string) => `<div class="settings-connection-row__actions">${body}</div>`;

function keyField(_L: Say, rejected: boolean): string {
  return renderField({
    label: uiText.text("workbench.service-connection-specimens.mini-max-api-key"),
    hint: rejected ? undefined : uiText.text("workbench.service-connection-specimens.create-one-under-api-keys-mini-max-platform"),
    error: rejected ? uiText.text("workbench.service-connection-specimens.mini-max-refused-key-401-may-have-expired") : undefined,
    control: `<input class="mw-input" data-slot="input" type="password" autocomplete="off" value="sk-cp-7f3a"${rejected ? ' aria-invalid="true"' : ""} aria-label="${escapeHtml(uiText.text("workbench.service-connection-specimens.mini-max-api-key"))}">`,
  });
}

function rowsSpecimen(readText: Say, markFor: (id: string) => string): string {
  const item = (id: string, service: string, name: string, caption: string, mark: string, body: string, open = true) =>
    renderConnectionItem({ id: `board-conn-${id}`, mark: markFor(service), name, caption: uiText.text(caption), state: mark, body, open }, readText);
  const group = (title: string, rows: string) => `<section class="settings-connector-subgroup"><h3>${escapeHtml(uiText.text(title))}</h3>${rows}</section>`;
  const expired = item("github", "github", "GitHub", "workbench.service-connection-specimens.read-notifications-see-repositories-push-code", state("warning", "reauth", uiText.text("workbench.service-connection-specimens.reauthorization-required")),
    `${renderStatusMark({ label: uiText.text("workbench.service-connection-specimens.sign-expired-since-time", { time: "11-03 21:40" }), state: "reauth", tone: "attention", plain: true })}<p class="mw-field__hint">${escapeHtml(uiText.text("workbench.service-connection-specimens.value-2-pieces-work-waiting-stay-where-they-after"))}</p>${actions(`${primary(uiText.text("workbench.service-connection-specimens.sign-again-account", { account: "yijunw0212" }))}${renderButton({ label: uiText.text("workbench.service-connection-specimens.switch-account"), variant: "secondary" })}`)}`);
  // Switching account is switching among accounts connected to the service (§13.2, user 11-05): the old one stays and works.
  // The row waits on the person's choice, so it carries the 等你 ring, not a running one.
  const gitlab = item("gitlab", "gitlab", "GitLab", "workbench.service-connection-specimens.see-merge-requests-read-pipelines", renderStatusMark({ label: uiText.text("workbench.service-connection-specimens.switch-account"), state: "answer", tone: "attention", plain: true }),
    `${renderRadioGroup({ legend: uiText.text("workbench.service-connection-specimens.which-account-places-using-name-switch", { name: "GitLab" }), name: "board-conn-gitlab-switch", items: [
      { value: "team", label: uiText.text("workbench.service-connection-specimens.account-connected-sees-40-molis-ai-projects", { account: "molis-bot" }), checked: true },
      { value: "add", label: uiText.text("workbench.service-connection-specimens.add-another-account-sign-browser-then-switch") },
    ] })}<p class="mw-field__hint">${escapeHtml(uiText.text("workbench.service-connection-specimens.account-stays-keeps-working-3-places-using-switch", { account: "yijunw0212" }))}</p>${actions(`${primary(uiText.text("workbench.service-connection-specimens.switch"))}${renderButton({ label: uiText.text("workbench.service-connection-specimens.not-now"), variant: "secondary" })}`)}`);
  const bitbucket = item("bitbucket", "bitbucket", "Bitbucket", "workbench.service-connection-specimens.see-repositories-read-pull-requests", state("neutral", "disconnected", uiText.text("workbench.service-connection-specimens.disconnected")),
    `<ol class="settings-connector-steps"><li><strong>${escapeHtml(uiText.text("workbench.service-connection-specimens.sign-name-browser-agree", { name: "Bitbucket" }))}</strong><p>${escapeHtml(uiText.text("workbench.service-connection-specimens.come-back-here-yourself-nothing-copy"))}</p></li></ol>${capabilities([uiText.text("workbench.service-connection-specimens.see-repositories"), uiText.text("workbench.service-connection-specimens.read-pull-requests")], uiText.text("workbench.service-connection-specimens.change-repository-contents"))}${primary(uiText.text("workbench.service-connection-specimens.connect-name", { name: "Bitbucket" }))}`);
  const vercel = item("vercel", "vercel", "Vercel", "workbench.service-connection-specimens.see-deployments-preview-links", state("success", "connected", uiText.text("workbench.service-connection-specimens.connected-account", { account: "yijun" })),
    `${steps(readText, signInSteps(), 2, "done")}${renderAlert({ title: uiText.text("workbench.service-connection-specimens.name-ready-account", { name: "Vercel", account: "yijun" }), tone: "success" })}${capabilities([uiText.text("workbench.service-connection-specimens.see-deployments"), uiText.text("workbench.service-connection-specimens.see-preview-links")])}`, false);
  const linear = item("linear", "linear", "Linear", "workbench.service-connection-specimens.read-create-tasks", running(uiText.text("workbench.service-connection-specimens.connecting")),
    `${steps(readText, signInSteps(), 0, "running")}${feedback(running(uiText.text("workbench.service-connection-specimens.waiting-sign-name-browser", { name: "Linear" })), uiText.text("workbench.service-connection-specimens.sign-agree-come-back-here-yourself-closing-page"))}${renderButton({ label: uiText.text("workbench.service-connection-specimens.open-sign-page-again"), variant: "secondary" })}`);
  const notion = item("notion", "notion", "Notion", "workbench.service-connection-specimens.read-pages-databases", state("neutral", "cancelled", uiText.text("workbench.service-connection-specimens.not-connected")),
    `${steps(readText, signInSteps(), 0, "cancelled")}${feedback(renderStatusMark({ label: uiText.text("workbench.service-connection-specimens.not-connected-2"), state: "cancelled", tone: "quiet", plain: true }), uiText.text("workbench.service-connection-specimens.sign-page-was-closed-cancelled-name-nothing-changed", { name: "Notion" }))}${primary(uiText.text("workbench.service-connection-specimens.connect-again"))}`);
  const gmail = item("gmail", "gmail", "Gmail", "workbench.service-connection-specimens.read-mail-create-drafts", state("neutral", "unavailable", uiText.text("workbench.service-connection-specimens.not-one-click-yet")),
    `<div class="settings-connector-pending"><p>${escapeHtml(uiText.text("workbench.service-connection-specimens.google-still-reviewing-moliss-sign-app-one-click"))}</p></div>${actions(renderButton({ label: uiText.text("workbench.service-connection-specimens.use-own-google-app-advanced"), variant: "secondary" }))}`);
  const slack = item("slack", "slack", "Slack", "workbench.service-connection-specimens.read-channel-messages", state("warning", "retrying", uiText.text("workbench.service-connection-specimens.rate-limited")),
    `${steps(readText, signInSteps(), 1, "hold")}${renderAlert({ title: uiText.text("workbench.service-connection-specimens.name-rate-limiting", { name: "Slack" }), body: uiText.text("workbench.service-connection-specimens.slack-rate-limiting-not-youre-connected-check-isnt"), tone: "warning" })}${renderButton({ label: uiText.text("workbench.service-connection-specimens.check-now"), variant: "secondary" })}`);
  const minimax = item("minimax", "model-api", "MiniMax", "workbench.service-connection-specimens.text-model", state("danger", "failed", uiText.text("workbench.service-connection-specimens.key-refused")),
    `${steps(readText, keySteps(), 0, "failed")}${keyField(readText, true)}${primary(uiText.text("workbench.service-connection-specimens.save-check"))}`);
  return `<div class="mw-conn-board__rows" data-connectors-settings><div class="settings-connector-catalog">${group("workbench.service-connection-specimens.code-projects", expired + gitlab + bitbucket + vercel)}${group("workbench.service-connection-specimens.docs-tasks", linear + notion)}${group("workbench.service-connection-specimens.mail-messages", gmail + slack)}${group("workbench.service-connection-specimens.model", minimax)}</div></div>`;
}

function progressSpecimen(readText: Say): string {
  const one = (label: string, names: readonly string[], at: number, s: ConnectionProgressState) => `<li><span>${escapeHtml(uiText.text(label))}</span>${steps(readText, names, at, s, false)}</li>`;
  const list = `<ul class="mw-conn-board__states">${one("workbench.service-connection-specimens.step-1-under-way", signInSteps(), 0, "running")}${one("workbench.service-connection-specimens.step-2-under-way", signInSteps(), 1, "running")}${one("workbench.service-connection-specimens.rate-limited-2", signInSteps(), 1, "hold")}${one("workbench.service-connection-specimens.key-refused", keySteps(), 0, "failed")}${one("workbench.service-connection-specimens.sign-cancelled", signInSteps(), 0, "cancelled")}${one("common.control.done", signInSteps(), 2, "done")}</ul>`;
  const names = signInSteps();
  const live = `<div class="mw-conn-board__try" data-conn-progress-demo>
    ${renderConnectionProgress({ steps: names, at: 0, state: "running" }, readText)}
    <div class="mw-catalog__row">${renderButton({ label: uiText.text("workbench.service-connection-specimens.next"), variant: "secondary", size: "sm", attrs: { "data-conn-step": "next" } })}${renderButton({ label: uiText.text("workbench.service-connection-specimens.rate-limit"), variant: "secondary", size: "sm", attrs: { "data-conn-step": "hold" } })}${renderButton({ label: uiText.text("workbench.service-connection-specimens.fail"), variant: "secondary", size: "sm", attrs: { "data-conn-step": "failed" } })}${renderButton({ label: uiText.text("common.control.cancel"), variant: "secondary", size: "sm", attrs: { "data-conn-step": "cancelled" } })}${renderButton({ label: uiText.text("workbench.service-connection-specimens.start-over"), variant: "ghost", size: "sm", attrs: { "data-conn-step": "reset" } })}</div>
  </div>`;
  return `${list}${figure(uiText.text("workbench.service-connection-specimens.try-screen-reader-hears-each-step"), live)}`;
}

function cardsSpecimen(readText: Say, markFor: (id: string) => string): string {
  const github = markFor("github"), model = markFor("model-api"), image = model;
  const connected = uiText.text("workbench.service-connection-specimens.name-connected-account", { name: "GitHub", account: "yijunw0212" });
  const ask = renderConnectionCard({ mark: github, state: "ask", title: uiText.text("workbench.service-connection-specimens.read-git-hub-notifications-connect-git-hub-first"), reason: uiText.text("workbench.service-connection-specimens.carries-once-connected"), connected, action: primary(uiText.text("workbench.service-connection-specimens.connect-name", { name: "GitHub" })) });
  const expired = renderConnectionCard({ mark: github, state: "ask", title: uiText.text("workbench.service-connection-specimens.git-hub-sign-expired-stopped-after-page-2"), reason: uiText.text("workbench.service-connection-specimens.after-signing-carries-page-3-not-start"), connected, action: primary(uiText.text("workbench.service-connection-specimens.sign-again-account", { account: "yijunw0212" })) });
  const busy = renderConnectionCard({ mark: image, state: "running", title: uiText.text("workbench.service-connection-specimens.cover-needs-image-model"), reason: uiText.text("workbench.service-connection-specimens.just-one-key-come-back-here-prompt-kept"), connected: "",
    body: `${steps(readText, keySteps(), 1, "running")}${feedback(running(uiText.text("workbench.service-connection-specimens.asking-image-model-one-line-reply")), uiText.text("workbench.service-connection-specimens.usually-few-seconds-closing-fine-checks-again-when"))}` });
  const refused = renderConnectionCard({ mark: model, state: "failed", title: uiText.text("workbench.service-connection-specimens.summary-needs-text-model"), reason: uiText.text("workbench.service-connection-specimens.just-one-key-carries-writing-once-connected-items"), connected: "",
    body: `${steps(readText, keySteps(), 0, "failed")}${keyField(readText, true)}`, action: primary(uiText.text("workbench.service-connection-specimens.save-check")) });
  const cancelled = renderConnectionCard({ mark: github, state: "cancelled", title: uiText.text("workbench.service-connection-specimens.name-not-connected", { name: "GitHub" }), reason: uiText.text("workbench.service-connection-specimens.waits-here-what-wrote-kept"), connected, action: primary(uiText.text("workbench.service-connection-specimens.connect-again")) });
  const choose = renderConnectionCard({ mark: github, state: "choose", title: uiText.text("workbench.service-connection-specimens.which-git-hub-account"), reason: uiText.text("workbench.service-connection-specimens.both-connected-they-see-different-repositories"), connected,
    body: `<div class="mw-choice-group" role="group" aria-label="${escapeHtml(uiText.text("workbench.service-connection-specimens.accounts"))}">${[
      uiText.text("workbench.service-connection-specimens.account-personal-sees-count-count", { account: "yijunw0212", count: 12 }),
      uiText.text("workbench.service-connection-specimens.account-team-sees-count-count-molis-ai", { account: "molis-bot", count: 40 }),
    ].map((label) => renderChoice({ label, icon: "user" })).join("")}</div>${renderCheckbox({ label: uiText.text("workbench.service-connection-specimens.use-project-now"), checked: true })}` });
  const done = renderConnectionCard({ mark: github, state: "done", title: "", reason: "", connected });
  const live = renderConnectionCard({ mark: github, state: "ask", title: uiText.text("workbench.service-connection-specimens.read-git-hub-notifications-connect-git-hub-first"), reason: uiText.text("workbench.service-connection-specimens.carries-once-connected"), connected,
    body: `${steps(readText, signInSteps(), 0, "running")}<div class="settings-connector-feedback" role="status" data-conn-card-say="${escapeHtml(uiText.text("workbench.service-connection-specimens.seeing-what-account-can-do", { account: "yijunw0212" }))}">${running(uiText.text("workbench.service-connection-specimens.waiting-sign-name-browser", { name: "GitHub" }))}<p>${escapeHtml(uiText.text("workbench.service-connection-specimens.sign-agree-come-back-here-yourself-closing-page"))}</p></div>`, action: primary(uiText.text("workbench.service-connection-specimens.connect-name", { name: "GitHub" }), { "data-conn-card-go": "" }) });
  const tryIt = `<div class="mw-conn-board__try" data-conn-card-demo>${live}<div class="mw-catalog__row">${renderButton({ label: uiText.text("workbench.service-connection-specimens.start-over"), variant: "ghost", size: "sm", attrs: { "data-conn-card-reset": "" } })}</div></div>`;
  return `<div class="mw-conn-board__cards">${figure(uiText.text("workbench.service-connection-specimens.not-started"), ask)}${figure(uiText.text("workbench.service-connection-specimens.sign-expired"), expired)}${figure(uiText.text("workbench.service-connection-specimens.choosing-account"), choose)}${figure(uiText.text("workbench.service-connection-specimens.connecting-card"), busy)}${figure(uiText.text("workbench.service-connection-specimens.key-refused"), refused)}${figure(uiText.text("workbench.service-connection-specimens.sign-cancelled"), cancelled)}${figure(uiText.text("workbench.service-connection-specimens.connected-folded-into-one-line"), done)}</div>${figure(uiText.text("workbench.service-connection-specimens.try-card-folds-into-one-line-once-connected"), tryIt)}`;
}

/** The use matrix (§13.7 ①B) with sample services: connected ones work, the rest say 「要先连」; narrow the board to see the lists. */
function usesSpecimen(markFor: (id: string) => string): string {
  const uses = (["source_pull", "document_import", "assistant_read", "web_search", "category"] as const).map((id) => ({ id, label: uiText.text(USE_WORD[id]) }));
  const row = (id: string, name: string, connected: boolean, can: readonly string[]) => ({ id, name, mark: markFor(id),
    cells: Object.fromEntries(can.map((use) => [use, connected ? "ready" as const : "connect" as const])) });
  return renderConnectionUseMatrix({ label: uiText.text("workbench.connection-uses.by-use"), uses, connectHref: (id) => `#svc-${id}`, rows: [
    row("github", "GitHub", true, ["source_pull", "assistant_read", "category"]),
    row("notion", "Notion", true, ["source_pull", "document_import", "assistant_read", "category"]),
    row("gmail", "Gmail", false, ["source_pull", "assistant_read", "category"]),
    row("linear", "Linear", false, ["source_pull", "category"]),
    row("brave-search", "Brave Search", false, ["web_search"]),
  ] });
}

/** The section the board places after 插件行视图: three specimens, each part in its states. */
export function renderServiceConnectionSection(readText: Say, markUri?: (id: string) => string | undefined): string {
  const markFor = (id: string) => renderConnectorMark(id, escapeHtml, { mark_uri: markUri?.(id) });
  return `<section class="mw-catalog__section" id="service-connections" data-primitive="service-connections"><h2>${escapeHtml(uiText.text("workbench.service-connection-specimens.service-connections"))}</h2>
    <div class="mw-catalog__specimens">
      ${figure(uiText.text("workbench.service-connection-specimens.service-row-that-opens-place-press-row-button"), rowsSpecimen(readText, markFor))}
      ${figure(uiText.text("workbench.service-connection-specimens.step-progress-which-step-how-many-doing-what"), progressSpecimen(readText))}
      ${figure(uiText.text("workbench.service-connection-specimens.place-connect-card-connect-where-connection-missing"), cardsSpecimen(readText, markFor))}
      ${figure(uiText.text("workbench.service-connection-specimens.uses-matrix"), usesSpecimen(markFor))}
    </div>
  </section>`;
}

/** The board's own layout for the section (the parts' styles come first); the cards sit in a column as narrow as a conversation. */
export const SERVICE_CONNECTION_SECTION_STYLES = SERVICE_CONNECTION_PART_STYLES
  + `.mw-catalog__specimen:has(.connection-uses){grid-column:1/-1}.mw-catalog__specimen .connection-uses{max-width:860px}.mw-catalog .connection-uses .mw-table-wrap{width:100%}`
  + `.mw-conn-board__rows{max-width:760px}.mw-conn-board__rows .settings-connector-catalog{display:grid;gap:24px;padding-top:0}`
  + `.mw-conn-board__states{display:grid;gap:8px;margin:0;padding:0;list-style:none}.mw-conn-board__states>li{display:grid;grid-template-columns:96px minmax(0,1fr);align-items:center;gap:12px;min-width:0}.mw-conn-board__states>li>span:first-child{color:var(--muted);font-size:12px}`
  + `.mw-conn-board__try{display:grid;gap:12px;max-width:560px;padding:16px;border-radius:var(--r-card);background:var(--surface-soft)}`
  + `.mw-conn-board__cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,320px),1fr));gap:24px;align-items:start}`
  + `@media (max-width:760px){.mw-conn-board__states>li{grid-template-columns:minmax(0,1fr);gap:4px}}`;

/** The section's program, written in `src/browser/board/service-connection-section.ts` and bundled into `dist/` when the package builds. */
export const SERVICE_CONNECTION_SECTION_SCRIPT = readFileSync(new URL("./board-service-connection-section.js", import.meta.url), "utf8").trim();

/**
 * The component board's 原处的连接卡 · 平台区域版 (specs/assistant-service-connections/spec.md §13.5): the card the shell draws outside a
 * plugin page's frame, in every stage, at the wide step (560 × 344) and the narrow one (375 × 432), its folded line, and the same card
 * under an Assistant result. Drawn with the card's own markup (`connectionNeedHtml`), so the specimens are what a page shows. Marked for
 * the D track's review. Where it differs from #1862's 原处的连接卡 (in 服务连接) is in §13.5's
 * 「与 #1862 标本的对应」. The services, accounts and the plugin's reason are sample data; nothing goes anywhere.
 */
type View = Omit<ConnectionNeedView, "read"> & { read: NonNullable<ConnectionNeedView["read"]> };

const SLOT = { kind: "slot", slot_id: "github", record_key: "specimen-source-1" } as const;
const IMAGE = { kind: "image", slot_id: "openai", base_url: "https://api.openai.com/v1" } as const;
const ACCOUNTS = [
  { connection_id: "specimen-a", account_label: "yijunw0212", display_name: "GitHub" },
  { connection_id: "specimen-b", account_label: "molis-bot", display_name: "GitHub" },
];

function connectionNeedView(stage: View["stage"], read: View["read"], more: Partial<View> = {}, target: UiConnectionNeedTarget | null = SLOT): View {
  return { stage, read, note: "", danger: false, busy: false, answered: false, accounts: [], ...(target ? { target } : {}), ...more };
}

/** One card as the shell holds it: a fixed width, the height that width gets (or the folded line's), the card's markup inside. */
function connectionNeedCard(readText: Say, owner: string, entry: View, width: number): string {
  const height = entry.stage === "line" ? CONNECTION_NEED_HEIGHTS.line : width < 480 ? CONNECTION_NEED_HEIGHTS.narrow : CONNECTION_NEED_HEIGHTS.wide;
  return `<div class="mw-platform-area connection-need-area" data-connection-need-specimen="${entry.stage}" data-stage="${entry.stage}" style="width:${width}px;height:${height}px">${connectionNeedHtml(readText, owner, entry)}</div>`;
}

function connectionNeedFigure(_L: Say, caption: string, body: string): string {
  return `<figure class="mw-catalog__specimen"><figcaption>${escapeHtml(caption)}</figcaption><div class="mw-cn-board__stage">${body}</div></figure>`;
}

/** The section the board places after 平台区域. */
export function renderConnectionNeedSection(readText: Say): string {
  const samplePlugin = uiText.text("workbench.connection-need-specimens.sample-plugin");
  const images = uiText.text("workbench.connection-need-specimens.images");
  const github = { service_title: "GitHub", reason: readText("workbench.catalog-board.wb.cn-source-reason"), connection: null };
  const signedIn = { ...github, connection: { label: "yijunw0212" } };
  const imageModel = { service_title: readText("workbench.catalog-board.wb.cn-image-model"), origin: "https://api.openai.com", connection: null };
  const stages: Array<[string, string, View]> = [
    [uiText.text("workbench.connection-need-specimens.no-account-yet-sign-browser"), samplePlugin, connectionNeedView("ask", github)],
    [uiText.text("workbench.connection-need-specimens.accounts-exist-which-one-uses"), samplePlugin, connectionNeedView("choose", github, { accounts: ACCOUNTS })],
    [uiText.text("workbench.connection-need-specimens.waiting-browser-sign"), samplePlugin, connectionNeedView("running", github, { auth: { url: "https://github.com/login/oauth/authorize" } })],
    [uiText.text("workbench.connection-need-specimens.service-key-saved-only-after-check"), "Linear", connectionNeedView("key", { service_title: "Linear", connection: null })],
    [uiText.text("workbench.connection-need-specimens.image-service-key-sent-one-address-only"), images, connectionNeedView("paste", imageModel, { target: IMAGE })],
    [uiText.text("workbench.connection-need-specimens.key-refused-another-can-be-used"), images, connectionNeedView("refused", { ...imageModel, connection: { label: "OpenAI" } }, { target: IMAGE, accounts: ACCOUNTS.slice(0, 1), danger: true, note: uiText.text("workbench.connection-need-specimens.not-connected-nothing-changed-here-can-try-again") })],
    [uiText.text("workbench.connection-need-specimens.sign-expired"), samplePlugin, connectionNeedView("expired", signedIn, { accounts: ACCOUNTS.slice(1) })],
    [uiText.text("workbench.connection-need-specimens.account-turned-off"), samplePlugin, connectionNeedView("disabled", signedIn, { accounts: ACCOUNTS.slice(1) })],
    [uiText.text("workbench.connection-need-specimens.signed-another-account"), samplePlugin, connectionNeedView("other", signedIn, { other: { label: "molis-bot" } })],
    [uiText.text("workbench.connection-need-specimens.not-one-click-yet"), "Salesforce", connectionNeedView("unsupported", { service_title: "Salesforce", connection: null })],
  ];
  const lines = [
    connectionNeedCard(readText, samplePlugin, connectionNeedView("line", github, { answered: true, line: uiText.text("workbench.connection-need-specimens.name-connected-account", { name: "GitHub", account: "yijunw0212" }) }), 560),
    connectionNeedCard(readText, samplePlugin, connectionNeedView("line", github, { answered: true, line: uiText.text("workbench.connection-need-specimens.not-connected-nothing-changed-here") }), 560),
    connectionNeedCard(readText, samplePlugin, connectionNeedView("line", github, { line: uiText.text("workbench.connection-need-specimens.not-connected") }), 375),
  ].join("");
  const assistant = `<div class="mw-platform-area connection-need-area assistant-connection-need" data-connection-need-specimen="assistant" data-stage="ask" style="width:400px">${connectionNeedHtml(readText, uiText.text("workbench.connection-need-specimens.assistant"), connectionNeedView("ask", { service_title: "GitHub", connection: null }, {}, null))}</div>`;
  return `<section class="mw-catalog__section" id="connection-need" data-primitive="connection-need"><h2>${escapeHtml(uiText.text("workbench.connection-need-specimens.connection-card-place-platform-area"))}</h2>
    <div class="mw-catalog__specimens">
      ${stages.map(([caption, owner, entry]) => connectionNeedFigure(readText, caption, connectionNeedCard(readText, owner, entry, 560) + connectionNeedCard(readText, owner, entry, 375))).join("\n      ")}
      ${connectionNeedFigure(readText, uiText.text("workbench.connection-need-specimens.folded-into-one-line-connected-cancelled-asked-again"), lines)}
      ${connectionNeedFigure(readText, uiText.text("workbench.connection-need-specimens.same-card-under-assistant-result"), assistant)}
    </div>
  </section>`;
}

/** The letter card (S-plugin-letter-card) as the shell draws it: ready to send, no mailbox yet, and a send nobody confirmed. The letter is sample data; nothing is sent. */
export function renderLetterCardSection(readText: Say): string {
  const account = { label: "hello@riverside.example" }, view = (stage: LetterCardView["stage"], more: Partial<LetterCardView> = {}): LetterCardView => ({ stage, note: "", accounts: [account], chosen: 0, recipients: ["terrace@venue.example"], services: [{ service_id: "gmail", title: "Gmail" }], ...more });
  const card = (entry: LetterCardView) => `<div class="mw-platform-area letter-area" data-letter-specimen="${entry.stage}" style="width:360px;height:${LETTER_CARD_HEIGHTS.narrow}px">${letterCardHtml(readText, entry)
    .replaceAll('id="letter-to"', "").replaceAll('for="letter-to"', "").replace(/(data-letter="to"[^>]*>)/u, "$1terrace@venue.example")}</div>`;
  return `<section class="mw-catalog__section" id="letter-card" data-primitive="letter-card"><h2>${escapeHtml(uiText.text("workbench.letter-card.board-title"))}</h2>
    <div class="mw-cn-board__stage">${card(view("ready"))}${card(view("none", { accounts: [] }))}${card(view("unsure", { note: uiText.text("workbench.letter-card.outcome-unknown") }))}</div></section>`;
}

/** The board's layout for the section; the card's own styles are the shell's. */
export const CONNECTION_NEED_SECTION_STYLES = CONNECTION_NEED_AREA_STYLES + LETTER_AREA_STYLES
  + `.mw-cn-board__stage{display:flex;flex-wrap:wrap;align-items:flex-start;gap:16px;max-width:100%;overflow-x:auto;padding:16px;border-radius:var(--r-card);background:var(--paper);box-shadow:inset 0 0 0 1px var(--line)}`
  + `.mw-cn-board__stage>.mw-platform-area{flex:none}`;

/**
 * The component board's 原处的安装单 · 平台区域版 (specs/plugin-builder-upgrade/spec.md §7.0; design in docs/design/studio-package-install):
 * the sheet the shell draws outside a plugin page's frame when the page offers a package, in every stage, at 720px, 560px and
 * the narrow step (375px). Drawn with the sheet's own markup (`packageInstallHtml`) at the height
 * the shell gives it (`packageInstallHeight`), so the specimens are what a page shows. Four board parts are new with it: the sheet, the
 * permission tile, the chip and the three steps. The plugin, its publisher and its reasons are sample data; nothing is installed.
 */

const row = (permission: string, reason: string, more: Partial<PackageInstallPermission> = {}): PackageInstallPermission =>
  ({ permission, reason, fresh: false, ...more });

function sample(more: Partial<PackageInstallSheet> = {}): PackageInstallSheet {
  const s = uiText.text;
  return { preview_id: "specimen", already_installed: false, plugin_id: "ac5bc63a-9ccd-4c70-a340-730fbb917e5a", name: s("workbench.package-install-specimens.meeting-check-in"), replacing: false,
    runtime_scope: "project", publisher: { label: "molis-samples" },
    permissions: [row("storage:private", ""), row("network:calendar.example.com", "")],
    jobs: [{ reason: s("workbench.package-install-specimens.monday-reminder-to-import-the-list") }], ...more };
}

const installView = (stage: PackageInstallView["stage"], sheet: PackageInstallSheet | null, more: Partial<PackageInstallView> = {}): PackageInstallView =>
  ({ stage, sheet, step: 1, note: "", busy: false, answered: false, ...more });

/** One sheet as the shell holds it: a fixed width, the height that width and its rows get, the sheet's markup inside. */
function installCard(readText: Say, entry: PackageInstallView, width: number): string {
  return `<div class="mw-platform-area install-sheet" data-install-sheet-specimen="${entry.stage}"${entry.sheet?.origins ? " data-specimen-addresses" : ""} data-stage="${entry.stage}" style="width:${width}px;height:${packageInstallHeight(entry, width)}px">${packageInstallHtml(readText, uiText.text("workbench.package-install-specimens.plugin-studio"), entry)}</div>`;
}

const packageInstallFigure = (caption: string, body: string) => `<figure class="mw-catalog__specimen"><figcaption>${escapeHtml(caption)}</figcaption><div class="mw-is-board__stage">${body}</div></figure>`;

/** The section the board places after 原处的连接卡. */
export function renderPackageInstallSection(readText: Say): string {
  const s = uiText.text, first = sample();
  const upgrade = sample({ replacing: true, replacing_author: "Calendar Studio", jobs: [], permissions: [row("storage:private", ""), row("secret:calendar-token", ""),
    row("model:invoke", s("workbench.package-install-specimens.group-absence-reasons"), { fresh: true })] });
  // The most a package asks for that a sheet shows today: its own data, a site with its reason, any public page, a saved key, the model.
  const most = sample({ permissions: [row("storage:private", ""), row("network:calendar.example.com", s("workbench.package-install-specimens.read-meetings-in-your-calendar")),
    row("materials:fetch", s("workbench.package-install-specimens.open-agenda-pages")), row("secret:calendar-token", ""),
    row("model:invoke", s("workbench.package-install-specimens.group-absence-reasons"))] });
  // An upgrade that reaches thirteen sites, folded on the tile's last line and opened whole from it, and one service with the person's
  // account, one address of it new.
  const sites = sample({ replacing: true, jobs: [], permissions: [
    ...["calendar.example.com", "api.calendar.example.com", "uploads.calendar.example.com", "status.calendar.example.com", "example-cdn.net",
      "auth.calendar.example.com", "rooms.calendar.example.com", "people.example.com", "files.example.com", "maps.example.com",
      "translate.example.com", "events.example.org", "hooks.example.org"]
      .map(host => row(`network:${host}`, s("workbench.package-install-specimens.read-meetings-in-your-calendar")))],
    origins: [{ title: s("workbench.package-install-specimens.meeting-check-in"), origins: ["https://mail.example.com", "https://files.example.com"], added: ["https://files.example.com"] }] });
  const nothing = sample({ permissions: [], jobs: [] });
  // A package from someone else (its author is the package's own words, after the chips) with a permission of its own (「它说：」).
  const home = sample({ runtime_scope: "home", publisher: { label: s("workbench.package-install-specimens.molis-samples") },
    permissions: [row("storage:private", ""), row("meetings:write", s("workbench.package-install-specimens.save-check-ins-to-meeting-notes"))] });
  // Nothing of this UUID installed, but an earlier uninstall kept its data and agreements: other content takes them over.
  const leftBehind = sample({ replacing_author: "Calendar Studio", takes_over_uninstalled: { data_kept: true, agreements_kept: true }, permissions: [row("storage:private", "")] });
  const elsewhere = sample({ installed_elsewhere: true, permissions: [row("storage:private", "")] });
  const stages: Array<[string, PackageInstallView, number[]]> = [
    [s("workbench.package-install-specimens.first-install-into-the-project"), installView("review", first), [720, 560, 375]],
    [s("workbench.package-install-specimens.upgrade-one-more-permission-asked"), installView("review", upgrade), [720, 375]],
    [s("workbench.package-install-specimens.into-the-personal-space"), installView("review", home), [720, 375]],
    [s("workbench.package-install-specimens.takes-over-uninstalled"), installView("review", leftBehind), [720, 375]],
    [s("workbench.package-install-specimens.already-installed-elsewhere"), installView("review", elsewhere), [720, 375]],
    [s("workbench.package-install-specimens.asks-for-the-most"), installView("review", most), [720, 375]],
    [s("workbench.package-install-specimens.reaches-sites-and-an-account"), installView("review", sites), [720, 375]],
    [s("workbench.package-install-specimens.asks-for-nothing"), installView("review", nothing), [720, 375]],
    [s("workbench.package-install-specimens.installing-three-steps"), installView("working", first, { busy: true }), [720, 375]],
    [s("workbench.package-install-specimens.installed"), installView("done", first, { answered: true, openable: true }), [720, 375]],
    [s("workbench.package-install-specimens.not-installed-where-it-stopped"), installView("failed", first, { step: 2, failure: s("workbench.package-install-specimens.the-plugin-would-not-start") }), [720, 375]],
  ];
  const small = installCard(readText, installView("loading", null), 560) + installCard(readText, installView("line", first, { answered: true, line: s("workbench.package-install-specimens.kept-for-later-line") }), 560);
  return `<section class="mw-catalog__section" id="install-sheet" data-primitive="install-sheet"><h2>${escapeHtml(s("workbench.package-install-specimens.install-sheet-in-place-platform-area"))}</h2>
    <div class="mw-catalog__specimens">
      ${stages.map(([caption, entry, widths]) => packageInstallFigure(caption, widths.map(width => installCard(readText, entry, width)).join(""))).join("\n      ")}
      ${packageInstallFigure(s("workbench.package-install-specimens.checking-the-package-folded-into-one-line"), small)}
    </div>
  </section>`;
}

/** The board's layout for the section; the sheet's own styles are the shell's. */
export const PACKAGE_INSTALL_SECTION_STYLES = PACKAGE_INSTALL_AREA_STYLES
  + `.mw-is-board__stage{display:flex;flex-wrap:wrap;align-items:flex-start;gap:16px;max-width:100%;overflow-x:auto;padding:16px;border-radius:var(--r-card);background:var(--desk);box-shadow:inset 0 0 0 1px var(--line)}`
  + `.mw-is-board__stage>.mw-platform-area{flex:none}`;
