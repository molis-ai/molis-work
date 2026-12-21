// 65-0 · When this computer has no system sandbox: the person can knowingly let commands run anyway (D-28; the person's decision
// of 2026-12-20). A clickable specimen for the person to confirm before it is wired (development-workflow §5).
// Drawn with the product's own settings sheet (../kit/dist/settings.css, which carries the real 「命令执行」 section styles) and the
// catalog's real renderers (window.mwKit from ../kit/kit.js). Every time and grant is sample data; nothing is saved or run, and a
// timer stands in for the Host restarting its Agent runtime.
(() => {
  "use strict";
  const K = window.mwKit;
  const app = document.getElementById("app");
  const KEY = "molis-proto.command-sandbox-consent.v1";
  const LANGS = ["zh", "en", "ja"];
  const HTML_LANG = { zh: "zh-CN", en: "en", ja: "ja" };

  // ---------- Words: [中文, English, 日本語]. Product words reuse the workbench dictionary's wording where it already has them. ----------
  const W = {
    // prototype strip
    "p.title": ["65-0 定样 · 没有沙箱时的知情放行", "65-0 specimen · running commands without a sandbox", "65-0 試作 · サンドボックスなしでの実行許可"],
    "p.region": ["原型控制（不是产品界面）", "Prototype controls (not product UI)", "試作用の操作（製品 UI ではありません）"],
    "p.state": ["状态", "State", "状態"],
    "p.width": ["宽度", "Width", "幅"],
    "p.fit": ["铺满", "Fit", "全体"],
    "p.lang": ["语言", "Language", "言語"],
    "p.theme": ["外观", "Theme", "外観"],
    "p.light": ["浅", "Light", "ライト"],
    "p.dark": ["深", "Dark", "ダーク"],
    "p.reset": ["重来", "Reset", "リセット"],
    "st.present": ["有沙箱（Mac 一直如此）", "Sandbox available (always on a Mac)", "サンドボックスあり（Mac は常に）"],
    "st.missing": ["没有沙箱 · 还没允许", "No sandbox · not allowed", "サンドボックスなし · 未許可"],
    "st.saving": ["勾选后正在生效", "Applying after the tick", "チェック後に反映中"],
    "st.allowed": ["刚允许", "Just allowed", "許可した直後"],
    "st.later": ["已允许（之后再来看）", "Allowed (coming back later)", "許可済み（後日ふたたび開く）"],
    "st.revoked": ["刚撤回", "Just withdrawn", "取り消した直後"],
    "st.device": ["「这台电脑」范围里的这一条", "This entry under “This device”", "「この端末」範囲のこの項目"],
    "n.lead": ["按本人 2026-12-20 的决定：在「命令执行」里写明没有系统沙箱，勾选后生效；只对这台电脑、随时可撤回；放行后每条命令仍逐条问你。", "As decided on 2026-12-20: say plainly in Running commands that there is no system sandbox; a tick turns it on; this computer only, withdrawable any time; every command still asks.", "2026-12-20 の決定どおり：「コマンドの実行」でサンドボックスがないことを明示し、チェックで有効化。この端末のみ・いつでも取り消し可能・許可後もコマンドごとに確認。"],
    "n.parts": ["全部用组件板现有部件（设置行、状态标记、凹槽、勾选行、按钮），没有新增。", "Only existing catalog parts (setting row, status mark, well, check row, button); nothing new.", "カタログ既存の部品のみ（設定行・状態マーク・ウェル・チェック行・ボタン）。新規なし。"],
    "f.tag": ["示例数据", "Sample data", "サンプルデータ"],
    "f.project": ["报价助手", "Quote helper", "見積アシスタント"],
    "toast.nav": ["原型只画了「权限与放行」这一页", "Only the Permissions page is drawn", "試作では「権限と許可」のみ描画しています"],
    "toast.scope": ["原型只画了「这台电脑」和本空间两种范围", "Only “This device” and this space are drawn", "試作では「この端末」とこのスペースのみ描画しています"],
    // settings frame (same words as 105-1b and the product)
    "set.name": ["空间配置", "Space settings", "スペース設定"],
    "set.back": ["返回工作台", "Back to workbench", "ワークベンチに戻る"],
    "set.global": ["全局", "Global", "全体"],
    "set.space": ["本空间", "This space", "このスペース"],
    "set.close": ["关闭", "Close", "閉じる"],
    "nav.general": ["常规", "General", "一般"],
    "nav.folders": ["文件夹", "Folders", "フォルダー"],
    "nav.guidance": ["项目说明", "Project guidance", "プロジェクトガイド"],
    "nav.memory": ["项目记忆", "Project memory", "プロジェクトメモリ"],
    "nav.knowledge": ["项目资料", "Project knowledge", "プロジェクト資料"],
    "nav.plugins": ["插件", "Plugins", "プラグイン"],
    "nav.kit": ["能力包", "AI kits", "AIキット"],
    "nav.characters": ["角色", "Characters", "ロール"],
    "b.perm": ["权限与放行", "Permissions", "権限と許可"],
    "perm.lead": ["这里是你已经长期放行的事，以及它们是怎么来的。撤销后立刻生效，正在进行的也会停下。", "Everything you’ve allowed for the long term, and how it was allowed. Revoking takes effect right away, and anything in progress stops.", "長期的に許可したことと、その経緯の一覧です。取り消すとすぐに反映され、進行中のものも止まります。"],
    "perm.scope": ["范围", "Scope", "範囲"],
    "perm.all": ["全部", "All", "すべて"],
    "perm.device": ["这台电脑", "This device", "この端末"],
    "perm.home": ["所有空间", "All spaces", "すべてのスペース"],
    // 命令执行 (existing product words)
    "tier.section": ["命令执行", "Running commands", "コマンドの実行"],
    "tier.row": ["AI 在这个空间里运行命令", "When AI runs commands in this space", "このスペースで AI がコマンドを実行するとき"],
    "tier.cautious": ["谨慎", "Cautious", "慎重"],
    "tier.workspace": ["高效工作区", "Efficient workspace", "効率ワークスペース"],
    "tier.hint.cautious": ["每条命令都先问你；你长期允许过的那几条除外。", "Asks you before every command, except the ones you always allow.", "コマンドごとに事前に確認します。常に許可したものは除きます。"],
    "tier.hint.cautious.nosb": ["每条命令都先问你。", "Asks you before every command.", "コマンドごとに事前に確認します。"],
    "tier.hint.workspace": ["命令在系统沙箱里自动执行，不再逐条问。", "Commands run automatically in the system sandbox, without asking each time.", "コマンドはシステムサンドボックス内で自動実行され、毎回は確認しません。"],
    "tier.hint.paused": ["已选高效工作区，但这台电脑没有系统沙箱，所以每条命令仍然先问你。", "Efficient workspace is chosen, but this computer has no system sandbox, so every command still asks you first.", "効率ワークスペースを選択中ですが、この端末にはシステムサンドボックスがないため、コマンドごとに確認します。"],
    "tier.preview": ["换成高效工作区后：", "With Efficient workspace:", "効率ワークスペースにすると："],
    "tier.can": ["自动执行，但只能", "Runs by itself, but only", "自動実行されますが、範囲は次のとおり"],
    "tier.can.1": ["改动或删除这个空间文件夹里的文件", "Changes or deletes files inside this space's folders", "このスペースのフォルダー内のファイルを変更・削除する"],
    "tier.can.2": ["默认不联网", "No network by default", "既定では通信しない"],
    "tier.can.3": ["读不到密钥和 .env 这类文件", "Can't read keys or files like .env", "鍵や .env などのファイルは読めない"],
    "tier.ask": ["仍然逐条问你", "Still asks you each time", "引き続き毎回確認"],
    "tier.ask.1": ["要联网的", "Needs the network", "通信が必要なもの"],
    "tier.ask.2": ["要写空间以外的", "Writes outside the space", "スペース外に書き込むもの"],
    "tier.ask.3": ["要在沙箱外运行的", "Runs outside the sandbox", "サンドボックス外で実行するもの"],
    "tier.ask.4": ["推送、发布、上传这类对外的操作", "Pushing, publishing, uploading and other outward actions", "プッシュ・公開・アップロードなど外向きの操作"],
    "tier.back": ["改回「谨慎」马上生效，正在按这个设置自动执行的那一轮会停下。", "Switching back to Cautious takes effect at once; a turn running commands under this setting stops.", "「慎重」に戻すとすぐに反映され、この設定で自動実行中のターンは止まります。"],
    "tier.stricter": ["某个工作选了「改动前确认」或「只读协助」时，按更严的来。", "If a piece of work is set to Confirm before changes or Read-only help, the stricter one applies.", "作業が「変更前に確認」や「読み取りのみ」の場合は、より厳しいほうに従います。"],
    "tier.on": ["已改为高效工作区。", "Switched to Efficient workspace.", "効率ワークスペースに切り替えました。"],
    "tier.off": ["已改回谨慎。之后每条命令都先问你。", "Switched back to Cautious. Every command asks you first.", "慎重に戻しました。今後はコマンドごとに確認します。"],
    "undo": ["撤销", "Undo", "元に戻す"],
    // 本机系统沙箱
    "sb.row": ["本机系统沙箱", "System sandbox on this computer", "この端末のシステムサンドボックス"],
    "sb.ok": ["可用", "Available", "利用可能"],
    "sb.no": ["不可用", "Unavailable", "利用不可"],
    "sb.ok.hint": ["命令在里面执行时，写入、联网和密钥都按上面的范围拦住。", "Commands inside it are held to the limits above for writing, network and keys.", "この中で実行されるコマンドは、書き込み・通信・鍵について上記の範囲に制限されます。"],
    "sb.no.hint": ["没有它，AI 提出的命令都不能运行，你同意了也不行。", "Without it, no command AI proposes can run, even one you approve.", "これがないと、AI が提案したコマンドは承認しても実行できません。"],
    "sb.no.hint.on": ["没有它，命令只能在沙箱外运行。", "Without it, commands can only run outside a sandbox.", "これがないため、コマンドはサンドボックス外でのみ実行されます。"],
    // the consent (new copy)
    "c.title": ["仍要让 AI 运行命令吗？", "Let AI run commands anyway?", "それでも AI にコマンドを実行させますか？"],
    "c.title.on": ["命令在沙箱外运行", "Commands run outside a sandbox", "コマンドはサンドボックス外で実行"],
    "c.1": ["命令运行起来不受限制：能改动这台电脑上你能改动的任何文件，也能联网。", "Commands run without limits: they can change any file you can change on this computer, and use the network.", "コマンドは制限なく動きます。この端末であなたが変更できるファイルはすべて変更でき、通信もできます。"],
    "c.2": ["每条命令仍先问你，长期允许过的和「高效工作区」也不会自动执行。", "Every command still asks you first, even ones you always allow and under Efficient workspace.", "常に許可したものや「効率ワークスペース」でも自動では実行せず、コマンドごとに確認します。"],
    "c.3": ["只对这台电脑，所有空间都适用；随时可以在这里撤回。", "This computer only, in every space. You can withdraw it here at any time.", "この端末のみ、すべてのスペースが対象です。ここでいつでも取り消せます。"],
    "c.check": ["我知道风险，仍允许运行命令", "I understand the risk; let commands run anyway", "リスクを理解したうえで、コマンドの実行を許可する"],
    "c.saving": ["正在生效…", "Applying…", "反映しています…"],
    "c.on": ["已允许。之后你同意的命令会直接在这台电脑上运行。", "Allowed. Commands you approve now run directly on this computer.", "許可しました。今後あなたが承認したコマンドは、この端末で直接実行されます。"],
    "c.off": ["已撤回。命令又不能运行了，正在运行的那条已停下。", "Withdrawn. Commands can't run again, and the one that was running has stopped.", "取り消しました。コマンドは再び実行できず、実行中のものも止まりました。"],
    "c.set": ["你在 12 月 20 日 15:02 允许", "Allowed by you on Dec 20 at 15:02", "あなたが 12 月 20 日 15:02 に許可"],
    // 「这台电脑」 scope
    "dev.section": ["只对这台电脑的放行", "Allowed on this computer", "この端末での許可"],
    "dev.folder": ["~/Documents/报价", "~/Documents/Quotes", "~/Documents/見積"],
    "dev.folder.meta": ["文件夹 · 可读写 · 你在 12 月 3 日允许", "Folder · read and write · allowed by you on Dec 3", "フォルダー · 読み書き · 12 月 3 日に許可"],
    "dev.nosb": ["没有系统沙箱时运行命令", "Run commands without a system sandbox", "システムサンドボックスなしでコマンドを実行"],
    "dev.nosb.meta": ["你在 12 月 20 日 15:02 允许 · 每条仍先问你", "Allowed by you on Dec 20 at 15:02 · each still asks you", "12 月 20 日 15:02 に許可 · コマンドごとに確認"],
    "dev.revoke": ["撤销", "Revoke", "取り消す"],
    "dev.revoked": ["已撤销，命令又不能运行了。", "Revoked. Commands can't run again.", "取り消しました。コマンドは再び実行できません。"],
  };

  // ---------- State ----------
  const STATES = ["present", "missing", "saving", "allowed", "later", "revoked", "device"];
  const fresh = (keep = {}) => ({ state: "missing", lang: "zh", theme: "light", width: "fit", ...keep });
  let S;
  try { S = { ...fresh(), ...JSON.parse(localStorage.getItem(KEY) || "{}") }; } catch { S = fresh(); }
  if (!LANGS.includes(S.lang)) S.lang = "zh";
  if (!STATES.includes(S.state)) S.state = "missing";
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch { /* preview without storage */ } };

  // R: the page's own state for the chosen preset
  let R;
  let timer = null;
  function preset() {
    clearTimeout(timer); timer = null;
    const s = S.state;
    R = {
      sandbox: s === "present",
      consent: ["allowed", "later", "device"].includes(s) ? "on" : s === "saving" ? "saving" : "off",
      msg: s === "allowed" ? "on" : s === "revoked" ? "off" : null,
      tier: "cautious", tierMsg: null,
      scope: s === "device" ? "device" : "space",
      devRevoked: false,
    };
    if (s === "saving") timer = setTimeout(() => { R.consent = "on"; R.msg = "on"; render(); }, 1600);
  }

  const t = (key) => { const entry = W[key]; return entry ? (entry[LANGS.indexOf(S.lang)] ?? entry[1]) : key; };
  const esc = (value) => K.escapeHtml(String(value));
  const ic = (name) => K.icon(name);
  const btn = (o) => K.renderButton({ size: "sm", ...o });

  // ---------- The 「命令执行」 section: the product's own markup (settings-authorizations.ts), plus the consent ----------
  function tierSection() {
    const noSandbox = !R.sandbox, on = R.tier === "workspace", paused = on && noSandbox;
    const choice = (v, key) => `<button type="button" class="mw-toggle${R.tier === v ? " is-current" : ""}" aria-pressed="${R.tier === v}" data-act="tier" data-val="${v}">${esc(t(key))}</button>`;
    const hint = paused ? t("tier.hint.paused") : on ? t("tier.hint.workspace") : t(noSandbox ? "tier.hint.cautious.nosb" : "tier.hint.cautious");
    const row = K.renderSettingRow({
      name: t("tier.row"), hint, className: "up-tier-row", attrs: paused ? { "data-paused": true } : {},
      control: `<div class="mw-toggle-group settings-segmented" role="group" aria-label="${esc(t("tier.row"))}">${choice("cautious", "tier.cautious")}${choice("workspace", "tier.workspace")}</div>`,
    });
    const tierMsg = R.tierMsg ? `<p class="up-tier-msg" role="status">${ic("check")}<span>${esc(t(R.tierMsg === "on" ? "tier.on" : "tier.off"))}</span>${btn({ variant: "ghost", label: t("undo"), attrs: { "data-act": "tier-undo" } })}</p>` : "";
    const li = (icon, key) => `<li>${ic(icon)}<span>${esc(t(key))}</span></li>`;
    const facts = `<div class="mw-settings-section__block up-tier-facts">${on ? "" : `<p class="up-tier-facts__lead">${esc(t("tier.preview"))}</p>`}<div class="up-tier-facts__cols"><div class="up-tier-facts__can"><h3>${esc(t("tier.can"))}</h3><ul>${li("check", "tier.can.1")}${li("check", "tier.can.2")}${li("check", "tier.can.3")}</ul></div><div><h3>${esc(t("tier.ask"))}</h3><ul>${li("question", "tier.ask.1")}${li("question", "tier.ask.2")}${li("question", "tier.ask.3")}${li("question", "tier.ask.4")}</ul></div></div></div>`;
    const mark = R.sandbox
      ? K.renderStatusMark({ label: t("sb.ok"), state: "connected", tone: "done" })
      : K.renderStatusMark({ label: t("sb.no"), state: "unavailable", tone: "blocked" });
    const sandboxRow = K.renderSettingRow({ name: t("sb.row"), hint: R.sandbox ? t("sb.ok.hint") : t(R.consent === "on" ? "sb.no.hint.on" : "sb.no.hint"), control: mark, className: "cs-sandbox-row" });
    const foot = `<p class="mw-settings-section__note up-tier-foot"><span>${esc(t("tier.back"))}</span><span>${esc(t("tier.stricter"))}</span></p>`;
    return `<div class="up-tier-section">${K.renderSettingsSection({ title: t("tier.section"), id: "command-tier-title", body: `${row}${tierMsg}${facts}${sandboxRow}${noSandbox ? consent() : ""}${foot}` })}</div>`;
  }

  // The consent: a well under the sandbox row, only while there is no sandbox. Three facts, then the person's own tick.
  function consent() {
    const saving = R.consent === "saving", checked = R.consent !== "off";
    const li = (icon, key, cls = "") => `<li${cls ? ` class="${cls}"` : ""}>${ic(icon)}<span>${esc(t(key))}</span></li>`;
    const box = K.renderCheckbox({ label: t("c.check"), checked, disabled: saving, className: "cs-consent__check", attrs: { "data-consent": true, "aria-describedby": "cs-consent-facts", "aria-busy": saving ? "true" : undefined } });
    let status = "";
    if (saving) status = `<p class="cs-consent__status is-busy" role="status"><span class="cs-spin" aria-hidden="true"></span><span>${esc(t("c.saving"))}</span></p>`;
    else if (R.msg === "on") status = `<p class="up-tier-msg cs-consent__status" role="status">${ic("check")}<span>${esc(t("c.on"))}</span>${btn({ variant: "ghost", label: t("undo"), attrs: { "data-act": "consent-undo" } })}</p>`;
    else if (R.msg === "off") status = `<p class="up-tier-msg cs-consent__status" role="status">${ic("check")}<span>${esc(t("c.off"))}</span>${btn({ variant: "ghost", label: t("undo"), attrs: { "data-act": "consent-undo" } })}</p>`;
    else if (R.consent === "on") status = `<p class="cs-consent__set">${esc(t("c.set"))}</p>`;
    return `<div class="mw-well cs-consent${checked ? " is-on" : ""}" role="group" aria-labelledby="cs-consent-title">
      <h3 class="cs-consent__title" id="cs-consent-title">${esc(t(R.consent === "on" ? "c.title.on" : "c.title"))}</h3>
      <ul class="cs-consent__facts" id="cs-consent-facts">${li("circle-alert", "c.1", "is-risk")}${li("question", "c.2")}${li("system", "c.3")}</ul>
      <div class="cs-consent__act">${box}${status}</div>
    </div>`;
  }

  // 「这台电脑」 scope: the long-term allows that belong to this computer; the consent is one of them and can be revoked here too.
  function deviceSection() {
    const folder = K.renderSettingRow({ name: t("dev.folder"), hint: t("dev.folder.meta"), nameAttrs: { translate: "no" }, control: btn({ variant: "secondary", label: t("dev.revoke"), attrs: { "data-act": "toast", "data-arg": "toast.nav" } }) });
    const on = R.consent === "on" && !R.devRevoked;
    const nosb = R.devRevoked
      ? K.renderSettingRow({ name: t("dev.nosb"), hint: t("dev.revoked"), attrs: { "data-dimmed": true } })
      : on ? K.renderSettingRow({ name: t("dev.nosb"), hint: t("dev.nosb.meta"), control: btn({ variant: "secondary", label: t("dev.revoke"), attrs: { "data-act": "dev-revoke" } }) }) : "";
    return K.renderSettingsSection({ title: t("dev.section"), id: "device-title", body: `${nosb}${folder}` });
  }

  function settingsPage() {
    const navItems = [["general", "tune"], ["folders", "folder"], ["guidance", "book"], ["memory", "bookmark"], ["knowledge", "file"], ["plugins", "package"], ["kit", "sparkles"], ["characters", "user"]];
    const nav = `<nav class="settings-navigation settings-navigation--codex project-settings-navigation" aria-label="${esc(t("set.name"))}">
      <a class="settings-nav-back" href="#" data-act="toast" data-arg="toast.nav">${ic("arrow")} ${esc(t("set.back"))}</a>
      <div class="mw-toggle-group settings-scope-switch" role="group"><a class="mw-toggle" href="#" data-act="toast" data-arg="toast.nav">${esc(t("set.global"))}</a><a class="mw-toggle is-current" href="#" aria-current="true" data-act="noop">${esc(t("set.space"))}</a></div>
      <div class="settings-project-identity"><strong>${esc(t("f.project"))}</strong><span>${esc(t("set.name"))}</span></div>
      <div class="settings-nav-body">${navItems.map(([id, icon]) => `<a href="#" data-act="toast" data-arg="toast.nav">${ic(icon)}${esc(t(`nav.${id}`))}</a>`).join("")}<a href="#" aria-current="page" data-act="noop">${ic("lock")}${esc(t("b.perm"))}</a></div>
    </nav>`;
    const scopeBtn = (v, label) => `<button class="mw-toggle${R.scope === v ? " is-current" : ""}" type="button" aria-pressed="${R.scope === v}" data-act="scope" data-val="${v}">${esc(label)}</button>`;
    const scope = `<div class="up-scope-wrap"><div class="mw-toggle-group settings-segmented up-scope" role="group" aria-label="${esc(t("perm.scope"))}">${scopeBtn("all", t("perm.all"))}${scopeBtn("device", t("perm.device"))}${scopeBtn("home", t("perm.home"))}${scopeBtn("space", t("f.project"))}</div>
      <select class="mw-select cs-scope-select" data-mw-select-skip="true" aria-label="${esc(t("perm.scope"))}" data-scope-select>${[["all", t("perm.all")], ["device", t("perm.device")], ["home", t("perm.home")], ["space", t("f.project")]].map(([v, l]) => `<option value="${v}"${R.scope === v ? " selected" : ""}>${esc(l)}</option>`).join("")}</select></div>`;
    return `<div class="cs-frame" data-frame="settings">
      <header class="project-preferences-chrome cs-chrome"><span>${esc(t("set.name"))}</span><span class="cs-tag">${esc(t("f.tag"))}</span><a href="#" aria-label="${esc(t("set.close"))}" data-act="toast" data-arg="toast.nav">${ic("x")}</a></header>
      <main class="settings-shell cs-shell">${nav}
        <div class="settings-content cs-scroll" data-scroll><section class="settings-document up-perm-page" aria-labelledby="settings-title">
          <header class="settings-heading"><h1 id="settings-title" tabindex="-1">${esc(t("b.perm"))}</h1><p>${esc(t("perm.lead"))}</p></header>
          ${scope}${R.scope === "device" ? deviceSection() : tierSection()}
        </section></div>
      </main>
    </div>`;
  }

  // ---------- Prototype strip and note ----------
  function strip() {
    document.getElementById("proto").setAttribute("aria-label", t("p.region"));
    document.getElementById("p-title").textContent = t("p.title");
    for (const [id, key] of [["p-state", "p.state"], ["p-width", "p.width"], ["p-lang", "p.lang"], ["p-theme", "p.theme"]]) document.getElementById(id).textContent = t(key);
    document.querySelector("#reset [data-slot=button-label]").textContent = t("p.reset");
    const group = (id, items, current, label) => {
      const el = document.getElementById(id);
      el.setAttribute("aria-label", label);
      el.innerHTML = items.map(([value, text]) => `<button type="button" class="mw-toggle${value === current ? " is-current" : ""}" aria-pressed="${value === current}" data-value="${esc(value)}">${esc(text)}</button>`).join("");
    };
    group("width", [["fit", t("p.fit")], ["1440", "1440"], ["1024", "1024"], ["390", "390"]], S.width, t("p.width"));
    group("lang", [["zh", "中"], ["en", "EN"], ["ja", "日"]], S.lang, t("p.lang"));
    group("theme", [["light", t("p.light")], ["dark", t("p.dark")]], S.theme, t("p.theme"));
    const select = document.getElementById("state");
    select.innerHTML = STATES.map((s) => `<option value="${s}"${s === S.state ? " selected" : ""}>${esc(t(`st.${s}`))}</option>`).join("");
  }
  const note = () => `<div class="cs-note" role="note"><b>${esc(t(`st.${S.state}`))}</b><span>${esc(t("n.lead"))}</span><span>${esc(t("n.parts"))}</span></div>`;

  // ---------- Render ----------
  function render() {
    document.documentElement.lang = HTML_LANG[S.lang];
    document.documentElement.dataset.theme = S.theme;
    document.documentElement.dataset.resolvedTheme = S.theme;
    try { localStorage.setItem("molis-work:theme", S.theme); } catch { /* preview without storage */ }
    strip();
    const active = document.activeElement, focusKey = active && app.contains(active) ? (active.dataset.act ? `[data-act="${active.dataset.act}"]` : active.matches("[data-consent]") ? "[data-consent]" : null) : null;
    const scroller = app.querySelector("[data-scroll]"), scrollTop = scroller?.scrollTop ?? 0;
    app.innerHTML = `${note()}<div class="cs-viewport${S.width === "fit" ? "" : " is-sim"}">${settingsPage()}</div>`;
    const next = app.querySelector("[data-scroll]");
    if (next) next.scrollTop = scrollTop;
    if (focusKey) app.querySelector(focusKey)?.focus({ preventScroll: true });
    fit();
    save();
  }

  function fit() {
    const viewport = app.querySelector(".cs-viewport"), frame = app.querySelector(".cs-frame");
    if (!viewport || !frame) return;
    if (S.width === "fit") { frame.style.width = ""; frame.style.height = ""; frame.style.zoom = ""; return; }
    const width = Number(S.width), pad = 24;
    const zoom = Math.min(1, (viewport.clientWidth - pad) / width);
    frame.style.width = `${width}px`;
    frame.style.zoom = String(zoom);
    frame.style.height = `${(viewport.clientHeight - pad) / zoom}px`;
  }
  addEventListener("resize", fit);
  const stripEl = document.getElementById("proto");
  const placeStage = () => { document.documentElement.style.setProperty("--strip-h", `${stripEl.offsetHeight}px`); fit(); };
  if (typeof ResizeObserver === "function") new ResizeObserver(placeStage).observe(stripEl);

  function toast(text) {
    document.querySelectorAll(".proto-toast").forEach((el) => el.remove());
    const el = document.createElement("div");
    el.className = "mw-toast proto-toast"; el.dataset.slot = "toast"; el.setAttribute("role", "status");
    el.innerHTML = `<span>${esc(text)}</span>`;
    document.body.append(el);
    clearTimeout(toast.timer); toast.timer = setTimeout(() => el.remove(), 3200);
  }

  // [原型] A timer stands in for the Host taking the consent: the Agent runtime is rebuilt with it, a second or two.
  function setConsent(on) {
    clearTimeout(timer);
    if (on) { R.consent = "saving"; R.msg = null; timer = setTimeout(() => { R.consent = "on"; R.msg = "on"; render(); }, 1600); }
    else { R.consent = "off"; R.msg = "off"; R.devRevoked = false; }
  }

  const ACT = {
    tier(b) { if (b.dataset.val === R.tier) return; R.tier = b.dataset.val; R.tierMsg = R.tier === "workspace" ? "on" : "off"; },
    "tier-undo"() { R.tier = R.tierMsg === "on" ? "cautious" : "workspace"; R.tierMsg = null; },
    "consent-undo"() { setConsent(R.msg !== "on"); },
    "dev-revoke"() { R.consent = "off"; R.msg = null; R.devRevoked = true; },
    scope(b) { if (b.dataset.val === "all" || b.dataset.val === "home") { toast(t("toast.scope")); return true; } R.scope = b.dataset.val; R.devRevoked = false; },
    noop() { return true; },
    toast(b) { toast(t(b.dataset.arg)); return true; },
  };
  app.addEventListener("click", (event) => {
    const b = event.target.closest("[data-act]");
    if (!b || !app.contains(b) || b.disabled) return;
    event.preventDefault();
    if (ACT[b.dataset.act]?.(b) !== true) render();
  });
  app.addEventListener("change", (event) => {
    const el = event.target;
    if (el.matches("[data-consent]")) { setConsent(el.checked); render(); return; }
    if (el.matches("[data-scope-select]")) { const v = el.value; if (v === "all" || v === "home") { toast(t("toast.scope")); render(); return; } R.scope = v; render(); }
  });

  // Strip controls
  const strip$ = (id, fn) => document.getElementById(id).addEventListener("click", (event) => { const b = event.target.closest("button[data-value]"); if (b) fn(b.dataset.value); });
  strip$("width", (v) => { S.width = v; render(); });
  strip$("lang", (v) => { S.lang = v; render(); });
  strip$("theme", (v) => { S.theme = v; render(); });
  document.getElementById("state").addEventListener("change", (event) => { S.state = event.target.value; preset(); render(); });
  document.getElementById("reset").addEventListener("click", () => { S = fresh({ lang: S.lang, theme: S.theme, width: S.width }); preset(); render(); });

  preset();
  render();
  // [原型] For screenshots only: jump straight to a combination, e.g. protoJump({ state: "allowed", lang: "ja", theme: "dark" }).
  window.protoJump = (patch) => { const again = "state" in patch; Object.assign(S, patch); if (again) preset(); render(); };
})();
