/* 121-3 首页自己排、说一句让助理排、自己做一块，和对话里的工作卡。
   接着 121-1 已确认的那一组细化：编辑仍在原位，建议仍在输入框里。改了什么、为什么写在 README「121-3 首页怎么做」。全部是模拟数据。 */
{
  const on = () => S.bat !== null && (TOPICS()[S.bat]?.n === "121-3" || !!F().b4h || !!F().x12?.home), h = () => (F().h3 ||= fresh()), me = () => S.m === "p:me";
  const fresh = (o = {}) => ({ list: null, hid: [], form: {}, n: {}, w: {}, tall: {}, bg: {}, bare: {}, inst: {}, pics: {}, ink: null, pen: { c: "ink", w: 3 }, edit: 0, see: "", ask: "", ai: null, undo: null, notes: {}, web: 0, webs: "", card: 0, err: "", nomodel: 0, ...o });
  const NOW = "14:20"; P.grip = "M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01";

  /* ---- 每一栏的内容都来自它的主人；同一件事在首页只出现一次，下面的栏只说「在上面」 ---- */
  const row = (mk, t, d, r, v, w) => `<button class="h3r" data-a="${v ? "open" : "toast"}" data-v="${v || none()}">${mk}<span class="nm">${t}</span><span class="d">${d}</span><span class="r">${w != null ? who(w) : ""}<span>${r || ""}</span></span></button>`;
  const SHOWS = () => [[L("日场", "Afternoon", "昼の回"), 62, 80], [L("傍晚", "Early evening", "夕方の回"), 48, 80], [L("夜场", "Night", "夜の回"), 96, 100]];
  const meter = (n, max) => `<span class="h3m" role="img" aria-label="${n} / ${max}"><i style="width:${n / max * 100}%"></i></span>`;
  const quiet = (t, a, v) => `<p class="h3q">${a ? `<button class="lk" data-a="${a}" data-v="${v}">${t}</button>` : t}</p>`;
  const fold = (k, rows, dft) => { const n = h().n[k] || dft, more = rows.length - n; return rows.slice(0, n).join("") + (more > 0 ? quiet(L(`还有 ${more} 条`, `${more} more`, `ほか ${more} 件`), "h3all", k) : ""); };
  const NEWSIGN = () => [[L("夜场多了 7 人报名", "7 more signed up for the night show", "夜の回に7人追加"), "13:52", "data:signup"], [L("场地来信，入口改到东门", "The venue moved the entrance to the east gate", "会場から連絡、入口が東門に変更"), "11:06", "src:venue"], [L("开发者交回报名页改动", "The developer handed back the signup page", "開発者が申込ページの変更を提出"), "10:31", "diff:signup"], [L("海报第二版画好了", "Poster, second version, is ready", "ポスター第2版が完成"), "09:48", "art:1"], [L("志愿者名单补了 3 位", "3 added to the volunteer list", "スタッフ名簿に3人追加"), L("昨天", "Yesterday", "昨日"), "doc:vol"]];
  const LOOKS = () => [["row", L("清单", "List", "リスト")], ["card", L("卡片", "Cards", "カード")], ["num", L("数字", "Number", "数値")], ["bars", L("柱形", "Columns", "棒グラフ")], ["share", L("占比", "Share", "割合")]];
  const DATAB = (f, k) => f === "card" ? `<div class="h3g">${SHOWS().map(([t, n, m]) => `<button class="h3c" data-a="open" data-v="data:signup"><span class="low sm">${t}</span><span class="num">${n}<small> / ${m}</small></span>${meter(n, m)}</button>`).join("")}</div>`
    : f === "num" ? `<button class="h3num" data-a="open" data-v="data:signup"><span class="num">206</span><span class="low sm">${L("三场共 260 位，今天多了 13", "of 260 seats, 13 more today", "全260席、今日 +13")}</span></button>`
    : f === "bars" ? `<div class="h3bars" role="img" aria-label="${SHOWS().map(([t, n, m]) => `${t} ${n} / ${m}`).join(L("，", ", ", "、"))}">${SHOWS().map(([t, n, m]) => `<div><span class="num sm">${n}</span><i style="height:${m}%"><b style="height:${n / m * 100}%"></b></i><span class="low sm el">${t}</span></div>`).join("")}</div>`
    : f === "share" ? `<div class="h3share"><div role="img" aria-label="${L("三场各占多少", "Share of each show", "各回の割合")}">${SHOWS().map(([, n], i) => `<i style="flex:${n};opacity:${[.42, .24, .86][i]}"></i>`).join("")}</div>${SHOWS().map(([t, n], i) => `<p><i style="opacity:${[.42, .24, .86][i]}"></i>${t}<span class="num">${Math.round(n / 206 * 100)}%</span></p>`).join("")}</div>`
    : fold(k, SHOWS().map(([t, n, m]) => row(I("table"), t, meter(n, m), `<span class="num">${n} / ${m}</span>`, "data:signup")), 3);
  /* 图：本人放的一张，或图片插件里的几张；放得下就按本人定的高度，填满或完整显示 */
  const ART = i => `<svg viewBox="0 0 80 60" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><rect width="80" height="60" fill="${["#22304a", "#2d2a44", "#1f3a3d", "#3a2c35"][i]}"/><circle cx="${[58, 24, 52, 30][i]}" cy="${[17, 15, 22, 19][i]}" r="7" fill="#fbeac2"/><path d="M0 ${[44, 41, 46, 42][i]}q20-6 40 0t40 0V60H0z" fill="#fffcdb" opacity=".22"/></svg>`;
  const PIC = k => { const x = h().pics[k]; return `<figure class="h3fig ${h().tall[k] || "m"} ${x.fit || ""}">${x.src ? `<img src="${x.src}" alt="${esc(x.cap || "")}">` : COVER("", "", L("河岸月色插图", "Moonlit riverside", "月夜の川辺"))}${x.cap ? `<figcaption class="low sm">${esc(x.cap)}</figcaption>` : ""}</figure>`; };
  /* 手绘：存的是一笔一笔的线，不是图片；颜色跟主题走，换深浅都看得清 */
  const INKC = { ink: "var(--ink)", accent: "var(--accent)", dot: "var(--dot)", bad: "var(--bad)" };
  const SKETCH = () => [["ink", 3, "M196 40C290 34 372 36 452 42M196 40C198 58 196 70 198 84M452 42C450 60 454 70 450 86M198 84C290 90 370 88 450 86"], ["ink", 3, "M150 138C250 116 400 118 500 140M132 172C250 146 410 148 520 174M116 208C250 178 420 180 540 210"], ["accent", 3, "M556 226C590 214 600 190 592 166M592 166L580 178M592 166L602 180"], ["dot", 3, "M70 196C64 180 84 170 94 184C104 198 88 212 74 204C70 202 70 198 70 196M94 190C108 186 114 180 118 172"]].map(([c, w, d]) => ({ c, w, d }));
  const INK = () => { const s = h(), l = s.ink || [], live = s.edit && s.ask === "ink"; return `<div class="h3ink ${live ? "live" : ""}"><svg id="${live ? "h3ink" : ""}" viewBox="0 0 640 250" role="img" aria-label="${L("手绘：座位怎么摆", "Drawing: how the seats go", "手描き：座席の並べ方")}">${l.map(x => `<path d="${x.d}" stroke="${INKC[x.c]}" stroke-width="${x.w}"/>`).join("")}</svg>${!l.length ? `<p class="low sm">${live ? L("在这里画", "Draw here", "ここに描いてください") : L("还没画", "Nothing drawn yet", "まだ描いていません")}</p>` : ""}</div>`; };
  const PENS = () => { const s = h(), l = s.ink || [], p = s.pen; return `<div class="fx wrap h3pens" role="toolbar" aria-label="${L("画笔", "Pen", "ペン")}">${Object.keys(INKC).map((c, i) => `<button class="h3pc" data-a="h3pen" data-v="c:${c}" aria-pressed="${p.c === c && !p.er}" aria-label="${[L("墨色", "Ink", "黒"), L("蓝", "Blue", "青"), L("橙", "Orange", "オレンジ"), L("红", "Red", "赤")][i]}"><i style="background:${INKC[c]}"></i></button>`).join("")}<span class="seg">${[[3, L("细", "Thin", "細")], [7, L("粗", "Thick", "太")]].map(([w, t]) => `<button data-a="h3pen" data-v="w:${w}" aria-pressed="${p.w === w && !p.er}">${t}</button>`).join("")}<button data-a="h3pen" data-v="er" aria-pressed="${!!p.er}">${L("擦掉一笔", "Erase", "消す")}</button></span>${l.length ? bt(L("撤一笔", "Undo stroke", "1本戻す"), "h3pen", "back", "s q") + bt(L("清空", "Clear", "クリア"), "h3pen", "clear", "s q") : ""}</div>`; };
  const CAL = () => `<div class="h3cal">${[[L("周四", "Thu", "木"), "17", [L("问露台时间", "Ask about the terrace", "テラス確認")]], [L("周五", "Fri", "金"), "18", [L("15:00 提醒志愿者", "15:00 Remind volunteers", "15:00 スタッフに連絡")]], [L("周六", "Sat", "土"), "19", [L("14:00 场地走位", "14:00 Walk-through", "14:00 会場リハ"), L("19:00 放映", "19:00 Screening", "19:00 上映")]]].map(([d, n, l]) => `<div><p><span class="num">${n}</span> <span class="low sm">${d}</span></p>${l.map(t => `<button data-a="open" data-v="cal">${t}</button>`).join("")}</div>`).join("")}</div>`;
  /* 插件自己画的一块：平台只给位置、大小和主题色，里面怎么画归插件 */
  const SKY = () => `<div class="h3sky"><svg viewBox="0 0 220 92" preserveAspectRatio="none" role="img" aria-label="${L("周六逐时：14 点 15 度，19 点 11 度，22 点 8 度，傍晚有风", "Saturday: 15 at 14:00, 11 at 19:00, 8 at 22:00, windy by evening", "土曜：14時15度、19時11度、22時8度、夕方は風")}"><path d="M0 34C40 20 60 24 96 36S170 66 220 70V92H0z" fill="var(--accent)" opacity=".12"/><path d="M0 34C40 20 60 24 96 36S170 66 220 70" fill="none" stroke="var(--accent)" stroke-width="2" vector-effect="non-scaling-stroke"/></svg><div class="fx"><span class="num">11°</span><span class="low sm">${L("周六 19:00，多云有风", "Sat 19:00, cloudy and windy", "土曜19:00、曇り・風")}</span></div></div>`;
  const BLK = () => me() ? {
    recent: { t: L("最近", "Recent", "最近"), i: "clock", n: 5, body: () => fold("recent", [row(I("doc"), L("选片笔记", "Film notes", "作品選びのメモ"), "", L("昨天", "Yesterday", "昨日"), "doc:notes"), row(I("doc"), L("看过的片子", "Films seen", "観た映画"), "", L("周二", "Tue", "火曜"), "doc:films"), row(I("bulb"), L("雨天放映，屏幕要不要加顶", "Rain: does the screen need a cover?", "雨の日、スクリーンに屋根は必要？"), "", L("周一", "Mon", "月曜"))], 5) },
    published: { t: L("发布出去的", "Published", "公開中"), i: "send", n: 5, body: () => row(I("doc"), L("选片笔记", "Film notes", "作品選びのメモ"), L("河岸放映会在用第 2 版", "Riverside screening uses version 2", "川辺の上映会で第2版を使用"), "") }
  } : {
    brief: { t: L("项目简报", "Project brief", "プロジェクト概要"), i: "doc", body: () => `<p class="h3l">${L("周六三场，已报 206 人，夜场只剩 4 个位子。入口改到东门、18:30 开门，指引等你确认。志愿者还有 2 位没回。", "Three shows on Saturday, 206 signed up, 4 seats left at night. Entry moves to the east gate at 18:30 and the guide waits for you. Two volunteers haven't replied.", "土曜は3回上映、申込206人、夜の回は残り4席。入口は東門、18:30開場に変更し、案内は確認待ち。スタッフ2人が未返信です。")}</p>`, tail: () => L("今早写的", "Written this morning", "今朝作成") },
    live: { t: L("进行中的对话", "Conversations under way", "進行中の会話"), i: "chat", n: 5, body: () => fold("live", [
      row(st("you"), L("更新入场指引", "Update the entry guide", "入場案内の更新"), L("等你确认改动", "Waiting for your answer", "変更の確認待ち"), L("刚刚", "now", "たった今"), "doc:guide", 1),
      row(st("you"), L("报名页加场次选择", "Session picker on the signup page", "申込ページに回の選択を追加"), L("等你放行 2 个依赖", "Needs 2 packages approved", "依存2件の許可待ち"), L("13:40", "13:40"), "code:signup", 3),
      row(st("run"), L("夜场座位调整", "Night show seating", "夜の回の座席調整"), L("在等场地方回信", "Waiting on the venue", "会場の返信待ち"), L("昨天", "Yesterday", "昨日"), "data:signup", 2)], 5) },
    data: { t: L("报名表", "Signups", "申込一覧"), i: "table", n: 3, looks: LOOKS, body: k => DATAB(h().form[k] || "row", k) },
    since: { t: L("自你上次来", "Since you were last here", "前回以降"), i: "clock", n: 4, body: () => fold("since", NEWSIGN().map(([t, at, v]) => row(`<span class="tm num">${at}</span>`, t, "", "", v)), 4) },
    todo: { t: L("待办", "To-dos", "ToDo"), i: "todo", n: 4, forms: 1, body: () => row(I("todo"), L("问露台能借到几点", "Ask how late we have the terrace", "テラスの利用終了時刻を確認"), "", L("周四", "Thu", "木曜"), "todos") + row(I("todo"), L("给投影仪买备用灯泡", "Buy a spare projector bulb", "予備のランプを購入"), "", L("周五", "Fri", "金曜"), "todos") + quiet(L("另外 1 件在「进行中的对话」里", "1 more is in Conversations under way", "ほか1件は「進行中の会話」にあります")) },
    images: { t: L("图片", "Images", "画像"), i: "img", opt: 1, tallable: 1, looks: () => [["row", L("图墙", "Wall", "一覧")], ["one", L("一张大的", "One large", "大きく1枚")]], body: k => h().form[k] === "one" ? `<figure class="h3fig ${h().tall[k] || "m"}">${ART(0)}</figure>` : `<div class="h3p ${h().tall[k] || "m"}">${[0, 1, 2, 3].map(i => `<button data-a="open" data-v="art:1" aria-label="${L("海报", "Poster", "ポスター")} ${i + 1}">${ART(i)}</button>`).join("")}</div>` },
    cal: { t: L("这几天", "Coming days", "今後の予定"), i: "cal", opt: 1, body: CAL },
    sky: { t: L("周六天气", "Saturday weather", "土曜の天気"), i: "globe", opt: 1, tail: () => L("天气插件画的", "Drawn by Weather", "天気プラグインが描画"), body: SKY },
    ...Object.fromEntries(Object.keys(h().inst).map(k => [k, { t: L("报名表", "Signups", "申込一覧"), i: "table", n: 3, looks: LOOKS, copy: 1, body: k2 => DATAB(h().form[k2] || "row", k2) }])),
    ...(h().card ? { card: { t: L("周六还差什么", "What's left for Saturday", "土曜までに残っていること"), i: "spark", own: 1, tail: () => L(`读于 ${NOW}`, `Read at ${NOW}`, `${NOW} 時点`), body: () => ITEMS() } } : {}),
    ...(h().ink ? { ink: { t: L("手绘", "Drawing", "手描き"), i: "brush", own: 1, body: INK } } : {}),
    ...(h().webs ? { web: { t: h().webs === "new" ? L("让助理画", "Assistant draws", "アシスタントが描く") : h().draw === "map" ? L("怎么走到东门", "How to reach the east gate", "東門への行き方") : L("离放映", "Until the show", "上映まで"), i: "code", own: 1, body: WEB } } : {})
  };
  const note = k => ({ t: h().notes[k].t || L("文字", "Text", "テキスト"), i: "note", own: 1, note: 1, body: () => `<p class="h3n">${esc(h().notes[k].b)}</p>` });
  const pic = k => ({ t: h().pics[k].cap || L("图片", "Picture", "画像"), i: "img", own: 1, pic: 1, tallable: 1, body: () => PIC(k) });
  const all3 = () => ({ ...BLK(), ...Object.fromEntries(Object.keys(h().pics).map(k => [k, pic(k)])), ...Object.fromEntries(Object.keys(h().notes).map(k => [k, note(k)])) });
  const order = () => { const a = all3(), base = h().list || Object.keys(a).filter(k => !a[k].opt); return [...base.filter(k => a[k]), ...Object.keys(a).filter(k => !base.includes(k) && !a[k].opt && !h().hid.includes(k))].filter(k => !h().hid.includes(k)); };

  /* ---- 自己做的一块：说一句，原地长出来；每次改动直接生效，能撤一步 ---- */
  function WEB() {
    const s = h().webs, v = h().web;
    if (s === "new") return `<div class="h3w0">${L("画什么都行：图、表、倒计时、小地图。在下面说一句，助理就在这里画出来。", "Anything goes: a picture, a chart, a countdown, a little map. Say it below and it is drawn here.", "図・表・カウントダウン・地図など自由です。下に入力すると、ここに描画します。")}</div>`;
    if (s === "make") return `<div class="h3w0" role="status">${st("run")}<span>${L("在画，先出个轮廓", "Drawing, outline first", "描画中。まず輪郭から")}</span><span class="sp"></span>${bt(L("停下", "Stop", "停止"), "h3web", "stop", "s q")}</div>`;
    if (s === "bad") return `<div class="h3w0"><span>${L("这一块没跑起来，别的栏照常。", "This block didn't run. Everything else is fine.", "このブロックは動作しませんでした。ほかは正常です。")}</span><span class="sp"></span>${bt(L("撤回上一步", "Undo last change", "1つ前に戻す"), "h3web", "undo", "s q")}${bt(L("让助理修", "Have it fixed", "修正を依頼"), "h3web", "fix", "s")}</div>`;
    if (h().draw === "map") return `<div class="h3map"><svg viewBox="0 0 640 250" role="img" aria-label="${L("从地铁口走到东门：过桥，绕开封闭的沿河步道，约 9 分钟", "From the metro to the east gate: over the bridge, around the closed river path, about 9 minutes", "駅から東門まで：橋を渡り、閉鎖中の川沿いを避けて約9分")}"><path d="M-10 168C120 128 190 214 320 176S520 120 660 158V262H-10z" fill="var(--accent)" opacity=".13"/><path d="M40 150C150 116 206 190 318 158S470 122 560 130" fill="none" stroke="var(--bad)" stroke-width="3" stroke-dasharray="3 9" stroke-linecap="round" opacity=".75"/><path d="M58 92C120 60 190 58 250 76S360 112 420 84 500 62 556 88" fill="none" stroke="var(--ink)" stroke-width="5" stroke-linecap="round"/><path d="M236 62l22 30M248 56l22 30" stroke="var(--ink)" stroke-width="2.4" stroke-linecap="round"/><circle cx="56" cy="92" r="9" fill="var(--paper)" stroke="var(--ink)" stroke-width="4"/><path d="M558 88v-42l26 10-26 11" fill="var(--dot)" stroke="var(--ink)" stroke-width="2.4" stroke-linejoin="round"/><g fill="var(--ink)" font-size="16" font-weight="600"><text x="30" y="66">${L("地铁 2 口", "Metro exit 2", "駅 2番出口")}</text><text x="${v > 1 ? 480 : 500}" y="122">${L("东门 18:30", "East gate 18:30", "東門 18:30")}</text></g><g fill="var(--low)" font-size="14"><text x="268" y="52">${L("过桥", "Over the bridge", "橋を渡る")}</text><text x="214" y="206">${L("沿河步道这周封闭", "River path closed this week", "川沿いの道は今週閉鎖")}</text>${v > 1 ? `<text x="404" y="60">${L("走路 9 分钟", "9 min walk", "徒歩9分")}</text>` : ""}</g></svg></div>`;
    return `<div class="h3w"><div class="big num">3<small>${L("天", " days", "日")}</small></div><div class="h3wb">${SHOWS().map(([t, n, m], i) => `<div><span class="low sm">${t}</span>${meter(n, m)}<span class="num sm">${n}${v > 1 ? `<em>+${[4, 2, 7][i]}</em>` : ""}</span></div>`).join("")}</div></div>`;
  }

  /* ---- 工作卡：挑出来的东西各由主人给出名字、现在的值和能做的事；助理只挑、只排、写一句为什么 ---- */
  const CI = () => ({
    vol: { i: "todo", t: L("志愿者到场", "Volunteers", "スタッフの参加"), d: h().sent ? L("已发给 2 位，等回复", "Sent to 2, waiting", "2人に送信済み、返信待ち") : L("16 位确定，2 位没回", "16 in, 2 haven't replied", "16人確定、2人未返信"), a: h().sent ? "" : bt(L("问这 2 位", "Ask the 2", "2人に確認"), "h3do", "vol", "s", `aria-expanded="${h().see === "vol"}"`) },
    guide: { i: "doc", t: L("入场指引", "Entry guide", "入場案内"), d: L("改动等你确认", "A change waits for you", "変更の確認待ち"), a: bt(L("去确认", "Review", "確認する"), "open", "doc:guide", "s") },
    night: { i: "table", t: L("夜场座位", "Night show seats", "夜の回の座席"), d: `<span class="num">96 / 100</span>`, a: bt(L("看报名", "See signups", "申込を見る"), "open", "data:signup", "s") },
    sky: { i: "globe", t: L("周六天气", "Saturday weather", "土曜の天気"), s: L("外部工具", "Outside tool", "外部ツール"), d: h().sky === "run" ? L("在查…", "Checking…", "確認中…") : h().sky === "ok" ? L("多云，8 到 15 度，傍晚有风", "Cloudy, 8 to 15°C, windy by evening", "曇り、8〜15度、夕方は風あり") : h().sky === "bad" ? L("天气服务没回应", "The weather service didn't answer", "天気サービスから応答なし") : L("会把城市和日期发给天气服务", "Sends the city and date to a weather service", "都市名と日付を天気サービスに送信"), a: h().sky === "ok" || h().sky === "run" ? "" : bt(h().sky === "bad" ? L("再查一次", "Try again", "再確認") : L("查一下", "Check", "確認"), "h3do", "sky", "s") },
    skill: { i: "edit", t: L("写到场提醒", "Write a reminder", "リマインダーを作成"), s: L("技能", "Skill", "スキル"), d: L("按你上次的口气起草", "Drafts in the tone you used last time", "前回の文体で下書き"), a: bt(L("起草", "Draft", "下書き"), "h3do", "skill", "s") }
  });
  const PICK = () => (h().pick ||= ["vol", "guide", "sky", "skill"]);
  const DRAFT = () => `<div class="h3d"><p>${L("周六 18:00 能到东门帮忙吗？能来的话回个 1 就行。", "Can you help at the east gate at 18:00 on Saturday? Just reply 1 if so.", "土曜18時に東門を手伝えますか？可能なら「1」と返信してください。")}</p><div class="fx wrap"><span class="low sm">${L("发给阿岩、小满 · 发出后收不回", "To Ayan and Xiaoman · cannot be recalled", "宛先：アヤン、小満 · 送信後は取り消せません")}</span><span class="sp"></span>${bt(L("先不发", "Not yet", "送らない"), "h3do", "vol", "s q")}${bt(L("发出", "Send", "送信"), "h3do", "sent", "s p")}</div></div>`;
  const ITEMS = () => { const a = CI(), l = PICK(), ed = h().swap; return `<div class="h3k">${l.map((k, i) => { const x = a[k]; return `<div class="h3i" data-b="i-${k}">${I(x.i)}<span class="nm">${x.t}${x.s ? `<small>${x.s}</small>` : ""}</span><span class="d">${x.d}</span><span class="r">${ed ? `${ib("up", L("上移", "Move up", "上へ"), "h3it", "up:" + k, "", i ? "" : "disabled")}${ib("x", L("拿掉", "Take off", "外す"), "h3it", "off:" + k)}` : x.a}</span></div>${k === "vol" && h().see === "vol" && !ed ? DRAFT() : ""}`; }).join("")}${h().gone ? `<p class="h3q">${L("有一样你现在看不到了，已经撤下。", "Something here is no longer available to you and was removed.", "閲覧できなくなった項目を1件外しました。")}</p>` : ""}${ed ? `<div class="fx wrap h3a">${Object.keys(a).filter(k => !l.includes(k)).map(k => bt(I("plus") + a[k].t, "h3it", "on:" + k, "s q")).join("")}</div>` : ""}</div>`; };
  const TEXT = () => `<div class="h3x">${PICK().map(k => { const x = CI()[k], d = k === "skill" ? L("可以按你上次的口气起草", "can draft in the tone you used last time", "前回の文体で下書きできます") : k === "sky" && !h().sky ? L("还没查", "not checked yet", "未確認") : x.d; return `<div>${x.t}：${d}</div>`; }).join("")}</div>`.replaceAll("：", L("：", ": ", "："));
  function TALK() {
    const s = h().talk;
    return `<div class="me">${L("周六还差什么？把要办的放一起。", "What's left for Saturday? Put it all in one place.", "土曜までに残っていることは？まとめて見せて。")}</div>${s === "think" ? says(0, `<span class="low" role="status">${L("在看这个项目里能用上的…", "Looking at what this project can use…", "このプロジェクトで使えるものを確認中…")}</span>`) : s === "plain" ? says(0, `${L("这次没拼成卡，先把事情写给你。", "I couldn't build a card this time, so here it is in words.", "今回はカードを作成できなかったため、文章でお伝えします。")}${TEXT()}`) :
      says(0, L("人和指引各差一步，天气还没查。", "One step left on people, one on the guide, and the weather is unchecked.", "スタッフと案内がそれぞれあと一歩。天気は未確認です。"), `<section class="bd h3card" aria-label="${L("周六还差什么", "What's left for Saturday", "土曜までに残っていること")}"><header><span class="b">${L("周六还差什么", "What's left for Saturday", "土曜までに残っていること")}</span><span class="low sm">${L(`读于 ${NOW}`, `Read at ${NOW}`, `${NOW} 時点`)}</span></header>${h().text ? TEXT() : ITEMS()}<footer>${h().swap ? "" : h().card ? `<span class="low sm">${L("在首页了", "On the home page", "ホームに追加済み")}</span>${bt(L("去看", "See it", "見る"), "h3goto", "", "s q")}` : bt(I("home") + L("留在首页", "Keep on home", "ホームに残す"), "h3keep", "", "s")}<span class="sp"></span>${h().swap ? bt(L("好了", "Done", "完了"), "h3swap", "", "s") : bt(L("换一换", "Change", "入れ替え"), "h3swap", "", "s q") + bt(h().text ? L("看卡片", "Card", "カード") : L("看文字", "Text", "テキスト"), "h3text", "", "s q")}</footer></section>`)}`;
  }

  /* ---- 首页 ---- */
  const EDITROW = (k, b) => {
    const s = h();
    const pick = (a, c, l, t) => `<span class="fx ${a}"><span class="low sm">${t}</span><span class="seg">${l.map(([v, x]) => `<button data-a="${a}" data-v="${k}:${v}" aria-pressed="${String(v) === String(c)}">${x}</button>`).join("")}</span></span>`;
    const tog = (f, on, t) => `<span class="fx sm">${t}${sw(on, "h3tog", f + ":" + k, t)}</span>`;
    const size = `${pick("h3w", W3(k), [[2, "⅓"], [3, "½"], [4, "⅔"], [6, L("整行", "Full", "全幅")]], L("宽度", "Width", "幅"))}${b.tallable ? pick("h3tall", s.tall[k] || "m", [["s", L("矮", "Low", "低")], ["m", L("中", "Medium", "中")], ["l", L("高", "Tall", "高")]], L("高度", "Height", "高さ")) : ""}${b.pic ? pick("h3fit", s.pics[k].fit || "", [["", L("填满", "Fill", "全面")], ["whole", L("完整", "Whole", "全体")]], L("显示", "Fit", "表示")) : ""}${tog("bare", !s.bare[k], L("标题", "Title", "タイトル"))}${b.pic ? "" : tog("bg", s.bg[k], L("浅底", "Tint", "背景"))}`;
    const top = b.note ? `<input class="tx" id="h3nt" data-k="${k}" value="${esc(s.notes[k].t)}" placeholder="${L("标题，可以不写", "Title, optional", "タイトル（任意）")}" aria-label="${L("标题", "Title", "タイトル")}"><textarea class="tx" id="h3nb" data-k="${k}" rows="3" placeholder="${L("写点什么", "Write something", "内容を入力")}" aria-label="${L("内容", "Text", "本文")}">${esc(s.notes[k].b)}</textarea>`
      : b.pic ? `<div class="fx wrap"><input class="tx" id="h3cap" data-k="${k}" style="flex:1 1 180px;margin:0" value="${esc(s.pics[k].cap || "")}" placeholder="${L("图片说明，读屏也会念", "Caption, also read aloud", "説明（読み上げにも使用）")}" aria-label="${L("图片说明", "Caption", "説明")}">${bt(L("换一张", "Replace", "差し替え"), "h3file", k, "s")}</div>` : k === "ink" ? PENS() : "";
    const does = b.own || b.copy ? bt(k === "card" ? L("从首页拿掉", "Take off home", "ホームから外す") : L("删掉", "Delete", "削除"), "h3del", k, "s q") : "", web = k === "web" && s.webs === "ok" ? `<span class="low sm">${L("要改就在下面说", "Say below what to change", "変更は下に入力")}</span>${s.web > 1 ? bt(L("撤回上一步", "Undo last change", "1つ前に戻す"), "h3web", "undo", "s q") : ""}` : k === "card" ? bt(s.swap ? L("好了", "Done", "完了") : L("换一换", "Change", "入れ替え"), "h3swap", "", "s q") : "";
    const n = s.n[k] || b.n;
    return `<div class="h3o">${top}<div class="fx wrap">${b.looks ? pick("h3form", s.form[k] || "row", b.looks(), L("样子", "Look", "表示")) : ""}${b.n && (s.form[k] || "row") === "row" ? pick("h3n", n, [...new Set([3, b.n, 8])].sort((x, y) => x - y).map(x => [x, x]), L("先显示", "Show first", "最初の件数")) : ""}${size}<span class="sp"></span>${web}${does}</div></div>`;
  };
  const W3 = k => h().w[k] || (["sky"].includes(k) ? 3 : 6);
  function sections(list, a) {
    const s = h(), p = s.ai?.now ? s.ai : null, was = p?.was || [];
    return list.map((k, i) => {
      const b = a[k], from = p ? was.indexOf(k) : -1, moved = p && p.on.includes(k) && (from !== i || p.form?.[k] || p.wide?.[k] || from < 0), tag = !moved ? "" : from < 0 ? L("新加的", "Added", "追加") : p.form?.[k] ? L("换了样子", "New look", "表示を変更") : p.wide?.[k] ? L("放到半行", "Now half width", "半幅に変更") : L(`原来第 ${from + 1}`, `Was no. ${from + 1}`, `以前は${from + 1}番目`);
      const open = s.edit && s.ask === k;
      return `<section class="h3b w${W3(k)} ${s.edit ? "ed" : ""} ${open ? "open" : ""} ${moved ? "mv" : ""} ${s.bg[k] ? "bg" : ""} ${s.bare[k] || (b.pic && !s.edit) ? "bare" : ""}" data-b="${k}"><div class="h3h">${s.edit ? `<button class="h3grip" data-grip="${k}" aria-label="${L("拖动，或按上下键移动", "Drag, or move with the arrow keys", "ドラッグ、または上下キーで移動")} ${esc(b.t)}">${I("grip")}</button><button class="nm" data-a="h3see" data-v="${k}" aria-expanded="${open}">${b.t}${I("down")}</button>` : `<h2>${b.t}</h2>`}${tag ? `<span class="h3tag">${tag}</span>` : ""}<span class="sp"></span>${s.edit ? bt(L("收起", "Put away", "しまう"), "h3hide", k, "s q") : `<span class="low sm">${b.tail?.() || ""}</span>`}</div>${open ? EDITROW(k, b) : ""}<div class="h3v" ${s.edit && !(k === "web" && s.webs !== "ok") && !(k === "ink" && open) && !(b.own && s.swap) ? "inert" : ""}>${b.body(k)}</div>${s.edit ? `<button class="h3rs" data-rs="${k}" aria-label="${L("拖动改宽度，或按左右键", "Drag to change width, or use left and right", "ドラッグまたは左右キーで幅を変更")} ${esc(b.t)}"></button>` : ""}</section>`;
    }).join("");
  }
  /* 能放什么：先是本人自己的，再按插件列出它声明过的每一种；小样就是放上去的样子 */
  const MINI = { ink: `<svg viewBox="0 0 80 44"><path d="M10 30C20 8 28 10 30 24S44 38 50 20 64 8 70 20" fill="none" stroke="var(--ink)" stroke-width="2.6" stroke-linecap="round"/></svg>`, pic: `<svg viewBox="0 0 80 44" preserveAspectRatio="xMidYMid slice"><rect width="80" height="44" fill="#22304a"/><circle cx="58" cy="13" r="6" fill="#fbeac2"/><path d="M0 31q20-6 40 0t40 0V44H0z" fill="#fffcdb" opacity=".22"/></svg>`, wall: [0, 1, 2].map(i => `<u style="background:${["#22304a", "#2d2a44", "#1f3a3d"][i]}"></u>`).join(""), text: `<s style="width:70%"></s><s></s><s style="width:52%"></s>`, web: `<b>3</b><s style="width:44%"></s>`, row: `<s></s><s></s><s></s>`, card: `<em></em><em></em><em></em>`, num: `<b>206</b>`, bars: `<q style="height:62%"></q><q style="height:46%"></q><q style="height:92%"></q>`, share: `<i style="flex:3;opacity:.4"></i><i style="flex:2;opacity:.2"></i><i style="flex:5;opacity:.8"></i>`, cal: `<em></em><em></em><em></em>`, sky: `<svg viewBox="0 0 80 44" preserveAspectRatio="none"><path d="M0 14C20 8 30 16 44 20S70 32 80 32" fill="none" stroke="var(--accent)" stroke-width="2"/></svg>` };
  const TILE = (m, t, a, v, x = "") => `<button class="h3t" data-a="${a}" data-v="${v}" ${x}><span class="h3mi ${m}" aria-hidden="true">${MINI[m]}</span><span class="el">${t}</span></button>`;
  const ADD = a => {
    const s = h(), off = s.hid.filter(k => a[k]), on = order(), G = (t, l) => l.length ? `<div class="h3ag" style="--c:${l.length}"><p class="low sm">${t}</p><div>${l.join("")}</div></div>` : "";
    return `<section class="h3add" data-b="add"><div class="h3h"><h2>${L("加到首页", "Add to home", "ホームに追加")}</h2></div>${off.length ? `<div class="h3ag"><p class="low sm">${L("收起来的", "Put away", "しまったもの")}</p><div class="fx wrap" style="display:flex">${off.map(k => bt(I(a[k].i) + a[k].t, "h3show", k, "s", `data-off="${k}"`)).join("")}</div></div>` : ""}
      <div class="h3agl">${G(L("你自己的", "Your own", "自分のもの"), [TILE("pic", L("图片", "Picture", "画像"), "h3file", ""), TILE("text", L("文字", "Text", "テキスト"), "h3text+", ""), ...(s.ink ? [] : [TILE("ink", L("手绘", "Draw by hand", "手描き"), "h3pen", "new")]), ...(s.webs ? [] : [TILE("web", L("让助理画", "Assistant draws", "アシスタントが描く"), "h3web", "new")])])}
      ${me() ? "" : G(L("报名表", "Signups", "申込一覧"), LOOKS().map(([f, t]) => TILE(f, t, "h3put", "data:" + f))) + G(L("图片插件", "Images plugin", "画像プラグイン"), on.includes("images") ? [] : [TILE("wall", L("图墙", "Wall", "一覧"), "h3put", "images:row"), TILE("pic", L("一张大的", "One large", "大きく1枚"), "h3put", "images:one")]) + G(L("日历", "Calendar", "カレンダー"), on.includes("cal") ? [] : [TILE("cal", L("这几天", "Coming days", "今後の予定"), "h3put", "cal:row")]) + G(L("天气插件", "Weather plugin", "天気プラグイン"), on.includes("sky") ? [] : [TILE("sky", L("逐时，它自己画的", "Hourly, drawn by itself", "時間別（独自描画）"), "h3put", "sky:row")])}</div>
      ${me() ? "" : `<p class="low sm">${L("幻灯片还没有内容，做了第一份就能放上来。也可以把图片直接拖进这一页。", "Slides has nothing yet. You can also drop pictures straight onto this page.", "スライドはまだ空です。画像はこのページに直接ドロップできます。")}</p>`}<input type="file" accept="image/*" multiple hidden id="h3pick"></section>`;
  };
  function BAR() {
    const s = h();
    if (s.ai?.wait) return `<div class="h3bar" data-b="bar"><span class="fx" role="status">${st("run")}${L("在看这几栏里有什么，页面先不动", "Looking at what is in each section. The page stays as it is", "各セクションの内容を確認中。ページはまだ変わりません")}</span><span class="sp"></span>${bt(L("停下", "Stop", "停止"), "h3ai", "stop", "s q")}</div>`;
    if (s.ai?.now) return `<div class="h3bar pv" data-b="bar"><div class="h3why"><p class="b">${s.ai.t}</p><p class="low sm">${s.ai.why}</p><div class="fx wrap" role="group" aria-label="${L("改了哪几处", "What changes", "変更箇所")}">${s.ai.ch.map(([k, t]) => `<button class="h3ch" role="checkbox" aria-checked="${s.ai.on.includes(k)}" data-a="h3ch" data-v="${k}"><span class="ck">${I("check")}</span>${t}</button>`).join("")}</div></div><div class="fx">${bt(L("不要", "Discard", "やめる"), "h3ai", "no", "s q")}${bt(L("就这样排", "Use this", "この配置にする"), "h3ai", "yes", "s p")}</div></div>`;
    if (!s.edit) return "";
    const say = s.err === "save" ? `<span role="alert">${L("没存上，你排的还在这里。", "Not saved yet. Your layout is still here.", "まだ保存されていません。配置はこのまま残っています。")}</span>${bt(L("再存一次", "Save again", "もう一度保存"), "h3ai", "resave", "s")}` : s.err === "ai" ? `<span role="status">${L("没排成，原来的顺序没动。直接拖也行。", "That didn't work out. Your order is unchanged, and you can still drag.", "整理できませんでした。元の順序のままです。ドラッグでも変更できます。")}</span>${bt(L("再试一次", "Try again", "再試行"), "h3ai", "again", "s q")}` : s.nomodel ? `<span>${L("没有能用的模型，手动排照常。", "No model is available. Arranging by hand still works.", "使えるモデルがありません。手動での変更は可能です。")}</span>${bt(L("去设置模型", "Set up a model", "モデルを設定"), "toast", L("打开设置 › 模型", "Opens Settings › Models", "設定 › モデルを開きます"), "s q")}` : `<span class="low sm">${L("拖到旁边就并排，拖右下角改宽度，点名字改样子。改了就存，只影响你自己。", "Drag beside another to share a row, drag the corner to resize, press a name for its look. Saved as you go, only for you.", "横にドラッグで並列、右下で幅、名前で表示を変更。自動保存され、変わるのは自分の画面だけです。")}</span>`;
    return `<div class="h3bar" data-b="bar"><div class="fx wrap">${say}</div><span class="sp"></span><div class="fx">${s.undo ? bt(L("撤销", "Undo", "元に戻す"), "h3ai", "undo", "s q") : ""}${s.list || s.hid.length || Object.keys(s.w).length ? bt(L("恢复默认", "Reset", "標準に戻す"), "h3ai", "reset", "s q") : ""}${bt(L("完成", "Done", "完了"), "h3ai", "done", "s p")}</div></div>`;
  }
  /* 依据：这一页的内容读自哪里；读不到的能重读，停用的能启用。现在产品放在右边一列，自由版面里收成页尾一行 */
  const SRC = () => { const s = h(), l = [["doc", L("项目简报", "Project brief", "プロジェクト概要"), L("正常", "Fine", "正常")], ["table", L("报名表", "Signups", "申込一覧"), L("有新的", "New", "新着")], ["todo", L("待办", "To-dos", "ToDo"), L("正常", "Fine", "正常")], ["mail", L("订阅", "Feed", "フィード"), s.reread ? L("正常", "Fine", "正常") : L("没读到", "Not read", "読み取れません"), s.reread ? "" : bt(L("重读", "Read again", "再読込"), "h3src", "again", "s q")], ["bulb", L("灵光", "Ideas", "ひらめき"), s.ideas ? L("正常", "Fine", "正常") : L("已停用", "Off", "無効"), s.ideas ? "" : bt(L("启用", "Turn on", "有効にする"), "h3src", "on", "s q")]]; return `<section class="h3src" data-b="src"><button class="h3sh" data-a="h3src" data-v="open" aria-expanded="${!!s.src}">${L("依据", "Sources", "参照元")}<span class="low">${L(`读于 ${NOW}`, `Read at ${NOW}`, `${NOW} 時点`)}${s.reread ? "" : L(" · 1 个没读到", " · 1 not read", " · 1件は未読込")}</span>${I("down")}</button>${s.src ? `<div>${l.map(([i, n, w, b]) => `<div class="h3sr">${I(i)}<span>${n}</span><span class="low sm">${w}</span>${b || ""}</div>`).join("")}</div>` : ""}</section>`; };
  A.h3src = v => { const s = h(); if (v === "open") s.src = !s.src; if (v === "again") s.reread = 1; if (v === "on") s.ideas = 1; paint(`[data-a=h3src][data-v=open]`); };
  const home0 = REG.home.render;
  REG.home.render = id => {
    if (!on() || (S.m !== "p:river" && !me())) return home0(id);
    const s = h(), a = all3(), p = s.ai?.now, list = order(), gone = p ? s.ai.was.filter(k => !list.includes(k)) : [];
    const head = `<div class="h3top"><div><p class="low sm">${me() ? L("只有你能看到", "Only you can see this", "自分だけに表示") : L("项目首页", "Project home", "プロジェクトホーム")}</p><h1 class="pg">${WS()[S.m].t}</h1></div><span class="sp"></span>${s.edit || s.ai || s.empty ? "" : bt(I("edit") + L("自定义首页", "Customize home", "ホームを編集"), "h3ai", "edit", "s q", 'id="h3e"')}</div>`;
    const fixed = me() ? `${home0(id).match(/<div class="jl">[\s\S]*?<\/div>/)[0]}<div class="h3b" data-b="fix"><div class="h3h"><h2>${L("所有项目的待办", "To-dos across projects", "全プロジェクトのToDo")}</h2></div><div class="h3v">${row(I("todo"), L("问露台能借到几点", "Ask how late we have the terrace", "テラスの利用終了時刻を確認"), L("河岸放映会", "Riverside screening", "川辺の上映会"), L("周四", "Thu", "木曜"), "todos")}</div></div>` : "";
    return `<div class="sc h3">${head}${BAR()}${fixed}<div class="h3grid">${sections(list, a)}</div>${gone.length ? `<p class="h3q" data-b="gone">${L("收起来的：", "Put away: ", "しまうもの：")}${gone.map(k => a[k].t).join(L("、", ", ", "、"))}${L("。随时能放回来。", ". You can put them back any time.", "。いつでも戻せます。")}</p>` : ""}${s.edit && !s.ai ? ADD(a) : ""}${!me() && !s.edit && !s.ai && list.length ? SRC() : ""}</div>`;
  };
  const chat0 = REG.chat.render;
  REG.chat.render = id => { const x = chat0(id); if (!on() || !h().talk) return x; const at = x.indexOf('<div class="th">'); return at < 0 ? x : `${x.slice(0, at)}<div class="th">${TALK()}${msgs(S.last)}</div></div>`; };

  /* ---- 只移动真的换了位置的，别的不动 ---- */
  const boxes = () => Object.fromEntries($$(".h3 [data-b], .h3card [data-b]").map(x => [x.dataset.b, x.getBoundingClientRect()]));
  function paint(focus) {
    const was = boxes(), say = $("#say").value; draw(); $("#say").value = say; foot();
    if (!still()) $$(".h3 [data-b], .h3card [data-b]").forEach(x => { const o = was[x.dataset.b], n = x.getBoundingClientRect(); if (!o) return x.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 260, easing: "cubic-bezier(.2,.8,.2,1)" }); const dy = o.top - n.top, dx = o.left - n.left; if (Math.abs(dy) + Math.abs(dx) > 1 && !size3) x.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: "none" }], { duration: 280, easing: "cubic-bezier(.2,.8,.2,1)" }); });
    if (focus) $(focus)?.focus({ preventScroll: true });
  }
  const snap = () => { const s = h(); return { ink: s.ink && s.ink.slice(), list: s.list, hid: s.hid, form: s.form, n: s.n, w: s.w, tall: s.tall, bg: s.bg, bare: s.bare, inst: s.inst, pics: structuredClone(s.pics), notes: structuredClone(s.notes) }; };
  const put = o => { const s = h(), was = snap(); Object.assign(s, o); s.undo = was; s.err = s.failsave ? "save" : ""; };
  const move = (k, to) => { const l = order(), i = l.indexOf(k); if (to < 0 || to >= l.length || i === to) return false; l.splice(i, 1); l.splice(to, 0, k); put({ list: l }); return true; };

  /* ---- 说一句：输入框换成跟这一页说话，建议仍在框里第一行 ---- */
  const target = () => !on() || S.conv ? "" : cur() !== "home" ? "" : h().webs === "new" || (h().webs === "ok" && h().edit && h().ask === "web") ? "web" : (h().edit || h().ai?.now) && !h().nomodel ? "home" : "";
  const HINT = () => target() === "web" ? (h().webs === "new" ? [L("画一张从地铁走到东门的路线图", "Draw the way from the metro to the east gate", "駅から東門までの道順を描いて"), L("离放映还有几天，三场各报了多少", "Days until the show, and signups for each", "上映までの日数と各回の申込数")] : h().draw === "map" ? [L("写上要走几分钟", "Add how long the walk takes", "徒歩時間も表示")] : [L("标出今天多了几个", "Show how many joined today", "今日の増加数も表示")]) : h().ai?.now ? [L("报名用卡片", "Signups as cards", "申込はカードで")] : !order().length ? [] : me() ? [L("最近的放前面，少放几条", "Recent first, fewer rows", "最近を先頭に、件数は少なめ")] : [L("报名放前面，近况收起来", "Signups first, put the news away", "申込を先頭に、近況はしまう"), L("海报放左边，报名用柱形放右边", "Posters on the left, signups as columns on the right", "左にポスター、右に申込の棒グラフ"), L("只留等我的", "Only what waits for me", "自分待ちのものだけ")];
  const foot0 = foot; foot = () => {
    foot0(); const t = target(); $("#cap").classList.toggle("h3to", !!t); if (!t || S.rec) return;
    const ta = $("#say"), ch = $("#ch"), w = t === "web" ? L("这一块", "This block", "このブロック") : L("这一页怎么排", "How to arrange this page", "このページの配置");
    ta.placeholder = t === "web" ? (h().webs === "new" ? L("想在这一块看什么？", "What should this block show?", "何を表示しますか？") : L("这一块要改什么？", "What should change here?", "何を変更しますか？")) : h().ai?.now ? L("还要怎么改？", "What else should change?", "ほかに変更しますか？") : kind() === "phone" ? L("说一句想怎么排", "Say how to arrange it", "配置の希望を入力") : L("说一句想怎么排，或者直接拖", "Say how to arrange it, or just drag", "配置の希望を入力、またはドラッグ"); ta.setAttribute("aria-label", w);
    if (!ta.value && !h().ai?.wait && HINT().length) { ch.hidden = false; ch.style.flexWrap = "wrap"; ch.innerHTML = HINT().slice(0, kind() === "phone" ? 2 : 3).map(x => `<button class="pl" data-a="say" data-v="${esc(x)}">${x}</button>`).join(""); }
    grow();
  };
  const later = (ms, f) => { const x = F().h3; setTimeout(() => { if (F().h3 === x && on()) f(); }, ms); };
  function suggest(text) {
    const s = h(), was = s.ai?.was || order(), base = s.ai?.base || snap(); s.last = text; s.err = ""; const keep = s.ai?.now ? s.ai : null;
    if (keep) { Object.assign(keep, { form: { data: "card" }, on: [...new Set([...keep.on, "data"])], t: L("报名放最前，换成卡片；近况收起来", "Signups first, as cards. News put away", "申込を先頭にカード表示。近況はしまう") }); keep.want.form = { ...base.form, data: "card" }; mix(); return paint("[data-v=yes]"); }
    s.ai = { wait: 1, base, was }; s.edit = 0; s.ask = ""; paint(); $("#say").blur();
    later(1100, () => {
      if (!s.ai?.wait) return; if (s.failai) { s.failai = 0; s.ai = null; s.edit = 1; s.err = "ai"; return paint("[data-v=again]"); }
      const mine = me(), only = /只留|Only what|だけ/.test(text), side = /左边|on the left|左に/.test(text);
      s.ai = { now: 1, base, was, on: [], ...(mine ? { t: L("现在的顺序已经合你说的，只是少放几条", "Your order already fits. Only fewer rows", "順序はご希望どおりです。件数だけ減らします"), why: L("最近本来就在第一栏。", "Recent is already first.", "「最近」はすでに先頭です。"), ch: [["recent", L("最近只留 3 条", "Recent shows 3", "最近は3件")]], want: { list: was, hid: base.hid, form: base.form, n: { ...base.n, recent: 3 } } }
        : side ? { t: L("海报和报名并排放在最上面", "Posters and signups side by side at the top", "ポスターと申込を最上段に並べます"), why: L("海报用图片插件的图墙，报名从清单换成柱形。别的没动。", "Posters use the Images wall, signups change from a list to columns. Nothing else moves.", "ポスターは一覧、申込は棒グラフで表示。ほかは変わりません。"), ch: [["images", L("加上海报，放左半边", "Add posters, left half", "ポスターを左半分に追加")], ["data", L("报名换柱形，放右半边", "Signups as columns, right half", "申込を棒グラフで右半分に")]], form: { data: "bars" }, wide: { data: 3 }, want: { list: ["images", "data", "brief", "live", "since", "todo"], hid: [], form: { ...base.form, data: "bars" }, n: base.n, w: { ...base.w, images: 3, data: 3 }, add: ["images"] } }
        : only ? { t: L("只留进行中的对话，等你的两件在最前", "Only conversations under way, with the two that wait for you first", "進行中の会話だけを表示。あなた待ちの2件が先頭"), why: L("别的四栏里现在没有等你的。", "Nothing in the other four waits for you now.", "ほかの4つには、あなた待ちのものがありません。"), ch: [["brief", L("收起项目简报", "Put the brief away", "概要をしまう")], ["data", L("收起报名表", "Put signups away", "申込一覧をしまう")], ["since", L("收起自你上次来", "Put the news away", "近況をしまう")], ["todo", L("收起待办", "Put to-dos away", "ToDoをしまう")]], want: { list: ["live"], hid: ["brief", "data", "since", "todo"], form: base.form, n: base.n } }
        : { t: L("报名放最前，近况收起来", "Signups first, news put away", "申込を先頭に、近況はしまう"), why: L("只动了你说的这两处，另外三栏的先后没变。", "Only the two things you asked for. The other three keep their order.", "ご希望の2か所だけ変更。ほかの3つの順序はそのままです。"), ch: [["data", L("报名表提到最前", "Signups to the top", "申込一覧を先頭へ")], ["since", L("收起自你上次来", "Put the news away", "近況をしまう")]], want: { list: ["data", "brief", "live", "todo"], hid: ["since"], form: base.form, n: base.n } }) };
      s.ai.on = s.ai.ch.map(([k]) => k); mix(); paint("[data-v=yes]"); const b = $("#main .ct .sc"); if (b) b.scrollTo({ top: 0, behavior: still() ? "auto" : "smooth" });
    });
  }
  /* 每一处改动都能单独不要：去掉的那一处回到原来的样子 */
  function mix() {
    const s = h(), p = s.ai, w = p.want, yes = k => p.on.includes(k); let l = [...(w.add || []).filter(yes), ...p.was];
    l = l.filter(k => !(w.hid.includes(k) && yes(k))); const up = w.list.filter(k => yes(k) && l.includes(k) && ((w.add || []).includes(k) || w.list.indexOf(k) < p.was.indexOf(k))); l = [...up, ...l.filter(k => !up.includes(k))];
    Object.assign(s, { list: l, hid: [...new Set([...p.base.hid, ...w.hid.filter(yes)])], form: yes("data") ? w.form : p.base.form, w: w.w ? Object.fromEntries(Object.entries(w.w).filter(([k]) => k in p.base.w || yes(k))) : p.base.w, n: yes("recent") ? w.n : p.base.n });
  }
  const send0 = send; send = function (text) {
    const t = target(), v = (text ?? $("#say").value).trim(); if (!t || !v) { if (on() && S.conv && h().talk && v) { h().sky = h().sky || ""; } return send0(text); }
    $("#say").value = ""; if (t === "home") return suggest(v);
    const s = h(), first = s.webs === "new"; if (first) s.draw = /路线|the way|道順|地图|map/i.test(v) ? "map" : ""; s.webs = "make"; paint(); later(1500, () => { if (s.webs !== "make") return; s.webs = "ok"; s.web = first ? 1 : s.web + 1; s.ask = "web"; paint(); const b = $('[data-b="web"]'); b?.scrollIntoView({ block: "center" }); });
  };

  Object.assign(A, {
    h3ai: v => {
      const s = h();
      if (v === "edit") { s.edit = 1; s.err = ""; return paint(".h3grip"); }
      if (v === "done") { Object.assign(s, { edit: 0, ask: "", swap: 0, err: "", undo: null }); if (s.webs === "new") s.webs = ""; return paint("#h3e"); }
      if (v === "undo") { const u = s.undo; Object.assign(s, u); s.undo = null; s.err = ""; return paint("[data-v=done]"); }
      if (v === "reset") { put({ list: null, hid: [], form: {}, n: {}, w: {}, tall: {}, bg: {}, bare: {}, inst: {} }); return paint("[data-v=done]"); }
      if (v === "resave") { s.failsave = 0; s.err = ""; paint("[data-v=done]"); return toast(L("存好了", "Saved", "保存しました")); }
      if (v === "again") return suggest(s.last || HINT()[0]);
      if (v === "stop" || v === "no") { Object.assign(s, s.ai.base); s.ai = null; s.edit = 1; return paint(".h3grip"); }
      if (v === "yes") { const base = s.ai.base; s.ai = null; s.edit = 0; paint("#h3e"); toast(L("首页排好了", "Home arranged", "ホームを変更しました"), () => { Object.assign(s, base); paint("#h3e"); }); }
    },
    h3ch: k => { const p = h().ai; p.on = p.on.includes(k) ? p.on.filter(x => x !== k) : [...p.on, k]; mix(); paint(`[data-a=h3ch][data-v="${k}"]`); },
    h3see: k => { h().ask = h().ask === k ? "" : k; h().swap = 0; paint(`[data-b="${k}"] .h3h .nm`); },
    h3hide: k => { const l = order(), i = l.indexOf(k); put({ hid: [...h().hid, k], list: l.filter(x => x !== k) }); paint(l[i + 1] ? `[data-grip="${l[i + 1]}"]` : `[data-off="${k}"]`); },
    h3show: k => { put({ hid: h().hid.filter(x => x !== k), list: [...order(), k] }); paint(`[data-grip="${k}"]`); $(`[data-b="${k}"]`)?.scrollIntoView({ block: "center", behavior: still() ? "auto" : "smooth" }); },
    h3form: v => { const [k, f] = v.split(":"); put({ form: { ...h().form, [k]: f } }); paint(`[data-a=h3form][data-v="${v}"]`); },
    h3w: v => { const [k, n] = v.split(":"); put({ w: { ...h().w, [k]: +n } }); paint(`[data-a=h3w][data-v="${v}"]`); },
    h3tall: v => { const [k, n] = v.split(":"); put({ tall: { ...h().tall, [k]: n } }); paint(`[data-a=h3tall][data-v="${v}"]`); },
    h3fit: v => { const [k, n] = v.split(":"); put({ pics: { ...h().pics, [k]: { ...h().pics[k], fit: n } } }); paint(`[data-a=h3fit][data-v="${v}"]`); },
    h3tog: v => { const [f, k] = v.split(":"); put({ [f]: { ...h()[f], [k]: h()[f][k] ? 0 : 1 } }); paint(`[data-a=h3tog][data-v="${v}"]`); },
    h3put: v => { const s = h(), [k, f] = v.split(":"), id = k === "data" && order().includes("data") ? "d" + (Object.keys(s.inst).length + 1) + Math.random().toString(36).slice(2, 5) : k; put({ list: [...order(), id], hid: s.hid.filter(x => x !== id), form: { ...s.form, [id]: f }, w: { ...s.w, [id]: f === "num" ? 2 : k === "cal" ? 6 : 3 }, inst: id === k ? s.inst : { ...s.inst, [id]: 1 } }); s.ask = id; paint(`[data-grip="${id}"]`); $(`[data-b="${id}"]`)?.scrollIntoView({ block: "center", behavior: still() ? "auto" : "smooth" }); },
    h3pen: v => {
      const s = h(), [o, x] = v.split(":");
      if (v === "new") { s.undo = snap(); s.list = [...order(), "ink"]; s.ink = []; s.ask = "ink"; paint(`[data-grip="ink"]`); return $('[data-b="ink"]')?.scrollIntoView({ block: "center" }); }
      if (o === "c") Object.assign(s.pen, { c: x, er: 0 }); if (o === "w") Object.assign(s.pen, { w: +x, er: 0 }); if (o === "er") s.pen.er = !s.pen.er;
      if (o === "back") s.ink = s.ink.slice(0, -1); if (o === "clear") { const was = s.ink; s.ink = []; toast(L("清空了", "Cleared", "クリアしました"), () => { s.ink = was; paint(); }); }
      paint(`[data-a=h3pen][data-v="${v}"]`);
    },
    h3file: k => { const i = $("#h3pick"); i.dataset.k = k; i.multiple = !k; i.click(); },
    h3n: v => { const [k, n] = v.split(":"); put({ n: { ...h().n, [k]: +n } }); paint(`[data-a=h3n][data-v="${v}"]`); },
    h3all: k => { h().n = { ...h().n, [k]: 99 }; paint(`[data-b="${k}"] .h3r`); },
    "h3text+": () => { const k = "note" + Object.keys(h().notes).length + Date.now() % 1e4; const l = order(); put({ list: [...l, k] }); h().notes = { ...h().notes, [k]: { t: "", b: "" } }; h().ask = k; paint("#h3nt"); $("#h3nt")?.scrollIntoView({ block: "center" }); },
    h3del: k => { const s = h(), was = { ...snap(), webs: s.webs, web: s.web, card: s.card }; if (k === "web") s.webs = ""; else if (k === "ink") s.ink = null; else if (k === "card") s.card = 0; else if (s.pics[k]) { s.pics = { ...s.pics }; delete s.pics[k]; } else if (s.inst[k]) { s.inst = { ...s.inst }; delete s.inst[k]; } else { s.notes = { ...s.notes }; delete s.notes[k]; } s.ask = ""; s.list = order(); paint(".h3grip"); toast(L("拿掉了", "Removed", "外しました"), () => { Object.assign(s, was); paint(".h3grip"); }); },
    h3web: v => { const s = h(); if (v === "new") { s.list = [...order(), "web"]; s.webs = "new"; s.ask = "web"; paint(); $('[data-b="web"]')?.scrollIntoView({ block: "center" }); return $("#say").focus(); } if (v === "stop") { s.webs = s.web ? "ok" : "new"; paint(); return $("#say").focus(); } if (v === "undo") { s.webs = "ok"; s.web = Math.max(1, s.web - 1); paint(); return toast(L("回到上一步的样子", "Back to the version before", "1つ前の状態に戻しました")); } if (v === "fix") { s.webs = "make"; paint(); later(1300, () => { s.webs = "ok"; paint(); }); } },
    h3do: v => {
      const s = h();
      if (v === "vol") { s.see = s.see === "vol" ? "" : "vol"; return paint(s.see ? "[data-v=sent]" : "[data-v=vol]"); }
      if (v === "sent") { s.see = ""; s.sent = 1; paint(); return; }
      if (v === "sky") { s.sky = "run"; paint(); return later(900, () => { s.sky = s.skybad ? "bad" : "ok"; s.skybad = 0; paint(); }); }
      if (v === "skill") { const t = L("用「写到场提醒」给志愿者起草一条", "Use Write a reminder to draft one for the volunteers", "「リマインダーを作成」でスタッフ宛に下書き"); $("#say").value = t; foot(); $("#say").focus(); }
    },
    h3it: v => { const s = h(), [op, k] = v.split(":"), l = PICK().slice(), i = l.indexOf(k); if (op === "up") l.splice(i - 1, 2, k, l[i - 1]); if (op === "off") l.splice(i, 1); if (op === "on") l.push(k); s.pick = l; paint(op === "off" ? `[data-v="on:${k}"]` : `[data-v="up:${k}"], [data-v="off:${k}"]`); },
    h3swap: () => { h().swap = !h().swap; h().text = 0; h().see = ""; paint("[data-a=h3swap]"); }, h3text: () => { h().text = !h().text; paint("[data-a=h3text]"); },
    h3keep: () => { const s = h(), was = s.list, from = $(".h3card"); s.list = [...order(), "card"]; s.card = 1; transfer(from, "proj", { n: L("周六还差什么", "What's left", "残っていること"), i: "spark" }); paint("[data-a=h3goto]"); toast(L("放在首页最后一栏", "Added at the end of home", "ホームの最後に追加しました"), () => { s.card = 0; s.list = was; paint("[data-a=h3keep]"); }); },
    h3goto: () => { S.conv = false; open("home"); $('[data-b="card"]')?.scrollIntoView({ block: "center" }); }
  });

  /* 放图：选文件、拖进来都行，图只在这个浏览器里读 */
  const addPics = (files, at) => { const s = h(), l = [...files].filter(f => f.type.startsWith("image/")); if (!l.length) return; Promise.all(l.map(f => new Promise(ok => { const x = new FileReader(); x.onload = () => ok(x.result); x.readAsDataURL(f); }))).then(src => { if (F().h3 !== s) return; if (at) { put({ pics: { ...s.pics, [at]: { ...s.pics[at], src: src[0] } } }); return paint(`[data-grip="${at}"]`); } const ks = src.map((_, i) => "pic" + Date.now() + i); put({ pics: { ...s.pics, ...Object.fromEntries(ks.map((k, i) => [k, { src: src[i] }])) }, list: [...order(), ...ks], w: { ...s.w, ...Object.fromEntries(ks.map(k => [k, src.length > 1 ? 3 : 6])) } }); s.ask = ks[0]; paint(`[data-grip="${ks[0]}"]`); $(`[data-b="${ks[0]}"]`)?.scrollIntoView({ block: "center" }); }); };
  document.addEventListener("change", e => { if (e.target.id === "h3pick") { addPics(e.target.files, e.target.dataset.k); e.target.value = ""; } });
  document.addEventListener("dragover", e => { if (on() && h().edit && e.dataTransfer?.types.includes("Files")) { e.preventDefault(); $(".h3")?.classList.add("drop"); } });
  document.addEventListener("dragleave", e => { if (!e.relatedTarget) $(".h3")?.classList.remove("drop"); });
  document.addEventListener("drop", e => { if (!on() || !h().edit || !e.dataTransfer?.files.length) return; e.preventDefault(); $(".h3")?.classList.remove("drop"); addPics(e.dataTransfer.files); });

  /* 用鼠标、触控笔或手指直接画；一笔画完才存 */
  let ink3 = null;
  const at3 = e => { const v = $("#h3ink"), q = v.getBoundingClientRect(); return [(e.clientX - q.left) / q.width * 640, (e.clientY - q.top) / q.height * 250].map(n => +n.toFixed(1)); };
  document.addEventListener("pointerdown", e => { const v = on() && !e.button && e.target.closest?.("#h3ink"); if (!v) return; e.preventDefault(); const s = h(); if (s.pen.er) { const path = e.target.closest("path"); if (path) { s.ink = s.ink.filter((_, i) => i !== [...v.children].indexOf(path)); paint(); } return; } const p = at3(e), el = document.createElementNS("http://www.w3.org/2000/svg", "path"); el.setAttribute("stroke", INKC[s.pen.c]); el.setAttribute("stroke-width", s.pen.w); v.append(el); ink3 = { el, l: [p], d: `M${p}l.1 0` }; el.setAttribute("d", ink3.d); });
  document.addEventListener("pointermove", e => { if (!ink3) return; const p = at3(e), l = ink3.l, a = l.at(-1); if (Math.hypot(p[0] - a[0], p[1] - a[1]) < 2.5) return; l.push(p); ink3.d = `M${l[0]}` + l.slice(1).map((q, i) => `Q${l[i]} ${(l[i][0] + q[0]) / 2} ${(l[i][1] + q[1]) / 2}`).join("") + `L${p}`; ink3.el.setAttribute("d", ink3.d); });
  document.addEventListener("pointerup", () => { if (!ink3) return; const s = h(); s.ink = [...s.ink, { c: s.pen.c, w: s.pen.w, d: ink3.d }]; ink3 = null; paint(); });

  /* 拖动：拖到谁的左右边就和它并排，拖到上下就插进去；先给一条线，松手才动，页面不跳 */
  let drag3 = null, size3 = null;
  const place3 = (k, to, side) => { const s = h(), l = order().filter(x => x !== k), i = l.indexOf(to), w = { ...s.w }; l.splice(i + (side === "l" || side === "t" ? 0 : 1), 0, k); if (side === "l" || side === "r") { if (W3(to) === 6) w[to] = 3; const left = 6 - (w[to] || W3(to)); w[k] = left >= 2 ? left : 3; } return { list: l, w }; };
  document.addEventListener("pointerdown", e => {
    if (!on() || e.button) return; const g = e.target.closest?.("[data-grip]"), z = e.target.closest?.("[data-rs]");
    if (z) { e.preventDefault(); z.focus({ preventScroll: true }); size3 = { k: z.dataset.rs, was: snap() }; document.body.classList.add("h3dr"); return; }
    if (!g) return; e.preventDefault(); g.focus({ preventScroll: true }); drag3 = { k: g.dataset.grip, x: e.clientX, y: e.clientY }; document.body.classList.add("h3dr");
  });
  document.addEventListener("pointermove", e => {
    if (size3) { const x = $(`.h3 [data-b="${size3.k}"]`), grid = x.parentElement.getBoundingClientRect(), n = (e.clientX - x.getBoundingClientRect().left) / grid.width * 6, w = [2, 3, 4, 6].reduce((a, b) => (Math.abs(b - n) < Math.abs(a - n) ? b : a)); if (w !== W3(size3.k)) { h().w = { ...h().w, [size3.k]: w }; size3.moved = 1; paint(); } return; }
    if (!drag3) return; const me3 = $(`.h3 [data-b="${drag3.k}"]`); if (!me3) return; if (!drag3.up && Math.hypot(e.clientX - drag3.x, e.clientY - drag3.y) < 4) return; drag3.up = 1;
    me3.classList.add("up"); me3.style.transform = `translate(${e.clientX - drag3.x}px,${e.clientY - drag3.y}px)`; const sc = $("#main .ct .sc"), b = sc.getBoundingClientRect(); if (e.clientY > b.bottom - 130) sc.scrollTop += 9; if (e.clientY < b.top + 60) sc.scrollTop -= 9;
    const all = $$(".h3grid>.h3b").filter(x => x !== me3).map(x => [x, x.getBoundingClientRect()]), hit = all.find(([, q]) => e.clientX >= q.left - 16 && e.clientX <= q.right + 16 && e.clientY >= q.top - 17 && e.clientY <= q.bottom + 17), line = $(".h3ln") || $("#main").appendChild(Object.assign(document.createElement("i"), { className: "h3ln" })), M = $("#main").getBoundingClientRect(); if (!hit) { line.hidden = true; drag3.to = null; return; }
    const [x, q] = hit, fx = (e.clientX - q.left) / q.width, row = kind() !== "phone" && $(".h3grid").clientWidth > 560, side = row && fx < .24 ? "l" : row && fx > .76 ? "r" : e.clientY < q.top + q.height / 2 ? "t" : "b"; drag3.to = x.dataset.b; drag3.side = side; line.hidden = false;
    Object.assign(line.style, side === "l" || side === "r" ? { left: (side === "l" ? q.left - 17 : q.right + 14) - M.left + "px", top: q.top - M.top + "px", width: "3px", height: q.height + "px" } : { left: q.left - M.left + "px", top: (side === "t" ? q.top - 18 : q.bottom + 15) - M.top + "px", width: q.width + "px", height: "3px" });
  });
  document.addEventListener("pointerup", () => {
    document.body.classList.remove("h3dr"); $(".h3ln")?.remove(); if (size3) { const z = size3; size3 = null; if (z.moved) h().undo = z.was; return paint(`[data-rs="${z.k}"]`); }
    if (!drag3) return; const d = drag3, x = $(`.h3 [data-b="${d.k}"]`); if (d.to) put(place3(d.k, d.to, d.side)); drag3 = null; if (x && !d.to) { x.style.transform = ""; x.classList.remove("up"); return; } paint(`[data-grip="${d.k}"]`);
  });
  document.addEventListener("keydown", e => {
    if (!on() || e.isComposing) return; const g = e.target.closest?.("[data-grip]");
    if (g && (e.key === "ArrowUp" || e.key === "ArrowDown")) { e.preventDefault(); e.stopImmediatePropagation(); const k = g.dataset.grip; if (move(k, order().indexOf(k) + (e.key === "ArrowUp" ? -1 : 1))) { paint(`[data-grip="${k}"]`); $(`[data-grip="${k}"]`)?.scrollIntoView({ block: "nearest" }); } return; }
    const z = e.target.closest?.("[data-rs]"); if (z && (e.key === "ArrowLeft" || e.key === "ArrowRight")) { e.preventDefault(); e.stopImmediatePropagation(); const k = z.dataset.rs, l = [2, 3, 4, 6], n = l[l.indexOf(W3(k)) + (e.key === "ArrowLeft" ? -1 : 1)]; if (n) { put({ w: { ...h().w, [k]: n } }); paint(`[data-rs="${k}"]`); } return; }
    if (e.key === "Escape" && cur() === "home" && !S.pop && !S.conv) { const s = h(); if (s.ai) { e.stopImmediatePropagation(); return A.h3ai("no"); } if (s.edit) { e.stopImmediatePropagation(); if (s.ask) { const k = s.ask; s.ask = ""; return paint(`[data-b="${k}"] .h3h .nm`); } return A.h3ai("done"); } }
  }, true);
  document.addEventListener("input", e => { if (e.target.id === "h3cap") { h().pics[e.target.dataset.k].cap = e.target.value; const f = $(`[data-b="${e.target.dataset.k}"] figcaption`); if (f) f.textContent = e.target.value; return; } const f = { h3nt: "t", h3nb: "b" }[e.target.id]; if (!f) return; const k = e.target.dataset.k; h().notes[k][f] = e.target.value; const s = $(`[data-b="${k}"]`); if (f === "b") $(".h3n", s).textContent = e.target.value; else $(".h3h .nm", s).firstChild.textContent = e.target.value || L("文字", "Text", "テキスト"); });

  const FREE = () => ({ webs: "ok", web: 2, draw: "map", ink: SKETCH(), list: ["pic0", "n1", "sky", "brief", "live", "images", "data", "web", "ink", "cal"], hid: ["since", "todo"], pics: { pic0: { cap: "" } }, inst: { n1: 1 }, form: { n1: "num", data: "bars" }, w: { n1: 2, sky: 4, images: 3, data: 3, web: 3, ink: 3 }, tall: { pic0: "m", images: "s" }, bg: { n1: 1 }, bare: { pic0: 1 } });
  const home = (o = {}, p = {}) => () => { F().h3 = fresh(o); S.msgs = {}; PB.noted = []; const m = p.me ? "p:me" : "p:river"; if (p.split) at([[["home"], "home"], [["doc:guide"], "doc:guide"]], { m, ratio: Math.min(.58, 600 / Math.max(1, W() - 10)) }); else one("home", { m }); p.then?.(); };
  const talk3 = (o = {}) => () => { F().h3 = fresh({ talk: "ok", ...o }); Object.assign(F(), { cv: "", ask: false, ag: false }); S.msgs = {}; one("data:signup", { conv: 1 }); };
  const end = q => () => $(q)?.scrollIntoView({ block: "center" });
  batch("121-3", () => ({ n: L("自定义首页与工作卡", "Your home and work cards", "ホームの編集と作業カード"), s: [
    ["hm", L("项目首页", "Project home", "プロジェクトホーム"), L("一个入口「自定义首页」；进行中的对话写明卡在哪；页尾一行依据，点开能重读、能启用", "One way in. Conversations say what they wait on, and sources sit at the foot", "入口は1つ。同じ用件は1回だけ表示"), home()],
    ["hm-free", L("排好的样子", "A free layout", "自由な配置"), L("图片、数字、清单、插件自己画的、助理画的、自己手绘的，大小随意，能并排", "Pictures, numbers, lists, plugin-drawn and freely drawn blocks, any size, side by side", "画像・数値・リスト・独自描画・自由描画を自由な幅で配置"), home(FREE())],
    ["hm-free-ed", L("接着改", "Editing it", "続けて編集"), L("拖到旁边就并排，拖右下角改宽度，点名字换样子", "Drag beside to share a row, drag the corner to resize", "横にドラッグで並列、右下で幅を変更"), home({ ...FREE(), edit: 1, ask: "data" }, { then: end('[data-b="data"]') })],
    ["hm-pic", L("放图片", "Pictures", "画像"), L("从电脑选、直接拖进来，或用图片插件里的；高度、填满还是完整自己定", "From your computer, dropped in, or from the Images plugin", "ファイル選択・ドロップ・画像プラグインから"), home({ ...FREE(), edit: 1, ask: "pic0" })],
    ["hm-add", L("能放什么", "What fits", "追加できるもの"), L("小样就是放上去的样子；每个插件列出它声明过的几种", "Previews look like the real thing, listed by plugin", "見本どおりに表示。プラグインごとに一覧"), home({ edit: 1 }, { then: end(".h3add") })],
    ["hm-edit", L("自己排", "By hand", "手動で並べる"), L("就在原处拖，点名字改样子和条数；上下键也能移。改了就存", "Drag in place, press a name for its look. Arrow keys work too", "その場でドラッグ。名前を押すと表示を変更"), home({ edit: 1, ask: "data" })],
    ["hm-ask", L("说一句", "Say it", "ひとこと"), L("还是底下那个输入框。点一条建议试试，页面先不动", "The same input below. Try a suggestion. The page waits", "下の入力欄をそのまま使用"), home({ edit: 1 })],
    ["hm-pre", L("先看样子", "See it first", "先に確認"), L("在原处看新排法，每一处都能单独不要；还能接着说", "The new layout in place. Turn off any change, or say more", "その場で確認。変更は個別に外せます"), home({ edit: 1 }, { then: () => suggest(L("报名放前面，近况收起来", "Signups first, put the news away", "申込を先頭に、近況はしまう")) })],
    ["hm-back", L("找回来", "Put back", "元に戻す"), L("全收起来也能找回；没内容的说清什么时候能放", "Everything put away can come back", "すべてしまっても戻せます"), home({ edit: 1, list: [], hid: ["brief", "live", "data", "since", "todo"] })],
    ["hm-make", L("让助理画", "Assistant draws", "アシスタントが描く"), L("说一句，原地长出来；每次改动能撤一步", "Say it and it grows in place. Each change can be undone", "ひとことで作成。変更は1つ戻せます"), home({ edit: 1 }, { then: () => A.h3web("new") })],
    ["hm-ink", L("自己手绘", "Draw by hand", "手描き"), L("鼠标、触控笔、手指都行；换颜色粗细，擦一笔、撤一笔", "Mouse, pen or finger. Change colour and width, erase or undo a stroke", "マウス・ペン・指で描画。色や太さの変更、1本ずつ取り消し"), home({ edit: 1, ink: SKETCH(), ask: "ink", list: ["ink", "brief", "live", "data", "since", "todo"] })],
    ["hm-draw", L("画好的路线图", "A drawn map", "描いた地図"), L("不受插件样式限制；要改就在下面说", "Not bound to any plugin's look. Say below what to change", "プラグインの様式に縛られません。変更は下に入力"), home({ edit: 1, webs: "ok", web: 1, draw: "map", ask: "web", list: ["web", "brief", "live", "data", "since", "todo"] })],
    ["hm-made", L("带数据的一块", "With live data", "データ付き"), L("数是活的；要改就在下面说", "Live numbers. Say below what to change", "数値は常に最新。変更は下に入力"), home({ edit: 1, webs: "ok", web: 1, ask: "web", list: ["brief", "web", "live", "data", "since", "todo"] })],
    ["hm-bad", L("那一块坏了", "A block fails", "ブロックの不具合"), L("只坏它自己，能撤回也能让助理修", "Only that block is affected. Undo it or have it fixed", "影響はそのブロックだけ"), home({ webs: "bad", web: 2, list: ["brief", "web", "live", "data", "since", "todo"] })],
    ["hm-kept", L("卡留在首页", "A card on home", "カードをホームに"), L("和对话里是同一张，值现读", "The same card as in the conversation, read afresh", "会話と同じカード。値は最新"), home({ card: 1, list: ["brief", "card", "live", "data", "since", "todo"] })],
    ["wc", L("工作卡", "Work card", "作業カード"), L("跨插件、外部工具和技能放一起，点了就办；会发到外面的先写明", "Plugins, outside tools and skills together. What leaves is said first", "複数の機能を1枚に。外部送信は先に明記"), talk3()],
    ["wc-swap", L("换一换", "Change it", "入れ替え"), L("拿掉、上移、再加回来", "Take off, move up, add back", "外す・上へ・追加"), talk3({ swap: 1, pick: ["vol", "guide", "skill"] })],
    ["wc-send", L("要外发的", "Something to send", "送信の確認"), L("在卡里看清发给谁、说什么，再发", "See who gets it and what it says, then send", "宛先と本文を確認してから送信"), talk3({ see: "vol" })],
    ["wc-text", L("看文字", "In words", "テキスト"), L("同样的内容，读屏和终端也能用", "The same facts for screen readers and terminals", "同じ内容を文章で"), talk3({ text: 1 })],
    ["wc-plain", L("没拼成", "No card", "カードなし"), L("拼不成就直接写给你", "If a card can't be built, you get it in words", "作成できない場合は文章で"), talk3({ talk: "plain" })],
    ["wc-gone", L("有一样看不到了", "One item gone", "閲覧不可の項目"), L("撤下来，不透露是什么；外部工具没回应只影响那一行", "Removed without saying what. A failed tool affects one row", "内容を示さずに外す"), talk3({ gone: 1, sky: "bad", pick: ["vol", "sky", "skill"] })],
    ["hm-fail", L("没排成", "Didn't work", "整理失敗"), L("原来的没动，直接拖也行", "Nothing changed. Drag instead", "元のまま。ドラッグも可能"), home({ edit: 1, err: "ai" })],
    ["hm-nomodel", L("没有模型", "No model", "モデルなし"), L("手动照常，输入框不换", "By hand still works", "手動は通常どおり"), home({ edit: 1, nomodel: 1 })],
    ["hm-save", L("没存上", "Not saved", "保存失敗"), L("排好的还在，再存一次", "Your layout stays. Save again", "配置は残り、再保存できます"), home({ edit: 1, err: "save", failsave: 1, list: ["live", "brief", "data", "since", "todo"] })],
    ["hm-split", L("分屏", "Split", "分割"), L("约 600 像素，一样能排", "About 600px, the same way", "約600pxでも同じ"), home({ edit: 1, ask: "data" }, { split: 1 })],
    ["hm-me", L("个人空间", "Personal", "個人スペース"), L("记一句和跨项目待办不动，只排下面的", "The note line and to-dos stay put", "メモとToDoは固定"), home({ edit: 1 }, { me: 1 })]
  ] }));
}
