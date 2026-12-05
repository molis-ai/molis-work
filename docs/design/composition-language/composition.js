/* 组装层设计语言定样（可点）。地址参数：?page=work|settings|data  &mode=new|now  &theme=dark  &xray  &open=<id>
   这里的数据全是样例；窗口顶部和底部照现行稿简画，不在这次设计里。 */
(() => {
  const kit = window.mwKit, esc = kit.escapeHtml, icon = kit.icon;
  const ring = (state) => kit.renderStateRing({ state });
  const btn = (label, variant = "secondary", extra = {}) => kit.renderButton({ label, variant, size: "sm", ...extra });
  const $ = (sel, root = document) => root.querySelector(sel);
  const q = new URLSearchParams(location.search);
  const S = {
    page: q.get("page") || "work", mode: q.get("mode") || "rich", theme: q.get("theme") === "dark" ? "dark" : "light",
    xray: q.has("xray"), open: q.get("open"), skin: "soft", range: "week", doneFolded: true,
    items: [
      { id: "t1", g: "you", state: "answer", name: "确认发布说明的三处改动", agent: true, fact: "等你点头", due: "今天", soon: true },
      { id: "t2", g: "doing", state: "running", name: "整理 12 份用户访谈纪要", agent: true, fact: "第 3 步，共 5 步", at: 52, due: "周五" },
      { id: "t3", g: "doing", state: "running", name: "定价页文案第二稿", due: "12月9日" },
      { id: "t4", g: "doing", state: "waiting", name: "核对渠道报价单", agent: true, fact: "等对方回信", due: "12月10日" },
      { id: "t5", g: "next", state: "idle", name: "约设计评审", due: "12月11日" },
      { id: "t6", g: "next", state: "idle", name: "更新常见问题里的退款说明", agent: true, fact: "可以交给助理", due: "12月12日" },
      { id: "t7", g: "next", state: "idle", name: "准备发布当天的值班表", due: "12月15日" },
      { id: "t8", g: "next", state: "idle", name: "给早期用户写一封感谢信", due: "12月16日" },
      { id: "t9", g: "done", state: "done", name: "汇总上周的试用反馈", agent: true, due: "昨天" },
      { id: "t10", g: "done", state: "done", name: "订发布会的场地", due: "周一" },
      { id: "t11", g: "done", state: "done", name: "核对新版截图", agent: true, due: "周一" },
    ],
  };
  const GROUPS = [["you", "等你"], ["doing", "进行中"], ["next", "接下来"], ["done", "已完成"]];
  const STATE_WORD = { answer: "等你决定", running: "进行中", waiting: "等别人", idle: "还没开始", done: "已完成" };
  const item = (id) => S.items.find((it) => it.id === id);
  const rich = () => S.mode === "rich";
  const orb = (live, large) => `<i class="cl-orb${large ? " cl-orb--lg" : ""}"${live ? " data-live" : ""}></i>`;

  /* ───────── 新的拼法：工作页 ───────── */
  const row = (it) => {
    const current = S.open === it.id ? ' aria-current="true"' : "";
    if (rich() && it.state === "answer") return `<div class="cl-focus" data-row role="button" tabindex="0" data-id="${it.id}" data-state="answer"${current}>
      ${ring("answer")}<span class="cl-cut"><b class="cl-cut">${esc(it.name)}</b><small>助理改了三处措辞，你点头后发给团队</small></span>
      <span class="cl-focus__go">${btn("去确认", "primary")}</span></div>`;
    const who = it.agent ? (rich() ? orb(it.state === "running") : icon("sparkles")) : "";
    const meter = rich() && it.state === "running" && it.at ? `<span class="cl-row__meter" style="--at:${it.at}%"><i></i></span>` : "";
    return `<div class="cl-row" data-row role="button" tabindex="0" data-id="${it.id}" data-state="${it.state}"${current}${it.arrived ? " data-arrived" : ""}>
      ${ring(it.state)}<span class="cl-row__name cl-cut">${esc(it.name)}</span>
      <span class="cl-row__fact"${it.agent ? " data-agent" : ""}>${who}${esc(it.fact ?? (it.agent ? "助理" : ""))}${meter}</span>
      <span class="cl-row__due"${it.soon ? " data-soon" : ""}>${esc(it.due)}</span>
      <span class="cl-row__acts"><button class="cl-icon-btn" type="button" title="${it.agent ? "自己来做" : "交给助理"}" data-act="hand">${icon(it.agent ? "user" : "sparkles")}</button><button class="cl-icon-btn" type="button" title="更多" data-act="more">${icon("more")}</button></span>
      ${!rich() && it.state === "running" && it.at ? `<span class="cl-row__bar" style="--at:${it.at}%"><i></i></span>` : ""}
    </div>`;
  };
  const group = ([g, name]) => {
    const rows = S.items.filter((it) => it.g === g);
    if (!rows.length) return "";
    const folded = g === "done" && S.doneFolded;
    return `<section class="cl-group" data-g="${g}"${folded ? " data-folded" : ""}>
      <div class="cl-group__name">${g === "done" ? `<button class="cl-group__fold" type="button" data-fold aria-expanded="${!folded}">${icon("chevron-down")}${name}</button>` : name}<small>${rows.length}</small></div>
      <div class="cl-rows">${rows.map(row).join("")}</div></section>`;
  };
  const detail = (it) => {
    const bar = `<div class="cl-detail__bar"><span class="cl-detail__state" data-state="${it.state}">${ring(it.state)}${STATE_WORD[it.state]}${it.agent && (it.state === "running" || it.state === "waiting") ? " · 助理在办" : ""}</span><span class="cl-grow"></span>
        <button class="cl-icon-btn" type="button" title="更多">${icon("more")}</button><button class="cl-icon-btn" type="button" title="收起（Esc）" data-close>${icon("x")}</button></div>
      <h2>${esc(it.name)}</h2><p class="cl-detail__facts">${esc(it.due)}到期 · 来自「十二月发布」</p>`;
    if (it.id === "t1") return `${bar}
      <div class="cl-ask"><p>助理改了三处措辞，你点头后发给团队。</p>
        <ul><li><i>1</i><span><del>全新的</del> <ins>重做过的</ins>项目首页</span></li><li><i>2</i><span>导入<del>速度大幅提升</del> <ins>快了大约一倍</ins></span></li><li><i>3</i><span>删去「即将支持团队协作」一句</span></li></ul>
        <div class="cl-ask__acts">${btn("同意并发出", "primary", { attrs: { "data-approve": "" } })}${btn("我来改")}</div></div>
      <div class="cl-detail__label">要发出的文件</div>
      <div class="cl-file">${icon("file")}<span class="cl-cut"><b>发布说明.md</b> <small>· 3 处改动</small></span>${btn("打开", "ghost")}</div>`;
    if (it.id === "t2") return `${bar}
      <div class="cl-detail__label">助理做到哪了</div>
      <ol class="cl-steps">${[["done", "读完 12 份录音稿", "09:12"], ["done", "按主题归并成 7 组", "09:20"], ["running", "正在写每组的要点", "3 / 7"], ["idle", "标出每条要点的原话出处", ""], ["idle", "交给你过目", ""]]
        .map(([s, text, at]) => `<li data-s="${s}">${ring(s)}<span class="cl-cut">${text}</span><time>${at}</time></li>`).join("")}</ol>
      <div class="cl-detail__label">已经有的结果</div>
      <div class="cl-file">${icon("file")}<span class="cl-cut"><b>访谈纪要.md</b> <small>· 写好 3 组</small></span>${btn("打开", "ghost")}</div>
      <div class="cl-detail__acts">${btn("先停一下", "secondary", { icon: "pause" })}</div>`;
    return `${bar}
      <div class="cl-detail__label">说明</div><p class="cl-detail__facts">还没有写说明。</p>
      <div class="cl-detail__acts">${it.state === "done" ? btn("重新打开") : btn(it.agent ? "自己来做" : "交给助理", "secondary", { icon: it.agent ? "user" : "sparkles" })}</div>`;
  };
  const workNew = () => {
    const open = S.open && item(S.open);
    return `<div class="cl-stage"${open ? " data-open" : ""}>
      <div class="cl-list cl-page">
        <header class="cl-head"><h1>待办<small class="cl-num">${S.items.filter((it) => it.g !== "done").length} 件在办</small></h1><span class="cl-grow"></span>
          <span class="cl-head__tools" style="display:flex;gap:4px;align-items:center"><button class="cl-icon-btn" type="button" title="筛选">${icon("filter")}</button><button class="cl-icon-btn" type="button" title="换个看法">${icon("columns")}</button>${btn("新建", "primary", { icon: "plus" })}</span></header>
        ${GROUPS.map(group).join("")}
      </div>${open ? `<article class="cl-detail" data-detail="${open.id}">${detail(open)}</article>` : ""}</div>`;
  };

  /* ───────── 现在的拼法：工作页（按现在各页常见的拼法摆，只为对照） ───────── */
  const WAS_DESC = { t1: "助理已经改好发布说明，需要你确认三处措辞改动之后才会发送给团队成员。", t2: "助理正在阅读并整理 12 份访谈录音稿，目前进行到第 3 步，共 5 步。", t3: "根据上周评审意见修改定价页的第二稿文案。", t4: "助理已发出询价邮件，正在等待渠道方回复报价。", t5: "和设计团队约一个评审时间，过一遍发布页。", t6: "退款政策有更新，常见问题需要同步修改。" };
  const WAS_TAG = { answer: ["amber", "状态：等待你决定"], running: ["blue", "状态：进行中"], waiting: ["", "状态：等待他人"], idle: ["", "状态：未开始"] };
  const workNow = () => `<div class="was-page">
      <div class="was-head"><div><h1>待办</h1><p>在这里查看和管理这个项目里的所有待办事项，你可以自己处理，也可以交给助理。</p></div><span class="cl-grow"></span>${btn("帮助", "ghost", { icon: "question" })}${btn("筛选", "secondary", { icon: "filter" })}${btn("排序", "secondary", { icon: "rows" })}${btn("新建待办", "primary", { icon: "plus" })}</div>
      <div class="was-banner">${icon("info")}<span>助理正在处理 1 件事，另有 1 件事在等你决定。你可以在下方列表里查看详情。</span><span class="cl-grow"></span>${btn("查看", "secondary")}</div>
      <div class="was-chips"><span class="was-chip" data-on>全部 11</span><span class="was-chip">等你 1</span><span class="was-chip">进行中 3</span><span class="was-chip">未开始 4</span><span class="was-chip">已完成 3</span><span class="was-chip">助理负责 6</span><span class="was-chip">我负责 5</span></div>
      <div class="was-cols"><div>${S.items.filter((it) => it.g !== "done").slice(0, 6).map((it) => `<div class="was-card was-item"><h3>${esc(it.name)}</h3>
          <div class="was-item__acts">${btn("打开")}${btn(it.agent ? "自己来做" : "交给助理")}${btn("更多", "ghost", { icon: "more" })}</div>
          <p>${esc(WAS_DESC[it.id] ?? "")}</p>
          <div class="was-tags"><span class="was-tag" data-t="${WAS_TAG[it.state][0]}">${WAS_TAG[it.state][1]}</span><span class="was-tag">负责人：${it.agent ? "助理" : "我"}</span><span class="was-tag"${it.soon ? ' data-t="red"' : ""}>截止：${esc(it.due)}</span><span class="was-tag">来源：十二月发布</span></div></div>`).join("")}</div>
        <aside class="was-card was-side"><h3>详情</h3>
          <div class="was-card"><h4>基本信息</h4><div class="was-field">标题<span>整理 12 份用户访谈纪要</span></div><div class="was-field">负责人<span>助理</span></div><div class="was-field">截止日期<span>周五</span></div><div class="was-field">状态<span>进行中</span></div></div>
          <div class="was-card"><h4>进度</h4><div class="was-tags"><span class="was-tag" data-t="green">已完成 2</span><span class="was-tag" data-t="blue">进行中 1</span><span class="was-tag">未开始 2</span></div><p style="margin:8px 0 0;color:var(--muted);font-size:12px">助理正在写每组的要点，目前已完成 7 组中的 3 组。</p></div>
          <div class="was-card"><h4>产出</h4><div class="was-field"><span>访谈纪要.md</span></div><div style="display:flex;gap:6px">${btn("打开")}${btn("下载")}${btn("暂停", "ghost")}</div></div>
        </aside></div></div>`;

  /* ───────── 设置 ───────── */
  const NAV = [["本机", [["tune", "外观与语言", 1], ["folder", "本机目录"]]], ["个人", [["bookmark", "记忆"], ["history", "工作记录"], ["cloud", "同步"]]], ["AI", [["zap", "模型"], ["sparkles", "助理"], ["user", "角色"]]], ["工具与接入", [["terminal", "执行工具"], ["library", "能力库"], ["link", "服务连接"]]]];
  const nav = () => `<nav class="cl-nav">${NAV.map(([g, links]) => `<div class="cl-nav__group">${g}</div>${links.map(([i, name, cur]) => `<a href="#"${cur ? ' aria-current="page"' : ""}>${icon(i)}${name}</a>`).join("")}`).join("")}</nav>`;
  const SKINS = { soft: ["Soft Workbench", "#f5f7fa", "#ffffff", "#15202b", "#316896"], pure: ["Pure Studio", "#f1f1f0", "#ffffff", "#121316", "#3b3f46"], warm: ["Warm Atelier", "#f3eee6", "#fffdf9", "#1e1b18", "#9a5b2c"], folio: ["Folio", "#e9eee9", "#fbfcfa", "#263d35", "#2f6b57"] };
  const lookStyle = () => { const [, desk, paper, ink, accent] = SKINS[S.skin]; return S.theme === "dark" ? "" : `--page:${desk};--paper:${paper};--ink:${ink};--accent:${accent};--action:${ink}`; };
  const look = () => `<div class="cl-look" style="${lookStyle()}"><div class="cl-look__sheet">
      <h3 style="color:var(--ink)">本周</h3>
      <div class="cl-look__row">${ring("answer")}<span class="cl-cut" style="color:var(--ink);font-weight:500">确认发布说明的改动</span><time>今天</time></div>
      <div class="cl-look__row">${ring("running")}<span class="cl-cut" style="color:var(--ink);font-weight:500">整理访谈纪要</span><time>周五</time></div>
      <div class="cl-look__row">${ring("done")}<span class="cl-cut" style="color:var(--muted)">订发布会的场地</span><time>周一</time></div>
      <p>2026 年 11 月 4 日，1,284 条笔记在 3.5 秒内排好。中文和 English 落在同一条基线上。</p>
      <div class="cl-look__acts">${btn("保存", "primary")}${btn("取消")}</div></div></div>`;
  const setRow = (name, value) => `<button class="cl-set" type="button"><b>${name}</b><span>${value}</span>${icon("chevron-right")}</button>`;
  const settingsNew = () => `<div class="cl-settings">${nav()}<div class="cl-set-page">
      <h1>外观与语言</h1>
      <div class="cl-set-cols"><div><div class="cl-set-label">皮肤</div>
        <div class="cl-skins">${Object.entries(SKINS).map(([id, [name, desk, paper, ink, accent]]) => `<button class="cl-skin" type="button" data-skin="${id}" aria-pressed="${S.skin === id}" style="--sk-desk:${desk};--sk-paper:${paper};--sk-ink:${ink};--sk-accent:${accent}"><span class="cl-skin__look"></span><span class="cl-skin__name">${S.skin === id ? icon("check") : ""}${name}</span></button>`).join("")}</div>
        <div class="cl-set-label">文字</div><div class="cl-well">${setRow("界面字体", "跟随皮肤")}${setRow("等宽字体", "JetBrains Mono")}${setRow("疏密", "标准")}</div>
        <div class="cl-set-label">显示</div><div class="cl-well">${setRow("深浅", S.theme === "dark" ? "深色" : "跟随系统")}${setRow("语言", "简体中文")}${setRow("终端配色", "跟随皮肤")}</div>
      </div>${look()}</div></div></div>`;
  const settingsNow = () => `<div class="was-set"><div>${nav()}</div>
      <div><div class="was-head"><div><h1>界面与语言</h1><p style="margin:2px 0 0;color:var(--muted)">主题、疏密和终端颜色保存在这台设备上。</p></div><span class="cl-grow"></span>${btn("帮助", "ghost", { icon: "question" })}</div>
        <div class="was-card"><h3>皮肤</h3><div class="was-skins">${Object.entries(SKINS).map(([id, [name]]) => `<div class="was-card was-skin"><div class="was-skin__look">Aa 你好 12 <span class="was-tag" data-t="blue">■■■</span></div><b>${name}</b><small>内置 · 建议搭配「System Sans」</small>${id === "soft" ? '<span class="was-tag" data-t="green">使用中</span>' : ""}</div>`).join("")}</div></div>
        <div class="was-card"><h3>界面字体</h3><div class="was-pills"><span data-on>使用皮肤建议的字体</span><span>System Sans</span><span>Folio Rounded</span><span>Relaxed Reading</span></div><h3 style="margin-top:14px">等宽字体</h3><div class="was-pills"><span data-on>JetBrains Mono</span><span>系统等宽</span></div></div>
      </div>
      <div><div class="was-card"><div style="display:flex;align-items:center"><h3 style="margin:0">样张</h3><span class="cl-grow"></span><span class="was-tag" data-t="green">使用中</span></div><p style="margin:2px 0 10px;color:var(--muted);font-size:12px">使用中：Soft Workbench · System Sans</p>
        <div class="was-card" style="margin:0"><div style="display:flex"><h3>本周</h3><span class="cl-grow"></span><span class="was-tag">3 项</span></div>
          <div class="was-field"><span>整理访谈纪要 <span class="was-tag" data-t="blue">进行中</span></span></div><div class="was-field"><span>起草第四季度计划 <span class="was-tag">09:41</span></span></div>
          <div class="was-field">项目名称<span style="border-color:var(--red)">Molis launch</span><small style="color:var(--red)">已经有一个同名的项目了。</small></div>
          <div style="display:flex;gap:6px">${btn("保存", "primary")}${btn("取消")}${btn("更多", "ghost", { icon: "more" })}</div>
          <p style="color:var(--ink-soft)">2026 年 11 月 4 日，1,284 条笔记在 3.5 秒内排好。较长的段落读起来更轻松。</p></div></div></div></div>`;

  /* ───────── 数据 ───────── */
  const DAYS = ["12/1", "12/2", "12/3", "12/4", "12/5", "12/6", "12/7"];
  const NOW = [4, 6, 5, 9, 7, 3, 4], WAS = [3, 4, 6, 5, 6, 2, 3];
  /* 单调三次曲线：线只经过真实观测值，不在两点之间鼓包。 */
  const smooth = (pts) => {
    const n = pts.length, dx = [], m = [], t = [];
    for (let i = 0; i < n - 1; i++) { dx.push(pts[i + 1][0] - pts[i][0]); m.push((pts[i + 1][1] - pts[i][1]) / dx[i]); }
    t.push(m[0]);
    for (let i = 1; i < n - 1; i++) t.push(m[i - 1] * m[i] <= 0 ? 0 : (3 * (dx[i - 1] + dx[i])) / ((2 * dx[i] + dx[i - 1]) / m[i - 1] + (dx[i] + 2 * dx[i - 1]) / m[i]));
    t.push(m[n - 2]);
    let d = `M${pts[0][0]},${pts[0][1]}`;
    for (let i = 0; i < n - 1; i++) d += `C${pts[i][0] + dx[i] / 3},${pts[i][1] + (t[i] * dx[i]) / 3} ${pts[i + 1][0] - dx[i] / 3},${pts[i + 1][1] - (t[i + 1] * dx[i]) / 3} ${pts[i + 1][0]},${pts[i + 1][1]}`;
    return d;
  };
  const spark = (values) => {
    const max = Math.max(...values), min = Math.min(...values), pts = values.map((v, i) => [(i * 72) / (values.length - 1), 20 - ((v - min) / (max - min || 1)) * 18]);
    return `<svg class="cl-spark" viewBox="0 0 72 22" aria-hidden="true"><path d="${smooth(pts)}"/><circle cx="${pts.at(-1)[0]}" cy="${pts.at(-1)[1]}" r="3"/></svg>`;
  };
  const stat = (label, value, unit, delta, good, values) => `<div class="cl-stat"><div class="cl-stat__label">${label}</div><div class="cl-stat__value">${value}<small>${unit}</small></div>
      <div class="cl-stat__foot"><span class="cl-delta" data-${good ? "good" : "bad"}><i>${delta[0]}</i>${delta.slice(1)}</span>${spark(values)}</div></div>`;
  const geo = (w) => { const h = rich() ? 296 : 224, L = 0, R = w - 28, T = rich() ? 36 : 12, B = h - 24; return { h, L, R, T, B, x: (i) => L + (i * (R - L)) / (NOW.length - 1), y: (v) => B - (v / 10) * (B - T) }; };
  const WEEK = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
  const plot = (w) => {
    const { h, L, R, T, B, x, y } = geo(w), now = NOW.map((v, i) => [x(i), y(v)]), was = WAS.map((v, i) => [x(i), y(v)]), last = now.at(-1);
    const peak = NOW.indexOf(Math.max(...NOW)), step = (R - L) / (NOW.length - 1), labels = rich() ? WEEK : DAYS;
    return `<svg class="cl-plot" viewBox="0 0 ${w} ${h}" height="${h}" role="img" aria-label="本周每天办完的事，和上周比">
      <defs><linearGradient id="cl-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--accent)" stop-opacity="${rich() ? ".24" : ".16"}"/><stop offset="1" stop-color="var(--accent)" stop-opacity="0"/></linearGradient>
        <linearGradient id="cl-stroke" gradientUnits="userSpaceOnUse" x1="${L}" x2="${R}" y1="0" y2="0"><stop offset="0" stop-color="color-mix(in srgb, var(--accent) 55%, white)"/><stop offset=".55" stop-color="var(--accent)"/><stop offset="1" stop-color="var(--accent-strong)"/></linearGradient></defs>
      ${[0, 5, 10].map((v) => `<line class="grid" x1="${L}" x2="${R}" y1="${y(v)}" y2="${y(v)}"/><text class="tick" x="${w}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join("")}
      ${labels.map((d, i) => `<text class="tick${rich() && i === labels.length - 1 ? " today" : ""}" x="${x(i)}" y="${h - 4}" text-anchor="${i === 0 ? "start" : i === labels.length - 1 ? "end" : "middle"}">${d}</text>`).join("")}
      ${rich() ? `<rect class="band" data-hover id="cl-band" y="${T - 8}" width="${step * 0.7}" height="${B - T + 8}" rx="8"/>` : ""}
      <path class="area" d="${smooth(now)}L${R},${B}L${L},${B}Z" fill="url(#cl-fill)"/>
      <path class="was" d="${smooth(was)}"/><path class="now${rich() ? " glow" : ""}" pathLength="1" d="${smooth(now)}"/>
      ${rich() ? `<line class="peak-line" x1="${now[peak][0]}" x2="${now[peak][0]}" y1="${now[peak][1] - 8}" y2="${now[peak][1] - 18}"/><text class="peak" x="${now[peak][0]}" y="${now[peak][1] - 24}" text-anchor="middle">${WEEK[peak]}最多 · ${NOW[peak]} 件</text><circle class="halo" cx="${last[0]}" cy="${last[1]}" r="5"/>` : ""}
      <circle class="dot last" cx="${last[0]}" cy="${last[1]}" r="4.5"/><text class="end" x="${last[0] - 10}" y="${last[1] - 10}" text-anchor="end">${NOW.at(-1)}</text>
      <g data-hover>${rich() ? "" : `<line class="cross" id="cl-cross" y1="${T}" y2="${B}"/>`}<circle class="dot was-dot" id="cl-dot-was" r="4"/><circle class="dot" id="cl-dot-now" r="${rich() ? 5.5 : 4.5}"/></g>
    </svg>`;
  };
  const SHARE = [["助理自己办完", 21, "#5b8def"], ["你和助理一起", 11, "#4cb8a5"], ["你自己", 6, "#a78bda"]];
  const HEAT = [0, 1, 2, 1, 3, 2, 0, 1, 2, 4, 3, 1, 1, 3, 2, 4, 2, 0, 2, 3, 4, 2, 1, 0, 1, 2, 3, 3, 4, 2, 0, 0, 1, 0, 1, 2, 1, 0, 0, 1, 2, 1, 0, 1, 2, 3, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 2, 1, 0];
  const dataNew = () => `<div class="cl-page"><div class="cl-data">
      <header class="cl-head" style="padding:0"><h1>这一周<small>12月1日 – 7日</small></h1><span class="cl-grow"></span><span class="cl-seg" role="group" aria-label="时间范围">${[["week", "周"], ["month", "月"], ["quarter", "季"]].map(([v, n]) => `<button type="button" data-range="${v}" aria-pressed="${S.range === v}">${n}</button>`).join("")}</span></header>
      <div class="cl-stats">
        ${stat("办完的事", "38", "件", "↑6 比上周", true, [22, 25, 24, 28, 27, 30, 29, 31, 30, 32, 35, 38])}
        ${stat("助理替你办的", "55", "%", "↑8 个点", true, [31, 33, 36, 35, 40, 42, 41, 45, 47, 49, 52, 55])}
        ${stat("等你回话，一般要", "14", "分钟", "↓6 分钟", true, [34, 30, 31, 27, 26, 24, 25, 21, 22, 18, 20, 14])}
        ${stat("没按时办完", "2", "件", "↑1 比上周", false, [3, 2, 2, 1, 2, 1, 0, 1, 1, 1, 1, 2])}
      </div>
      <div class="cl-data__grid">
        <section class="cl-fig"><h2>每天办完的事比上周多</h2>
          <div class="cl-fig__sub"><span class="cl-key">本周 <b>38 件</b></span><span class="cl-key" data-k="dash">上周 <b>29 件</b></span></div>
          <div class="cl-plot-wrap" id="cl-plot"></div></section>
        <div style="display:grid;gap:36px;align-content:start">
          <section class="cl-fig" id="cl-share"><h2>一半以上是助理自己办完的</h2>
            <div class="cl-share">${SHARE.map(([, v, k], i) => `<i style="--v:${v};--k:${k}" data-i="${i}"></i>`).join("")}</div>
            <ul class="cl-legend">${SHARE.map(([name, v, k], i) => `<li data-i="${i}" tabindex="0"><span class="cl-key" data-k="box" style="--k:${k}">${name}</span><b>${v}</b><small>${Math.round((v / 38) * 100)}%</small></li>`).join("")}</ul></section>
          <section class="cl-fig"><h2>哪几天最忙</h2>
            <div class="cl-heat-wrap" id="cl-heat"><div class="cl-heat">${["一", "", "三", "", "五"].map((d, r) => `<span>${d}</span>${Array.from({ length: 12 }, (_, c) => `<i style="--l:${[0, 22, 44, 70, 100][HEAT[r * 12 + c]]}" data-n="${HEAT[r * 12 + c] * 3}" data-d="第 ${c + 1} 周 · 周${"一二三四五"[r]}"></i>`).join("")}`).join("")}</div><div class="cl-tip"></div></div></section>
          <section class="cl-fig"><h2>这个月的用量还够</h2>
            <div class="cl-meter" style="--v:62%;--ref:80%"><i></i><u title="提醒线 80%"></u></div>
            <div class="cl-meter__facts"><span>用了 62%</span><span>到 80% 会提醒你</span></div></section>
        </div>
      </div></div></div>`;
  const richStat = (label, value, unit, delta, good, values) => `<div class="cl-stat"><div class="cl-stat__label">${label}</div><div class="cl-stat__value">${value}<small>${unit}</small></div>
      <div class="cl-stat__foot"><span class="cl-move" data-${good ? "good" : "bad"}><i>${delta[0]}</i>${delta.slice(1)}</span>${spark(values)}</div></div>`;
  const TONE = ["var(--ink)", "color-mix(in srgb, var(--ink) 42%, var(--paper))", "color-mix(in srgb, var(--ink) 16%, var(--paper))"];
  const bars = (w) => {
    const h = 280, T = 32, B = h - 28, band = w / 7, bw = 20, y = (v) => B - (v / 10) * (B - T), peak = NOW.indexOf(Math.max(...NOW));
    return `<svg class="cl-plot" viewBox="0 0 ${w} ${h}" height="${h}" role="img" aria-label="本周每天办完的事，和上周比">
      ${NOW.map((v, i) => { const cx = band * (i + 0.5), top = y(v), today = i === NOW.length - 1;
        return `<path class="col" data-i="${i}"${today ? " data-today" : ""} style="animation-delay:${i * 40}ms" d="M${cx - bw / 2},${B}V${top + 4}a4,4 0 0 1 4,-4h${bw - 8}a4,4 0 0 1 4,4V${B}Z"/>
          <line class="ghost" x1="${cx - 15}" x2="${cx + 15}" y1="${y(WAS[i])}" y2="${y(WAS[i])}"/>
          ${i === peak || today ? `<text class="val" x="${cx}" y="${Math.min(top, y(WAS[i])) - 8}" text-anchor="middle">${v}</text>` : ""}
          <text class="tick${today ? " today" : ""}" x="${cx}" y="${h - 6}" text-anchor="middle">${WEEK[i]}</text>`; }).join("")}
      <line class="base" x1="0" x2="${w}" y1="${B}" y2="${B}"/></svg>`;
  };
  const dataRich = () => `<div class="cl-page"><div class="cl-data">
      <header class="cl-head" style="padding:0"><h1>这一周<small>12月1日 – 7日</small></h1><span class="cl-grow"></span><span class="cl-seg" role="group" aria-label="时间范围">${[["week", "周"], ["month", "月"], ["quarter", "季"]].map(([v, n]) => `<button type="button" data-range="${v}" aria-pressed="${S.range === v}">${n}</button>`).join("")}</span></header>
      <div class="cl-rich-grid">
        <section class="cl-fig"><div class="cl-hero__say"><span class="cl-hero__num">38</span><span class="cl-hero__unit">件事办完了</span><span class="cl-move" data-good><i>↑</i>比上周多 6 件</span></div>
          <div class="cl-fig__sub" style="margin:28px 0 0"><span class="cl-key" data-k="col">本周每天</span><span class="cl-key" data-k="tick">上周同一天</span></div>
          <div class="cl-plot-wrap" id="cl-plot"></div>
          <div class="cl-stats cl-stats--rich">
            ${richStat("等你回话，一般要", "14", "分钟", "↓少了 6 分钟", true, [34, 30, 31, 27, 26, 24, 25, 21, 22, 18, 20, 14])}
            ${richStat("新交给助理的", "9", "件", "↑比上周多 3 件", true, [3, 4, 4, 5, 4, 6, 5, 6, 7, 6, 8, 9])}
            ${richStat("没按时办完", "2", "件", "↑比上周多 1 件", false, [3, 2, 2, 1, 2, 1, 0, 1, 1, 1, 1, 2])}
          </div></section>
        <div class="cl-rich-side">
          <section class="cl-fig" id="cl-share"><h2>谁办完的</h2><div class="cl-big"><b>55%</b><span>是助理自己办完的</span></div>
            <div class="cl-share">${SHARE.map(([, v], i) => `<i style="--v:${v};--k:${TONE[i]}" data-i="${i}"></i>`).join("")}</div>
            <ul class="cl-legend">${SHARE.map(([name, v], i) => `<li data-i="${i}" tabindex="0"><span class="cl-key" data-k="box" style="--k:${TONE[i]}">${name}</span><b>${v}</b><small>${Math.round((v / 38) * 100)}%</small></li>`).join("")}</ul></section>
          <section class="cl-fig"><h2>哪几天最忙</h2>
            <div class="cl-heat-wrap" id="cl-heat"><div class="cl-heat">${["一", "", "三", "", "五"].map((d, r) => `<span>${d}</span>${Array.from({ length: 12 }, (_, c) => `<i style="--l:${[0, 22, 44, 70, 100][HEAT[r * 12 + c]]}" data-n="${HEAT[r * 12 + c] * 3}" data-d="第 ${c + 1} 周 · 周${"一二三四五"[r]}"></i>`).join("")}`).join("")}</div><div class="cl-tip"></div></div></section>
          <section class="cl-fig"><h2>这个月的用量</h2><div class="cl-big"><b>62%</b><span>到 80% 会提醒你</span></div>
            <div class="cl-meter" style="--v:62%;--ref:80%"><i></i><u title="提醒线 80%"></u></div></section>
        </div>
      </div></div></div>`;
  const dataNow = () => `<div class="was-page"><div class="was-head"><div><h1>数据概览</h1><p>在这里查看本项目最近一段时间的各项统计数据和变化趋势。</p></div><span class="cl-grow"></span>${btn("导出")}${btn("刷新", "secondary", { icon: "refresh" })}${btn("帮助", "ghost", { icon: "question" })}</div>
      <div class="was-stats">${[["完成事项", "38", "较上周 +6"], ["助理完成占比", "55%", "较上周 +8%"], ["等待时长中位数", "14 分钟", "较上周 -6 分钟"], ["逾期事项", "2", "较上周 +1"]].map(([a, b, c]) => `<div class="was-card"><h4>${a}</h4><b class="cl-num">${b}</b><small>${c}</small></div>`).join("")}</div>
      <div class="was-cols"><div class="was-card was-chart"><h3 style="margin:0 0 4px">完成事项趋势</h3><div class="was-tags" style="margin-bottom:8px"><span class="was-tag" data-t="blue">本周：38</span><span class="was-tag">上周：29</span></div>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" style="fill:none;stroke-width:1"><polyline vector-effect="non-scaling-stroke" stroke="var(--accent)" points="${NOW.map((v, i) => `${(i * 100) / 6},${100 - v * 10}`).join(" ")}"/><polyline vector-effect="non-scaling-stroke" stroke="var(--muted)" stroke-dasharray="4 3" points="${WAS.map((v, i) => `${(i * 100) / 6},${100 - v * 10}`).join(" ")}"/></svg>
          <div style="display:flex;justify-content:space-between;color:var(--muted);font-size:11px;border-top:1px solid var(--line);padding-top:4px"><span>12/1</span><span>12/7</span></div></div>
        <div class="was-card was-side"><h3>完成方式分布</h3><div class="cl-share" style="gap:0;height:14px">${SHARE.map(([, v, k]) => `<i style="--v:${v};--k:${k};border-radius:0"></i>`).join("")}</div>
          <table class="was-table"><tr><th>类别</th><th>数量</th><th>占比</th></tr>${SHARE.map(([n, v]) => `<tr><td>${n}</td><td>${v}</td><td>${Math.round((v / 38) * 100)}%</td></tr>`).join("")}</table>
          <div class="was-card" style="margin-top:10px"><h4>本月用量</h4><div class="cl-meter" style="--v:62%;--ref:80%"><i></i></div><p style="margin:0;color:var(--muted);font-size:12px">当前已使用本月额度的 62%，达到 80% 时系统会提醒你。</p></div></div></div></div>`;

  /* ───────── 窗口骨架 ───────── */
  const TAB = { work: ["list", "待办"], settings: ["settings", "设置"], data: ["activity", "这一周"] };
  const foot = () => {
    const wait = S.items.find((it) => it.state === "answer"), running = S.items.find((it) => it.state === "running" && it.agent);
    const count = (g) => S.items.filter((it) => it.g === g).length;
    return `<div class="cl-foot__me"><i>${icon("user")}</i><span><b>十二月发布</b>本机空间</span></div>
      <div class="cl-say"><span class="cl-say__in">跟助理说点什么，或者按 / 开始</span><span class="cl-say__counts"><span>${ring("done")}${count("done")}</span><span>${ring("running")}${count("doing")}</span><span>${ring("idle")}${count("next")}</span></span>
        <span class="cl-say__to">${rich() ? orb(Boolean(running), true) : icon("sparkles")}助理</span>${running ? `<span class="cl-say__now">${ring("running")}正在${esc(running.name)}</span>` : "<span></span>"}</div>
      <button class="cl-foot__wait" type="button"${wait ? ` data-waiting data-goto="${wait.id}"` : ""}>${wait ? `${ring("answer")}<span class="cl-cut"><em>等你</em> · ${esc(wait.name)}</span>` : `${icon("check")}<span>没有等你的事</span>`}</button>`;
  };
  const PAGES = { work: { new: workNew, rich: workNew, now: workNow }, settings: { new: settingsNew, rich: settingsNew, now: settingsNow }, data: { new: dataNew, rich: dataRich, now: dataNow } };

  /* ───────── 量：一屏里有多少框、阴影、按钮、字、字色、字号 ───────── */
  const BUDGET = { boxes: 4, shadows: 10, buttons: 12, chars: 420, colors: 5, sizes: 4 };
  const measure = () => {
    const win = $("#sheet"), boxes = new Set(), colors = new Set(), sizes = new Set();
    let chars = 0, buttons = 0, shadows = 0;
    const alpha = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return c.includes("transparent") ? 0 : 1; const p = m[1].split(/[ ,/]+/).filter(Boolean); return p.length > 3 ? Number(p[3]) : 1; };
    const frame = win.getBoundingClientRect();
    for (const el of win.querySelectorAll("*")) {
      el.removeAttribute("data-cl-box");
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4 || r.bottom < frame.top || r.top > frame.bottom) continue;
      const s = getComputedStyle(el);
      if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || el.closest("svg.cl-plot, svg.cl-spark, .cl-axis")) continue;
      const edges = ["Top", "Right", "Bottom", "Left"].filter((k) => parseFloat(s[`border${k}Width`]) > 0 && s[`border${k}Style`] !== "none" && alpha(s[`border${k}Color`]) > 0.02).length;
      if (edges >= 3) { boxes.add(el); el.setAttribute("data-cl-box", ""); }
      if (s.boxShadow !== "none") shadows++;
      if (el.matches("button, [role=button], a.mw-btn") && !el.matches("[data-row]")) buttons++;
      const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join("");
      if (own && !el.closest("svg")) { chars += own.length; colors.add(s.color); sizes.add(s.fontSize); }
    }
    return { boxes: boxes.size, shadows, buttons, chars, colors: colors.size, sizes: sizes.size };
  };
  const showBudget = () => {
    const m = measure(), names = { boxes: "框", shadows: "阴影", buttons: "按钮", chars: "字", colors: "字色", sizes: "字号" };
    $("#budget").innerHTML = Object.entries(names).map(([k, n]) => `<span${m[k] > BUDGET[k] ? " data-over" : ""}>${n}<b>${m[k]}</b></span>`).join("");
  };
  const axes = () => {
    document.querySelectorAll(".cl-axis").forEach((el) => el.remove());
    if (!S.xray || S.mode === "now") return;
    const sheet = $("#sheet"), base = sheet.getBoundingClientRect(), mark = (x, name) => { const a = document.createElement("div"); a.className = "cl-axis"; a.dataset.name = name; a.style.left = `${x - base.left}px`; sheet.appendChild(a); };
    const text = $(".cl-head h1, .cl-set-page h1", sheet), due = $(".cl-row__due", sheet), state = $(".cl-row .mw-state-ring", sheet);
    if (state) mark(state.getBoundingClientRect().left, "状态");
    if (text) mark(text.getBoundingClientRect().left, "文字轴");
    if (due && S.page === "work") mark(due.getBoundingClientRect().right, "右轨");
  };

  /* ───────── 画、接线 ───────── */
  const drawPlot = () => {
    const wrap = $("#cl-plot"); if (!wrap) return;
    const w = wrap.clientWidth;
    if (rich()) {
      wrap.innerHTML = `${bars(w)}<div class="cl-tip"></div>`;
      const tip = $(".cl-tip", wrap), band = w / 7, cols = [...wrap.querySelectorAll(".col")];
      wrap.onpointermove = (e) => {
        const i = Math.max(0, Math.min(6, Math.floor((e.clientX - wrap.getBoundingClientRect().left) / band)));
        wrap.dataset.on = ""; cols.forEach((c, at) => c.toggleAttribute("data-on", at === i));
        tip.replaceChildren(); const time = document.createElement("time"); time.textContent = `${WEEK[i]} · ${DAYS[i]}`; tip.append(time);
        for (const [name, v, k] of [["本周", NOW[i], "col"], ["上周", WAS[i], "tick"]]) { const line = document.createElement("div"), key = document.createElement("span"), b = document.createElement("b"); key.className = "cl-key"; key.dataset.k = k; key.textContent = name; b.textContent = `${v} 件`; line.append(key, b); tip.append(line); }
        const left = band * (i + 0.5) + 24; tip.style.transform = `translate(${left + 150 > w ? band * (i + 0.5) - 24 - tip.offsetWidth : left}px, 24px)`;
      };
      wrap.onpointerleave = () => { delete wrap.dataset.on; cols.forEach((c) => c.removeAttribute("data-on")); };
      return;
    }
    wrap.innerHTML = `${plot(w)}<div class="cl-tip"></div>`;
    const { R, x, y } = geo(w), step = R / 6, tip = $(".cl-tip", wrap);
    const at = (clientX) => { const i = Math.max(0, Math.min(6, Math.round(((clientX - wrap.getBoundingClientRect().left) / R) * 6))); show(i); };
    const show = (i) => {
      wrap.dataset.on = "";
      const cross = $("#cl-cross"), band = $("#cl-band");
      if (cross) { cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i)); }
      if (band) band.setAttribute("x", Math.max(0, Math.min(R - step * 0.7, x(i) - step * 0.35)));
      $("#cl-dot-now").setAttribute("cx", x(i)); $("#cl-dot-now").setAttribute("cy", y(NOW[i]));
      $("#cl-dot-was").setAttribute("cx", x(i)); $("#cl-dot-was").setAttribute("cy", y(WAS[i]));
      tip.replaceChildren();
      const time = document.createElement("time"); time.textContent = rich() ? `${WEEK[i]} · ${DAYS[i]}` : DAYS[i]; tip.append(time);
      for (const [name, v, k] of [["本周", NOW[i], ""], ["上周", WAS[i], "dash"]]) { const line = document.createElement("div"), key = document.createElement("span"), b = document.createElement("b"); key.className = "cl-key"; if (k) key.dataset.k = k; key.textContent = name; b.textContent = `${v} 件`; line.append(key, b); tip.append(line); }
      const left = x(i) + 14 + 150 > w ? x(i) - 14 - tip.offsetWidth : x(i) + 14;
      tip.style.transform = `translate(${left}px, ${Math.max(0, y(Math.max(NOW[i], WAS[i])) - 30)}px)`;
    };
    wrap.onpointermove = (e) => at(e.clientX);
    wrap.onpointerleave = () => delete wrap.dataset.on;
  };
  const wirePage = () => {
    drawPlot();
    const share = $("#cl-share");
    if (share) {
      const pick = (i) => { share.querySelectorAll("[data-i]").forEach((el) => el.toggleAttribute("data-on", el.dataset.i === i)); share.toggleAttribute("data-pick", i != null); };
      for (const el of share.querySelectorAll("[data-i]")) { el.onpointerenter = el.onfocus = () => pick(el.dataset.i); el.onpointerleave = el.onblur = () => pick(null); }
    }
    const heat = $("#cl-heat");
    if (heat) {
      const tip = $(".cl-tip", heat);
      heat.onpointerover = (e) => { const c = e.target.closest("i"); if (!c) { delete heat.dataset.on; return; } heat.dataset.on = ""; tip.replaceChildren(); const t = document.createElement("time"), b = document.createElement("b"); t.textContent = c.dataset.d; b.textContent = `办完 ${c.dataset.n} 件`; tip.append(t, b); const r = c.getBoundingClientRect(), o = heat.getBoundingClientRect(); tip.style.transform = `translate(${Math.min(r.left - o.left, o.width - 140)}px, ${r.top - o.top - 52}px)`; };
      heat.onpointerleave = () => delete heat.dataset.on;
    }
  };
  const render = (keepRects) => {
    const before = new Map();
    if (keepRects) for (const el of document.querySelectorAll("[data-row]")) before.set(el.dataset.id, el.getBoundingClientRect());
    document.documentElement.dataset.theme = document.documentElement.dataset.resolvedTheme = S.theme;
    try { localStorage.setItem("molis-work:theme", S.theme); } catch { /* 没有存储：只是这一次不记 */ }
    const [tabIcon, tabName] = TAB[S.page];
    $("#top").innerHTML = `<span class="cl-top__nav"><span>${icon("chevron-left")}</span><span>${icon("chevron-right")}</span></span><span class="cl-tab">${icon("home")}十二月发布</span><span class="cl-tab" aria-current="page">${icon(tabIcon)}${tabName}</span><span class="cl-tab">${icon("plus")}</span>`;
    $("#sheet").innerHTML = PAGES[S.page][S.mode]();
    $("#foot").innerHTML = foot();
    $("#win").toggleAttribute("data-xray", S.xray);
    $("#win").toggleAttribute("data-rich", rich());
    for (const [id, value] of [["page", S.page], ["mode", S.mode], ["theme", S.theme]]) for (const b of document.querySelectorAll(`#${id} button`)) b.setAttribute("aria-pressed", String(b.value === value));
    $("#xray").setAttribute("aria-pressed", String(S.xray));
    wirePage();
    for (const el of document.querySelectorAll("[data-row]")) {
      const was = before.get(el.dataset.id); if (!was) continue;
      const now = el.getBoundingClientRect(), dy = was.top - now.top;
      if (Math.abs(dy) > 1) el.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 420, easing: "cubic-bezier(.22,1,.36,1)" });
    }
    for (const it of S.items) delete it.arrived;
    requestAnimationFrame(() => { showBudget(); axes(); });
  };
  const open = (id) => { S.open = id; render(); $(`[data-row][data-id="${id}"]`)?.focus({ preventScroll: true }); };
  const close = () => { const id = S.open; S.open = null; render(); $(`[data-row][data-id="${id}"]`)?.focus({ preventScroll: true }); };
  const approve = () => {
    const it = item("t1"); if (!it) return;
    Object.assign(it, { g: "done", state: "done", fact: undefined, soon: false, arrived: true });
    S.items = [...S.items.filter((x) => x !== it && x.g !== "done"), it, ...S.items.filter((x) => x !== it && x.g === "done")];
    S.doneFolded = false; S.open = null; render(true);
  };
  document.addEventListener("click", (e) => {
    const t = e.target;
    const proto = t.closest("#page button, #mode button, #theme button");
    if (proto) { S[proto.parentElement.id] = proto.value; if (proto.parentElement.id !== "theme") S.open = null; return render(); }
    if (t.closest("#xray")) { S.xray = !S.xray; return render(); }
    if (t.closest("[data-approve]")) return approve();
    if (t.closest("[data-close]")) return close();
    if (t.closest("[data-fold]")) { S.doneFolded = !S.doneFolded; return render(); }
    const goto = t.closest("[data-goto]"); if (goto) { S.page = "work"; if (S.mode === "now") S.mode = "rich"; return open(goto.dataset.goto); }
    const skin = t.closest("[data-skin]"); if (skin) { S.skin = skin.dataset.skin; return render(); }
    const range = t.closest("[data-range]"); if (range) { S.range = range.dataset.range; return render(); }
    const act = t.closest("[data-act='hand']"); if (act) { const it = item(act.closest("[data-row]").dataset.id); it.agent = !it.agent; it.fact = it.agent ? "刚交给助理" : undefined; return render(); }
    const r = t.closest("[data-row]"); if (r && !t.closest("[data-act]")) return S.open === r.dataset.id ? close() : open(r.dataset.id);
  });
  document.addEventListener("keydown", (e) => {
    if (S.page !== "work" || S.mode === "now" || e.metaKey || e.ctrlKey) return;
    const rows = [...document.querySelectorAll(".cl-group:not([data-folded]) [data-row]")], at = rows.findIndex((r) => r.dataset.id === (S.open ?? document.activeElement?.dataset?.id));
    const step = { j: 1, ArrowDown: 1, k: -1, ArrowUp: -1 }[e.key];
    if (step) { e.preventDefault(); const next = rows[Math.max(0, Math.min(rows.length - 1, at + step))]; if (!next) return; return S.open ? open(next.dataset.id) : next.focus(); }
    if (e.key === "Enter" && document.activeElement?.matches?.("[data-row]")) { e.preventDefault(); return open(document.activeElement.dataset.id); }
    if (e.key === "Escape" && S.open) return close();
  });
  addEventListener("resize", () => { drawPlot(); showBudget(); axes(); });
  document.getElementById("icons").innerHTML = window.mwKitSprite;
  render();
  const client = document.createElement("script"); client.textContent = window.mwKitClient; document.body.appendChild(client);
})();
