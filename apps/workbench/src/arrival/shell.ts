import { FRAME_VISIBILITY_RELAY_SCRIPT, UI_REQUEST_CLIENT_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { ACCOUNT_CLIENT_SCRIPT } from "../scripts/account.js";
import { t as uiText, escapeHtml, icon, renderEmpty, renderSpinner, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ARRIVAL_MOTION_CLIENT_SCRIPT, renderCaption, renderIconSprite, renderWordmark, THEME_BOOTSTRAP_SCRIPT } from "@molis-ai/molis-work-design-system";
import { homePluginSideTabs } from "../home-plugin-navigation.js";
import { renderSidePanel, renderSideStrip, SIDE_PANEL_SCRIPT, SIDE_PANEL_STYLES } from "../side-panel.js";
import { ACCOUNT_REGISTRATION_BODY, NO_FAVICON_LINK, renderShellEnvironmentBadge, renderWorkbenchDocument } from "../document-shell.js";
import { createWorkbenchLocale } from "../i18n.js";
import { renderInlinePageText, renderLanguageHead, type InlinePageText } from "../language-resource.js";
import { appearanceClientTag, appearanceHead, type WorkbenchAppearance, type WorkbenchAppearancePorts } from "../appearance-document.js";
import { renderAppearanceNotice } from "../settings-appearance.js";
import { LOGIN_PROVIDER_MARKS } from "./login-provider-marks.js";
import { LOGIN_ENTRY_STYLES } from "../styles/login-entry.js";

/**
 * The frame every arrival screen shares: a titlebar, a stage and the resident bottom bar on the desk. A screen is
 * what goes inside the stage and the bar's three blocks; the frame itself never moves (specs/archive/project-arrival-flow).
 */
export interface ArrivalShellPrimitives {
  accountRegistration?: boolean;
  environmentName?(): "dev" | "test" | undefined;
  readText(text: string, values?: Record<string, string | number>): string;
  escapeHtml(value: unknown): string;
  icon(name: PluginIconName): string;
  htmlLang(): string;
  renderIconSprite(): string;
  controlTokenMeta(token: string): string;
  /** The theme preference, and the native window's safe insets. Runs before the first paint. */
  themeBootstrapScript: string;
  visualFoundationClientScript: string;
  appearance?: WorkbenchAppearancePorts;
}

/** What the chooser needs besides the frame: dates in the person's language. */
export interface ArrivalPrimitives extends ArrivalShellPrimitives {
  dateTimeLocale(): string;
}

type ArrivalScreen = "chooser" | "opening" | "welcome" | "onboard" | "update";

interface ArrivalTitlebarOptions {
  /** The chooser keeps the account/space switcher available before opening a project. */
  account?: boolean;
  /** The AI caption sits beside the wordmark on the chooser only. */
  caption?: boolean;
  /** The account, capabilities, settings and the right side's tabs; the opening has none of them. */
  tools?: boolean;
  /** The background tasks as a tab of the right side, where the screen reads them (the chooser). */
  tasks?: boolean;
  /** Welcome's way to switch the theme before anything else is set. */
  theme?: boolean;
}

interface ArrivalDocumentOptions {
  eventCursor?: string;
  ownerText?: readonly InlinePageText[];
  title: string;
  screen: ArrivalScreen;
  /** What the body carries for tests and styles (`data-arrival`, `data-onboarding-mode`, …). */
  bodyAttrs?: string;
  controlToken: string;
  titlebar: ArrivalTitlebarOptions;
  /** Rendered into the stage and bar by the screen. */
  stage: string;
  bar: string;
  /** Rendered after the frame: templates, dialogs. */
  after?: string;
  /** The scripts of this screen, in order, already joined. */
  scripts: string;
}

function caption() {
  return renderCaption({ label: uiText.text("workbench.shell.pause-title-animation"), playLabel: uiText.text("workbench.shell.play-title-animation"), title: uiText.text("workbench.shell.click-pause-play") });
}

export function createArrivalShell(p: ArrivalShellPrimitives) {
  const { escapeHtml, icon } = p;

  function tools(options: ArrivalTitlebarOptions, sideStrip: string): string {
    const link = (path: string, glyph: PluginIconName, label: string, aria: string) =>
      `<a class="mw-btn mw-btn--ghost mw-btn--md" data-slot="button" href="${path}" aria-label="${escapeHtml(aria)}">${icon(glyph)}<span data-slot="button-label">${escapeHtml(label)}</span></a>`;
    const theme = options.theme
      ? `<span class="arrival-theme"><button class="mw-btn mw-btn--ghost mw-btn--md" data-slot="button" type="button" id="cx-theme" aria-label="${uiText("workbench.shell.switch-theme")}">${icon("switch")}<span data-slot="button-label">${uiText("workbench.shell.switch-theme")}</span></button></span>` : "";
    const global = options.tools === false ? "" : `<span class="arrival-global">${link("/settings/kit", "sparkles", uiText.text("workbench.shell.capabilities"), uiText.text("workbench.shell.open-capabilities"))}${link("/settings/appearance", "settings", uiText.text("workbench.shell.settings"), uiText.text("workbench.shell.open-system-settings"))}${sideStrip}</span>`;
    const account = options.account ? `<button class="mw-btn mw-btn--ghost mw-btn--md" data-slot="button" type="button" data-account-link aria-label="${uiText("workbench.shell.account")}">${icon("user")}<span data-slot="button-label" data-personal-name>${uiText("workbench.shell.not-signed")}</span></button>` : "";
    return `<nav class="arrival-tools" aria-label="${uiText("workbench.shell.everywhere")}">${theme}${account}${global}</nav>`;
  }

  /** The titlebar: the mark and its wordmark, the caption on the chooser, and what is within reach on the right. */
  function titlebar(options: ArrivalTitlebarOptions, sideStrip: string): string {
    const drag = ' data-tauri-drag-region="deep"';
    return `<header class="arrival-titlebar" data-region="titlebar"${drag}><span class="arrival-brand"${drag}>${icon("brand")}${renderWordmark()}</span>${options.caption ? caption() : ""}<span class="arrival-spacer"${drag}></span>${tools(options, sideStrip)}</header>`;
  }

  /** The bar: three blocks on the desk. The center is a whole element (the Assistant's island, or a status). */
  function bar(options: { kind: string; start?: string; center?: string; end?: string }): string {
    return `<div class="workbench-bar arrival-bar" data-dock data-bar="${escapeHtml(options.kind)}" aria-label="${uiText("workbench.shell.bottom-bar")}"><div class="bar-start">${options.start ?? ""}</div>${options.center ?? '<div class="bar-center"></div>'}<div class="bar-end">${options.end ?? ""}</div></div>`;
  }

  function document(options: ArrivalDocumentOptions): string {
    const sideTabs = options.titlebar.tools === false ? [] : homePluginSideTabs();
    const sideViews = { projectTools: false, tasks: options.titlebar.tools !== false && options.titlebar.tasks === true };
    const hasSide = sideTabs.length > 0 || sideViews.tasks;
    const side = hasSide ? renderSidePanel(p, sideTabs, sideViews) : "";
    const sideStrip = hasSide ? renderSideStrip(p, sideTabs, sideViews) : "";
    const appearance = p.appearance?.current();
    return `<!doctype html>
<html lang="${p.htmlLang()}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  ${NO_FAVICON_LINK}
  ${p.controlTokenMeta(options.controlToken)}${options.eventCursor ? `<meta name="molis-work-event-cursor" content="${escapeHtml(options.eventCursor)}">` : ""}
  <title>${escapeHtml(options.title)}</title>
  ${renderInlinePageText(options.ownerText ?? [])}${renderLanguageHead(p.htmlLang())}
  <script>${p.themeBootstrapScript}</script>
  <link rel="stylesheet" href="/assets/molis-work-arrival.css">${appearanceHead(appearance)}
  ${hasSide ? `<style>${SIDE_PANEL_STYLES}body.immersive-workbench.arrival-page{--desktop-titlebar-height:var(--arrival-titlebar-h)}</style>` : ""}
</head>
<body${p.accountRegistration ? ACCOUNT_REGISTRATION_BODY : ''} class="arrival-page immersive-workbench" data-arrival="${options.screen}"${options.bodyAttrs ?? ""}>
  ${p.renderIconSprite()}
  <div class="arrival" data-workspace data-screen="${options.screen}">
    ${titlebar(options.titlebar, sideStrip)}
    ${options.stage}
    ${options.bar}
    ${side}
  </div>
  ${options.after ?? ""}${renderAppearanceNotice(appearance)}${renderShellEnvironmentBadge(p.environmentName?.())}
  <script>${options.scripts}${options.screen === "chooser" ? ACCOUNT_CLIENT_SCRIPT : ""}${sideTabs.length ? FRAME_VISIBILITY_RELAY_SCRIPT : ""}${hasSide ? SIDE_PANEL_SCRIPT : ""}</script>${appearanceClientTag(appearance)}
</body>
</html>`;
  }

  return { bar, document, caption, wordmark: () => renderWordmark() };
}

/**
 * The same workbench document and account controls, without opening an anonymous business Home. This document only stands in
 * for the address while the account is not there yet (signing in, switching, not ready), so 「重试」 opens the address again: a
 * navigation to a fresh entry document with a fresh page proof, never a reuse of the one a failed attachment may have spent.
 */
export function renderPersonalAccountEntry(controlToken: string, message?: string,
  locale: Pick<ReturnType<typeof createWorkbenchLocale>, "htmlLang"> = createWorkbenchLocale(() => "zh"), nativeBootstrap = "", installationLogin = false, environmentName?: "dev" | "test", appearance?: WorkbenchAppearance): string {
  return renderWorkbenchDocument({lang: locale.htmlLang(), title: "Molis Work",
    body_attributes: {class: "arrival-page immersive-workbench", "data-arrival": "welcome", "data-account-entry": true},
    head_html: `<meta name="molis-work-page-session" content="${escapeHtml(controlToken)}"><script>${THEME_BOOTSTRAP_SCRIPT}${nativeBootstrap}</script><link rel="stylesheet" href="/assets/molis-work-arrival.css">${appearanceHead(appearance)}<style>${LOGIN_ENTRY_STYLES}</style>`,
    body_html: `${renderIconSprite()}<div class="arrival login-page" data-screen="welcome">
      <header class="arrival-titlebar" data-region="titlebar" data-tauri-drag-region="deep"><span class="arrival-brand" data-tauri-drag-region="deep">${icon("brand")}</span></header>
      <main class="arrival-stage"><div class="stage-single"><div class="stage-sheet opening login-layout">
        <div class="opening-glow" aria-hidden="true"></div>
        <div class="opening-copy">
          <span class="login-rule" aria-hidden="true"></span>
          <div class="opening-caption">${caption()}</div>
          <h1 class="ob-greeting-wordmark">${renderWordmark()}</h1>
        </div>
        <div class="login-body">
          ${LOGIN_PROVIDER_MARKS}
          <template data-login-mark="login">${icon("key")}</template>
          <template data-login-mark="signup">${icon("mail")}</template>
          <template data-login-mark="phone">${icon("message")}</template>
          <template data-login-mark="submit">${icon("arrow")}${renderSpinner()}</template>
          <p role="status" data-account-entry-status>${escapeHtml(message ?? uiText.text("workbench.shell.opening-sign-in"))}</p>
          <button type="button" class="mw-btn mw-btn--secondary" data-account-entry-retry${message ? "" : " hidden"}>${escapeHtml(uiText.text("common.control.retry"))}</button>
          <button type="button" class="mw-btn mw-btn--primary" data-unified-account-link hidden>${uiText("workbench.account.sign")}</button>
        </div>
      </div></div></main>
    </div>${renderShellEnvironmentBadge(environmentName)}
      <script>${ARRIVAL_MOTION_CLIENT_SCRIPT}
        (() => {
          const mark = document.querySelector('.ob-greeting-wordmark [data-wordmark]');
          // A native WebView can pass through this entry again while it connects to the signed-in window.
          let continuing = false;
          try {
            if (${installationLogin || !!message}) sessionStorage.removeItem('molis-work:login-opening');
            else continuing = sessionStorage.getItem('molis-work:login-opening') === '1';
          } catch { /* Storage is optional. */ }
          mark.dataset.pace = 'ritual';
          molisArrival.settleWordmark(mark);
          if (continuing) {
            document.querySelector('.arrival').classList.remove('login-page');
            document.querySelector('.opening').classList.remove('login-layout');
          } else {
            // Group the existing letters on either side of the space in the brand name.
            const letters = [...mark.querySelectorAll('.mw-wordmark__l')];
            const split = 'Molis'.length;
            const first = document.createElement('span'), second = document.createElement('span');
            first.className = second.className = 'login-word';
            first.append(...letters.slice(0, split));
            second.append(...letters.slice(split + 1), mark.querySelector('.mw-wordmark__caret'));
            letters[split].classList.add('login-space');
            mark.replaceChildren(first, letters[split], second);
            if (${installationLogin} && !molisArrival.still()) {
              document.querySelector('.login-layout').classList.add('login-moving');
            }
          }
          molisArrival.mountCaption(document.querySelector('.opening-caption [data-caption]'));
        })();
      </script>
      <script>${UI_REQUEST_CLIENT_SCRIPT}${message ? `document.querySelector('[data-account-entry-retry]').onclick=()=>location.replace(location.pathname+location.search);` : installationLogin ? ACCOUNT_CLIENT_SCRIPT : `
      (() => {
        const status=document.querySelector('[data-account-entry-status]'),retry=document.querySelector('[data-account-entry-retry]');
        const start=async()=>{
          retry.hidden=true;
          try {
            if(document.documentElement.dataset.nativeDesktop==='true'){
              const state=await molisWorkRequest('/api/personal/status');
              if(state.identity && state.ready && state.browserSessionTicket){
                // One protocol for both desktop entries: attach only when the WebView still lacks the same browser session.
                const browser=await molisWorkRequest('/api/personal/status?browser=1');
                if(browser.identity?.userId!==state.identity.userId || browser.identity?.applicationId!==state.identity.applicationId){
                  await molisWorkRequest('/api/personal/native-attach?ticket='+encodeURIComponent(state.browserSessionTicket),{method:'POST',body:{}});
                }
                location.replace('/');
                return;
              }
            }
            const result=await molisWorkRequest('/api/personal/login',{control:true,body:{}});
            const url=new URL(result.loginUrl,location.origin);
            url.searchParams.set('accountEntry','1');
            location.replace(url.href);
          } catch(error) { molisWorkRequest.show(status,error);retry.hidden=false; }
        };
        const open=()=>navigator.locks?navigator.locks.request('molis-account-entry',start):start();
        retry.onclick=()=>location.replace(location.pathname+location.search);void open();
      })();`}</script>`});
}

/** Credential-free document for external entry; the next navigation uses the normal session rules. */
export function renderAccountSameOriginEntry(): string {
  return '<!doctype html><meta charset="utf-8"><title>Molis Work</title><script>location.replace(location.href)</script><noscript><a href="/">Molis Work</a></noscript>';
}

/** A failed page can be retried on the same URL even when the Workbench client cannot load. */
export function renderServiceUnavailablePage(lang: string): string {
  const title = uiText.text("workbench.http.service-unavailable");
  const notice = renderEmpty({
    icon: "circle-alert",
    className: "mw-empty--error",
    title,
    body: uiText.text("workbench.http.service-unavailable-next"),
    action: `<a class="mw-btn mw-btn--secondary mw-btn--lg" data-slot="button" href=""><span data-slot="button-label">${uiText("common.control.retry")}</span></a>`,
  });
  return renderWorkbenchDocument({
    lang,
    title: `${title} · Molis Work`,
    body_attributes: { class: "arrival-page immersive-workbench" },
    head_html: `<script>${THEME_BOOTSTRAP_SCRIPT}</script><link rel="stylesheet" href="/assets/molis-work-arrival.css">`,
    body_html: `${renderIconSprite()}<div class="arrival" data-screen="unavailable">
      <header class="arrival-titlebar" data-tauri-drag-region="deep"><span class="arrival-brand">${icon("brand")}${renderWordmark()}</span></header>
      <main class="arrival-stage"><div class="stage-single"><div class="stage-sheet">${notice}</div></div></main>
    </div>`,
  }, { languageScript: false });
}
