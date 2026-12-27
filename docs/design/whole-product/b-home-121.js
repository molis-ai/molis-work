/* 121-3 首页自己排、说一句让助理排、自己做一块，和对话里的工作卡。
   接着 121-1 已确认的那一组细化：编辑仍在原位，建议仍在输入框里。改了什么、为什么写在 README「121-3 首页怎么做」。全部是模拟数据。 */
{
  const on = () => S.bat !== null && TOPICS()[S.bat]?.n === "121-3", h = () => (F().h3 ||= fresh()), me = () => S.m === "p:me";
  const fresh = (o = {}) => ({ list: null, hid: [], form: {}, n: {}, edit: 0, see: "", ask: "", ai: null, undo: null, notes: {}, web: 0, webs: "", card: 0, err: "", nomodel: 0, ...o });
  const NOW = "14:20"; P.grip = "M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01";

  /* ---- 每一栏的内容都来自它的主人；同一件事在首页只出现一次，下面的栏只说「在上面」 ---- */
  const row = (mk, t, d, r, v, w) => `<button class="h3r" data-a="${v ? "open" : "toast"}" data-v="${v || none()}">${mk}<span class="nm">${t}</span><span class="d">${d}</span><span class="r">${w != null ? who(w) : ""}<span>${r || ""}</span></span></button>`;
  const SHOWS = () => [[L("日场", "Afternoon", "昼の回"), 62, 80], [L("傍晚", "Early evening", "夕方の回"), 48, 80], [L("夜场", "Night", "夜の回"), 96, 100]];
  const meter = (n, max) => `<span class="h3m" role="img" aria-label="${n} / ${max}"><i style="width:${n / max * 100}%"></i></span>`;
  const quiet = (t, a, v) => `<p class="h3q">${a ? `<button class="lk" data-a="${a}" data-v="${v}">${t}</button>` : t}</p>`;
  const fold = (k, rows, dft) => { const n = h().n[k] || dft, more = rows.length - n; return rows.slice(0, n).join("") + (more > 0 ? quiet(L(`还有 ${more} 条`, `${more} more`, `ほか ${more} 件`), "h3all", k) : ""); };
  const NEWSIGN = () => [[L("夜场多了 7 人报名", "7 more signed up for the night show", "夜の回に7人追加"), "13:52", "data:signup"], [L("场地来信，入口改到东门", "The venue moved the entrance to the east gate", "会場から連絡、入口が東門に変更"), "11:06", "src:venue"], [L("开发者交回报名页改动", "The developer handed back the signup page", "開発者が申込ページの変更を提出"), "10:31", "diff:signup"], [L("海报第二版画好了", "Poster, second version, is ready", "ポスター第2版が完成"), "09:48", "art:1"], [L("志愿者名单补了 3 位", "3 added to the volunteer list", "スタッフ名簿に3人追加"), L("昨天", "Yesterday", "昨日"), "doc:vol"]];
  const BLK = () => me() ? {
    recent: { t: L("最近", "Recent", "最近"), i: "clock", n: 5, body: () => fold("recent", [row(I("doc"), L("选片笔记", "Film notes", "作品選びのメモ"), "", L("昨天", "Yesterday", "昨日"), "doc:notes"), row(I("doc"), L("看过的片子", "Films seen", "観た映画"), "", L("周二", "Tue", "火曜"), "doc:films"), row(I("bulb"), L("雨天放映，屏幕要不要加顶", "Rain: does the screen need a cover?", "雨の日、スクリーンに屋根は必要？"), "", L("周一", "Mon", "月曜"))], 5) },
    published: { t: L("发布出去的", "Published", "公開中"), i: "send", n: 5, body: () => row(I("doc"), L("选片笔记", "Film notes", "作品選びのメモ"), L("河岸放映会在用第 2 版", "Riverside screening uses version 2", "川辺の上映会で第2版を使用"), "") }
  } : {
    brief: { t: L("项目简报", "Project brief", "プロジェクト概要"), i: "doc", body: () => `<p class="h3l">${L("周六三场，已报 206 人，夜场只剩 4 个位子。入口改到东门、18:30 开门，指引等你确认。志愿者还有 2 位没回。", "Three shows on Saturday, 206 signed up, 4 seats left at night. Entry moves to the east gate at 18:30 and the guide waits for you. Two volunteers haven't replied.", "土曜は3回上映、申込206人、夜の回は残り4席。入口は東門、18:30開場に変更し、案内は確認待ち。スタッフ2人が未返信です。")}</p>`, tail: () => L("今早写的", "Written this morning", "今朝作成") },
    live: { t: L("进行中的对话", "Conversations under way", "進行中の会話"), i: "chat", n: 5, body: () => fold("live", [
      row(st("you"), L("更新入场指引", "Update the entry guide", "入場案内の更新"), L("等你确认改动", "Waiting for your answer", "変更の確認待ち"), L("5 / 6", "5 / 6"), "doc:guide", 1),
      row(st("you"), L("报名页加场次选择", "Session picker on the signup page", "申込ページに回の選択を追加"), L("等你放行 2 个依赖", "Needs 2 packages approved", "依存2件の許可待ち"), L("3 / 5", "3 / 5"), "code:signup", 3),
      row(st("run"), L("夜场座位调整", "Night show seating", "夜の回の座席調整"), L("在等场地方回信", "Waiting on the venue", "会場の返信待ち"), L("1 / 3", "1 / 3"), "data:signup", 2)], 5) },
    data: { t: L("报名表", "Signups", "申込一覧"), i: "table", n: 3, forms: 1, body: () => h().form.data === "card" ? `<div class="h3g">${SHOWS().map(([t, n, m]) => `<button class="h3c" data-a="open" data-v="data:signup"><span class="low sm">${t}</span><span class="num">${n}<small> / ${m}</small></span>${meter(n, m)}</button>`).join("")}</div>` : fold("data", SHOWS().map(([t, n, m]) => row(I("table"), t, meter(n, m), `<span class="num">${n} / ${m}</span>`, "data:signup")), 3) },
    since: { t: L("自你上次来", "Since you were last here", "前回以降"), i: "clock", n: 4, body: () => fold("since", NEWSIGN().map(([t, at, v]) => row(`<span class="tm num">${at}</span>`, t, "", "", v)), 4) },
    todo: { t: L("待办", "To-dos", "ToDo"), i: "todo", n: 4, forms: 1, body: () => row(I("todo"), L("问露台能借到几点", "Ask how late we have the terrace", "テラスの利用終了時刻を確認"), "", L("周四", "Thu", "木曜"), "todos") + row(I("todo"), L("给投影仪买备用灯泡", "Buy a spare projector bulb", "予備のランプを購入"), "", L("周五", "Fri", "金曜"), "todos") + quiet(L("另外 1 件在「进行中的对话」里", "1 more is in Conversations under way", "ほか1件は「進行中の会話」にあります")) },
    images: { t: L("图片", "Images", "画像"), i: "img", n: 4, body: () => `<div class="h3p">${[0, 1, 2, 3].map(i => `<button data-a="open" data-v="art:1" aria-label="${L("海报", "Poster", "ポスター")} ${i + 1}"><svg viewBox="0 0 80 60" aria-hidden="true"><rect width="80" height="60" fill="${["#22304a", "#2d2a44", "#1f3a3d", "#3a2c35"][i]}"/><circle cx="${[58, 24, 52, 30][i]}" cy="${[17, 15, 22, 19][i]}" r="7" fill="#fbeac2"/><path d="M0 ${[44, 41, 46, 42][i]}q20-6 40 0t40 0V60H0z" fill="#fffcdb" opacity=".22"/></svg></button>`).join("")}</div>` },
    ...(h().card ? { card: { t: L("周六还差什么", "What's left for Saturday", "土曜までに残っていること"), i: "spark", own: 1, tail: () => L(`读于 ${NOW}`, `Read at ${NOW}`, `${NOW} 時点`), body: () => ITEMS() } } : {}),
    ...(h().webs ? { web: { t: h().webs === "new" ? L("新的一块", "New block", "新しいブロック") : L("离放映", "Until the show", "上映まで"), i: "code", own: 1, body: WEB } } : {})
  };
  const note = k => ({ t: h().notes[k].t || L("文字", "Text", "テキスト"), i: "note", own: 1, note: 1, body: () => `<p class="h3n">${esc(h().notes[k].b)}</p>` });
  const all3 = () => ({ ...BLK(), ...Object.fromEntries(Object.keys(h().notes).map(k => [k, note(k)])) });
  const order = () => { const a = all3(), base = h().list || Object.keys(a).filter(k => k !== "images"); return [...base.filter(k => a[k]), ...Object.keys(a).filter(k => !base.includes(k) && k !== "images" && !h().hid.includes(k))].filter(k => !h().hid.includes(k)); };

  /* ---- 自己做的一块：说一句，原地长出来；每次改动直接生效，能撤一步 ---- */
  function WEB() {
    const s = h().webs, v = h().web;
    if (s === "new") return `<div class="h3w0">${L("在下面说一句想看什么，助理就在这里做出来。", "Say what you want to see below, and the assistant builds it here.", "見たい内容を下に入力すると、ここに作成します。")}</div>`;
    if (s === "make") return `<div class="h3w0" role="status">${st("run")}<span>${L("在读三场的报名数，先把样子搭出来", "Reading the three shows, sketching the block first", "3回分の申込数を読み取り、形を作成中")}</span><span class="sp"></span>${bt(L("停下", "Stop", "停止"), "h3web", "stop", "s q")}</div>`;
    if (s === "bad") return `<div class="h3w0"><span>${L("这一块没跑起来，别的栏照常。", "This block didn't run. Everything else is fine.", "このブロックは動作しませんでした。ほかは正常です。")}</span><span class="sp"></span>${bt(L("撤回上一步", "Undo last change", "1つ前に戻す"), "h3web", "undo", "s q")}${bt(L("让助理修", "Have it fixed", "修正を依頼"), "h3web", "fix", "s")}</div>`;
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
    const s = h(), n = s.n[k] || b.n, form = s.form[k] || "row";
    if (b.note) return `<div class="h3o"><input class="tx" id="h3nt" data-k="${k}" value="${esc(s.notes[k].t)}" placeholder="${L("标题，可以不写", "Title, optional", "タイトル（任意）")}" aria-label="${L("标题", "Title", "タイトル")}"><textarea class="tx" id="h3nb" data-k="${k}" rows="3" placeholder="${L("写点什么", "Write something", "内容を入力")}" aria-label="${L("内容", "Text", "本文")}">${esc(s.notes[k].b)}</textarea><div class="fx"><span class="sp"></span>${bt(L("删掉这段", "Delete", "削除"), "h3del", k, "s q")}</div></div>`;
    if (k === "web") return s.webs === "ok" ? `<div class="h3o fx wrap"><span class="low sm">${L("要改就在下面说", "Say below what to change", "変更は下に入力")}</span><span class="sp"></span>${s.web > 1 ? bt(L("撤回上一步", "Undo last change", "1つ前に戻す"), "h3web", "undo", "s q") : ""}${bt(L("删掉这块", "Delete", "削除"), "h3del", k, "s q")}</div>` : "";
    if (b.own) return `<div class="h3o fx wrap"><span class="low sm">${L("卡里的东西在这里直接换", "Change what is on the card right here", "カードの内容はここで変更")}</span><span class="sp"></span>${bt(s.swap ? L("好了", "Done", "完了") : L("换一换", "Change", "入れ替え"), "h3swap", "", "s q")}${bt(L("从首页拿掉", "Take off home", "ホームから外す"), "h3del", k, "s q")}</div>`;
    if (!b.n) return `<div class="h3o low sm">${L("只有顺序和收起可以改", "You can move it or put it away", "変更できるのは順序と表示だけです")}</div>`;
    const pick = (a, c, l, t) => `<span class="fx"><span class="low sm">${t}</span><span class="seg">${l.map(([v, x]) => `<button data-a="${a}" data-v="${k}:${v}" aria-pressed="${String(v) === String(c)}">${x}</button>`).join("")}</span></span>`;
    return `<div class="h3o fx wrap">${b.forms ? pick("h3form", form, [["row", L("一行一条", "Rows", "行")], ["card", L("卡片", "Cards", "カード")]], L("样子", "Look", "表示")) : ""}${pick("h3n", n, [...new Set([3, b.n, 5, 8])].sort((x, y) => x - y).map(x => [x, x]), L("先显示", "Show first", "最初の件数"))}</div>`;
  };
  function sections(list, a) {
    const s = h(), p = s.ai?.now ? s.ai : null, was = p?.was || [];
    return list.map((k, i) => {
      const b = a[k], from = p ? was.indexOf(k) : -1, moved = p && p.on.includes(k) && (from !== i || p.form?.[k] || from < 0), tag = !moved ? "" : from < 0 ? L("新加的", "Added", "追加") : p.form?.[k] ? L("换成卡片", "Now cards", "カード表示に変更") : L(`原来第 ${from + 1}`, `Was no. ${from + 1}`, `以前は${from + 1}番目`);
      const open = s.edit && s.ask === k;
      return `<section class="h3b ${s.edit ? "ed" : ""} ${open ? "open" : ""} ${moved ? "mv" : ""}" data-b="${k}"><div class="h3h">${s.edit ? `<button class="h3grip" data-grip="${k}" aria-label="${L("拖动，或按上下键移动", "Drag, or move with the arrow keys", "ドラッグ、または上下キーで移動")} ${esc(b.t)}">${I("grip")}</button><button class="nm" data-a="h3see" data-v="${k}" aria-expanded="${open}">${b.t}${I("down")}</button>` : `<h2>${b.t}</h2>`}${tag ? `<span class="h3tag">${tag}</span>` : ""}<span class="sp"></span>${s.edit ? bt(L("收起", "Put away", "しまう"), "h3hide", k, "s q") : `<span class="low sm">${b.tail?.() || ""}</span>`}</div>${open ? EDITROW(k, b) : ""}<div class="h3v" ${s.edit && !(k === "web" && s.webs !== "ok") && !(b.own && s.swap) ? "inert" : ""}>${b.body()}</div></section>`;
    }).join("");
  }
  const ADD = a => { const s = h(), off = [...new Set([...s.hid, ...(!me() && !order().includes("images") ? ["images"] : [])])].filter(k => a[k]); return `<section class="h3add" data-b="add"><div class="h3h"><h2>${L("放回或加一栏", "Put back or add", "戻す・追加する")}</h2></div><div class="fx wrap">${off.map(k => bt(I(a[k].i) + a[k].t, "h3show", k, "s", `data-off="${k}"`)).join("")}${bt(I("note") + L("一段文字", "Some text", "テキスト"), "h3text+", "", "s")}${s.webs || me() ? "" : bt(I("spark") + L("自己做一块", "Make your own", "自分で作る"), "h3web", "new", "s")}</div>${me() ? "" : `<p class="low sm">${L("幻灯片还没有内容，做了第一份就能放上来。", "Slides has nothing yet. It can go here once there is a first deck.", "スライドはまだ空です。最初の1つを作ると追加できます。")}</p>`}</section>`; };
  function BAR() {
    const s = h();
    if (s.ai?.wait) return `<div class="h3bar" data-b="bar"><span class="fx" role="status">${st("run")}${L("在看这几栏里有什么，页面先不动", "Looking at what is in each section. The page stays as it is", "各セクションの内容を確認中。ページはまだ変わりません")}</span><span class="sp"></span>${bt(L("停下", "Stop", "停止"), "h3ai", "stop", "s q")}</div>`;
    if (s.ai?.now) return `<div class="h3bar pv" data-b="bar"><div class="h3why"><p class="b">${s.ai.t}</p><p class="low sm">${s.ai.why}</p><div class="fx wrap" role="group" aria-label="${L("改了哪几处", "What changes", "変更箇所")}">${s.ai.ch.map(([k, t]) => `<button class="h3ch" role="checkbox" aria-checked="${s.ai.on.includes(k)}" data-a="h3ch" data-v="${k}"><span class="ck">${I("check")}</span>${t}</button>`).join("")}</div></div><div class="fx">${bt(L("不要", "Discard", "やめる"), "h3ai", "no", "s q")}${bt(L("就这样排", "Use this", "この配置にする"), "h3ai", "yes", "s p")}</div></div>`;
    if (!s.edit) return "";
    const say = s.err === "save" ? `<span role="alert">${L("没存上，你排的还在这里。", "Not saved yet. Your layout is still here.", "まだ保存されていません。配置はこのまま残っています。")}</span>${bt(L("再存一次", "Save again", "もう一度保存"), "h3ai", "resave", "s")}` : s.err === "ai" ? `<span role="status">${L("没排成，原来的顺序没动。直接拖也行。", "That didn't work out. Your order is unchanged, and you can still drag.", "整理できませんでした。元の順序のままです。ドラッグでも変更できます。")}</span>${bt(L("再试一次", "Try again", "再試行"), "h3ai", "again", "s q")}` : s.nomodel ? `<span>${L("没有能用的模型，手动排照常。", "No model is available. Arranging by hand still works.", "使えるモデルがありません。手動での変更は可能です。")}</span>${bt(L("去设置模型", "Set up a model", "モデルを設定"), "toast", L("打开设置 › 模型", "Opens Settings › Models", "設定 › モデルを開きます"), "s q")}` : `<span class="low sm">${L("拖动换位置，点名字改样子。改了就存，只影响你自己。", "Drag to move, press a name to change its look. Saved as you go, only for you.", "ドラッグで移動、名前を押すと表示を変更。自動保存され、変わるのは自分の画面だけです。")}</span>`;
    return `<div class="h3bar" data-b="bar"><div class="fx wrap">${say}</div><span class="sp"></span><div class="fx">${s.undo ? bt(L("撤销", "Undo", "元に戻す"), "h3ai", "undo", "s q") : ""}${s.list || s.hid.length ? bt(L("恢复默认", "Reset", "標準に戻す"), "h3ai", "reset", "s q") : ""}${bt(L("完成", "Done", "完了"), "h3ai", "done", "s p")}</div></div>`;
  }
  const home0 = REG.home.render;
  REG.home.render = id => {
    if (!on() || (S.m !== "p:river" && !me())) return home0(id);
    const s = h(), a = all3(), p = s.ai?.now, list = order(), gone = p ? s.ai.was.filter(k => !list.includes(k)) : [];
    const head = `<div class="h3top"><div><p class="low sm">${me() ? L("只有你能看到", "Only you can see this", "自分だけに表示") : L("项目首页", "Project home", "プロジェクトホーム")}</p><h1 class="pg">${WS()[S.m].t}</h1></div><span class="sp"></span>${s.edit || s.ai || s.empty ? "" : bt(I("edit") + L("自定义首页", "Customize home", "ホームを編集"), "h3ai", "edit", "s q", 'id="h3e"')}</div>`;
    const fixed = me() ? `${home0(id).match(/<div class="jl">[\s\S]*?<\/div>/)[0]}<div class="h3b" data-b="fix"><div class="h3h"><h2>${L("所有项目的待办", "To-dos across projects", "全プロジェクトのToDo")}</h2></div><div class="h3v">${row(I("todo"), L("问露台能借到几点", "Ask how late we have the terrace", "テラスの利用終了時刻を確認"), L("河岸放映会", "Riverside screening", "川辺の上映会"), L("周四", "Thu", "木曜"), "todos")}</div></div>` : "";
    return `<div class="sc h3">${head}${BAR()}${fixed}${sections(list, a)}${gone.length ? `<p class="h3q" data-b="gone">${L("收起来的：", "Put away: ", "しまうもの：")}${gone.map(k => a[k].t).join(L("、", ", ", "、"))}${L("。随时能放回来。", ". You can put them back any time.", "。いつでも戻せます。")}</p>` : ""}${s.edit && !s.ai ? ADD(a) : ""}</div>`;
  };
  const chat0 = REG.chat.render;
  REG.chat.render = id => { const x = chat0(id); if (!on() || !h().talk) return x; const at = x.indexOf('<div class="th">'); return at < 0 ? x : `${x.slice(0, at)}<div class="th">${TALK()}${msgs(S.last)}</div></div>`; };

  /* ---- 只移动真的换了位置的，别的不动 ---- */
  const boxes = () => Object.fromEntries($$(".h3 [data-b], .h3card [data-b]").map(x => [x.dataset.b, x.getBoundingClientRect()]));
  function paint(focus) {
    const was = boxes(), say = $("#say").value; draw(); $("#say").value = say; foot();
    if (!still()) $$(".h3 [data-b], .h3card [data-b]").forEach(x => { const o = was[x.dataset.b], n = x.getBoundingClientRect(); if (!o) return x.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 260, easing: "cubic-bezier(.2,.8,.2,1)" }); const dy = o.top - n.top; if (Math.abs(dy) > 1 && x.dataset.b !== drag3?.k) x.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 280, easing: "cubic-bezier(.2,.8,.2,1)" }); });
    if (focus) $(focus)?.focus({ preventScroll: true });
  }
  const snap = () => { const s = h(); return { list: s.list, hid: s.hid, form: s.form, n: s.n, notes: structuredClone(s.notes) }; };
  const put = o => { const s = h(), was = snap(); Object.assign(s, o); s.undo = was; s.err = s.failsave ? "save" : ""; };
  const move = (k, to) => { const l = order(), i = l.indexOf(k); if (to < 0 || to >= l.length || i === to) return false; l.splice(i, 1); l.splice(to, 0, k); put({ list: l }); return true; };

  /* ---- 说一句：输入框换成跟这一页说话，建议仍在框里第一行 ---- */
  const target = () => !on() || S.conv ? "" : cur() !== "home" ? "" : h().webs === "new" || (h().webs === "ok" && h().edit && h().ask === "web") ? "web" : (h().edit || h().ai?.now) && !h().nomodel ? "home" : "";
  const HINT = () => target() === "web" ? (h().webs === "new" ? [L("离放映还有几天，三场各报了多少", "Days until the show, and signups for each", "上映までの日数と各回の申込数"), L("每天的报名变化", "Signups day by day", "日ごとの申込数")] : [L("标出今天多了几个", "Show how many joined today", "今日の増加数も表示")]) : h().ai?.now ? [L("报名用卡片", "Signups as cards", "申込はカードで")] : !order().length ? [] : me() ? [L("最近的放前面，少放几条", "Recent first, fewer rows", "最近を先頭に、件数は少なめ")] : [L("报名放前面，近况收起来", "Signups first, put the news away", "申込を先頭に、近況はしまう"), L("只留等我的", "Only what waits for me", "自分待ちのものだけ")];
  const foot0 = foot; foot = () => {
    foot0(); const t = target(); $("#cap").classList.toggle("h3to", !!t); if (!t || S.rec) return;
    const ta = $("#say"), ch = $("#ch"), w = t === "web" ? L("这一块", "This block", "このブロック") : L("这一页怎么排", "How to arrange this page", "このページの配置");
    ta.placeholder = t === "web" ? (h().webs === "new" ? L("想在这一块看什么？", "What should this block show?", "何を表示しますか？") : L("这一块要改什么？", "What should change here?", "何を変更しますか？")) : h().ai?.now ? L("还要怎么改？", "What else should change?", "ほかに変更しますか？") : kind() === "phone" ? L("说一句想怎么排", "Say how to arrange it", "配置の希望を入力") : L("说一句想怎么排，或者直接拖", "Say how to arrange it, or just drag", "配置の希望を入力、またはドラッグ"); ta.setAttribute("aria-label", w);
    if (!ta.value && !h().ai?.wait && HINT().length) { ch.hidden = false; ch.style.flexWrap = "wrap"; ch.innerHTML = HINT().map(x => `<button class="pl" data-a="say" data-v="${esc(x)}">${x}</button>`).join(""); }
    grow();
  };
  const later = (ms, f) => { const x = F().h3; setTimeout(() => { if (F().h3 === x && on()) f(); }, ms); };
  function suggest(text) {
    const s = h(), was = s.ai?.was || order(), base = s.ai?.base || snap(); s.last = text; s.err = ""; const keep = s.ai?.now ? s.ai : null;
    if (keep) { Object.assign(keep, { form: { data: "card" }, on: [...new Set([...keep.on, "data"])], t: L("报名放最前，换成卡片；近况收起来", "Signups first, as cards. News put away", "申込を先頭にカード表示。近況はしまう") }); keep.want.form = { ...base.form, data: "card" }; mix(); return paint("[data-v=yes]"); }
    s.ai = { wait: 1, base, was }; s.edit = 0; s.ask = ""; paint(); $("#say").blur();
    later(1100, () => {
      if (!s.ai?.wait) return; if (s.failai) { s.failai = 0; s.ai = null; s.edit = 1; s.err = "ai"; return paint("[data-v=again]"); }
      const mine = me(), only = /只留|Only what|だけ/.test(text);
      s.ai = { now: 1, base, was, on: [], ...(mine ? { t: L("现在的顺序已经合你说的，只是少放几条", "Your order already fits. Only fewer rows", "順序はご希望どおりです。件数だけ減らします"), why: L("最近本来就在第一栏。", "Recent is already first.", "「最近」はすでに先頭です。"), ch: [["recent", L("最近只留 3 条", "Recent shows 3", "最近は3件")]], want: { list: was, hid: base.hid, form: base.form, n: { ...base.n, recent: 3 } } }
        : only ? { t: L("只留进行中的对话，等你的两件在最前", "Only conversations under way, with the two that wait for you first", "進行中の会話だけを表示。あなた待ちの2件が先頭"), why: L("别的四栏里现在没有等你的。", "Nothing in the other four waits for you now.", "ほかの4つには、あなた待ちのものがありません。"), ch: [["brief", L("收起项目简报", "Put the brief away", "概要をしまう")], ["data", L("收起报名表", "Put signups away", "申込一覧をしまう")], ["since", L("收起自你上次来", "Put the news away", "近況をしまう")], ["todo", L("收起待办", "Put to-dos away", "ToDoをしまう")]], want: { list: ["live"], hid: ["brief", "data", "since", "todo"], form: base.form, n: base.n } }
        : { t: L("报名放最前，近况收起来", "Signups first, news put away", "申込を先頭に、近況はしまう"), why: L("只动了你说的这两处，另外三栏的先后没变。", "Only the two things you asked for. The other three keep their order.", "ご希望の2か所だけ変更。ほかの3つの順序はそのままです。"), ch: [["data", L("报名表提到最前", "Signups to the top", "申込一覧を先頭へ")], ["since", L("收起自你上次来", "Put the news away", "近況をしまう")]], want: { list: ["data", "brief", "live", "todo"], hid: ["since"], form: base.form, n: base.n } }) };
      s.ai.on = s.ai.ch.map(([k]) => k); mix(); paint("[data-v=yes]"); const b = $("#main .ct .sc"); if (b) b.scrollTo({ top: 0, behavior: still() ? "auto" : "smooth" });
    });
  }
  /* 每一处改动都能单独不要：去掉的那一处回到原来的样子 */
  function mix() {
    const s = h(), p = s.ai, w = p.want, yes = k => p.on.includes(k); let l = p.was.slice();
    l = l.filter(k => !(w.hid.includes(k) && yes(k))); const up = w.list.filter(k => yes(k) && l.includes(k) && w.list.indexOf(k) < p.was.indexOf(k)); l = [...up, ...l.filter(k => !up.includes(k))];
    Object.assign(s, { list: l, hid: [...new Set([...p.base.hid, ...w.hid.filter(yes)])], form: yes("data") ? w.form : p.base.form, n: yes("recent") ? w.n : p.base.n });
  }
  const send0 = send; send = function (text) {
    const t = target(), v = (text ?? $("#say").value).trim(); if (!t || !v) { if (on() && S.conv && h().talk && v) { h().sky = h().sky || ""; } return send0(text); }
    $("#say").value = ""; if (t === "home") return suggest(v);
    const s = h(), first = s.webs === "new"; s.webs = "make"; paint(); later(1500, () => { if (s.webs !== "make") return; s.webs = "ok"; s.web = first ? 1 : s.web + 1; s.ask = "web"; paint(); const b = $('[data-b="web"]'); b?.scrollIntoView({ block: "center" }); });
  };

  Object.assign(A, {
    h3ai: v => {
      const s = h();
      if (v === "edit") { s.edit = 1; s.err = ""; return paint(".h3grip"); }
      if (v === "done") { Object.assign(s, { edit: 0, ask: "", swap: 0, err: "", undo: null }); if (s.webs === "new") s.webs = ""; return paint("#h3e"); }
      if (v === "undo") { const u = s.undo; Object.assign(s, u); s.undo = null; s.err = ""; return paint("[data-v=done]"); }
      if (v === "reset") { put({ list: null, hid: [], form: {}, n: {} }); return paint("[data-v=done]"); }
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
    h3n: v => { const [k, n] = v.split(":"); put({ n: { ...h().n, [k]: +n } }); paint(`[data-a=h3n][data-v="${v}"]`); },
    h3all: k => { h().n = { ...h().n, [k]: 99 }; paint(`[data-b="${k}"] .h3r`); },
    "h3text+": () => { const k = "note" + Object.keys(h().notes).length; const l = order(); put({ list: [...l, k] }); h().notes[k] = { t: "", b: "" }; h().ask = k; paint("#h3nt"); $("#h3nt")?.scrollIntoView({ block: "center" }); },
    h3del: k => { const s = h(), was = { ...snap(), webs: s.webs, web: s.web, card: s.card }; if (k === "web") s.webs = ""; else if (k === "card") s.card = 0; else delete s.notes[k]; s.ask = ""; s.list = order(); paint(".h3grip"); toast(L("拿掉了", "Removed", "外しました"), () => { Object.assign(s, was); paint(".h3grip"); }); },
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

  /* 拖动：跟着手走，越过谁的一半就换到谁那儿；键盘上下键同样能移 */
  let drag3 = null;
  document.addEventListener("pointerdown", e => { const g = on() && e.target.closest?.("[data-grip]"); if (!g || e.button) return; e.preventDefault(); drag3 = { k: g.dataset.grip, y: e.clientY, undo: snap() }; g.focus({ preventScroll: true }); document.body.classList.add("h3dr"); $(`[data-b="${drag3.k}"]`).classList.add("up"); });
  document.addEventListener("pointermove", e => {
    if (!drag3) return; const l = order(), me3 = $(`.h3 [data-b="${drag3.k}"]`), i = l.indexOf(drag3.k); if (!me3) return; me3.style.transform = ""; const r = me3.getBoundingClientRect(); let to = i;
    const mid = k => { const q = $(`.h3 [data-b="${k}"]`).getBoundingClientRect(); return q.top + q.height / 2; }; if (i > 0 && e.clientY < mid(l[i - 1])) to = i - 1; else if (i < l.length - 1 && e.clientY > mid(l[i + 1])) to = i + 1;
    if (to !== i) { l.splice(i, 1); l.splice(to, 0, drag3.k); h().list = l; drag3.moved = 1; paint(); }
    const now = $(`.h3 [data-b="${drag3.k}"]`), top = now.getBoundingClientRect().top; now.classList.add("up"); now.style.transform = `translateY(${e.clientY - top - 20}px)`;
  });
  document.addEventListener("pointerup", () => { if (!drag3) return; const d = drag3, x = $(`.h3 [data-b="${d.k}"]`); document.body.classList.remove("h3dr"); if (d.moved) { h().undo = d.undo; h().err = h().failsave ? "save" : ""; } const y = x?.style.transform; drag3 = null; paint(`[data-grip="${d.k}"]`); if (y && !still()) $(`.h3 [data-b="${d.k}"]`)?.animate([{ transform: y }, { transform: "none" }], { duration: 220, easing: "cubic-bezier(.2,.8,.2,1)" }); });
  document.addEventListener("keydown", e => {
    if (!on() || e.isComposing) return; const g = e.target.closest?.("[data-grip]");
    if (g && (e.key === "ArrowUp" || e.key === "ArrowDown")) { e.preventDefault(); e.stopImmediatePropagation(); const k = g.dataset.grip; if (move(k, order().indexOf(k) + (e.key === "ArrowUp" ? -1 : 1))) { paint(`[data-grip="${k}"]`); $(`[data-grip="${k}"]`)?.scrollIntoView({ block: "nearest" }); } return; }
    if (e.key === "Escape" && cur() === "home" && !S.pop && !S.conv) { const s = h(); if (s.ai) { e.stopImmediatePropagation(); return A.h3ai("no"); } if (s.edit) { e.stopImmediatePropagation(); if (s.ask) { const k = s.ask; s.ask = ""; return paint(`[data-b="${k}"] .h3h .nm`); } return A.h3ai("done"); } }
  }, true);
  document.addEventListener("input", e => { const f = { h3nt: "t", h3nb: "b" }[e.target.id]; if (!f) return; const k = e.target.dataset.k; h().notes[k][f] = e.target.value; const s = $(`[data-b="${k}"]`); if (f === "b") $(".h3n", s).textContent = e.target.value; else $(".h3h .nm", s).firstChild.textContent = e.target.value || L("文字", "Text", "テキスト"); });

  const home = (o = {}, p = {}) => () => { F().h3 = fresh(o); S.msgs = {}; PB.noted = []; const m = p.me ? "p:me" : "p:river"; if (p.split) at([[["home"], "home"], [["doc:guide"], "doc:guide"]], { m, ratio: Math.min(.58, 600 / Math.max(1, W() - 10)) }); else one("home", { m }); p.then?.(); };
  const talk3 = (o = {}) => () => { F().h3 = fresh({ talk: "ok", ...o }); Object.assign(F(), { cv: "", ask: false, ag: false }); S.msgs = {}; one("data:signup", { conv: 1 }); };
  const end = q => () => $(q)?.scrollIntoView({ block: "center" });
  batch("121-3", () => ({ n: L("自定义首页与工作卡", "Your home and work cards", "ホームの編集と作業カード"), s: [
    ["hm", L("项目首页", "Project home", "プロジェクトホーム"), L("一个入口「自定义首页」；同一件事只出现一次；进行中的对话写明走到第几步", "One way in. Each thing appears once, and conversations say which step they are on", "入口は1つ。同じ用件は1回だけ表示"), home()],
    ["hm-edit", L("自己排", "By hand", "手動で並べる"), L("就在原处拖，点名字改样子和条数；上下键也能移。改了就存", "Drag in place, press a name for its look. Arrow keys work too", "その場でドラッグ。名前を押すと表示を変更"), home({ edit: 1, ask: "data" })],
    ["hm-ask", L("说一句", "Say it", "ひとこと"), L("还是底下那个输入框。点一条建议试试，页面先不动", "The same input below. Try a suggestion. The page waits", "下の入力欄をそのまま使用"), home({ edit: 1 })],
    ["hm-pre", L("先看样子", "See it first", "先に確認"), L("在原处看新排法，每一处都能单独不要；还能接着说", "The new layout in place. Turn off any change, or say more", "その場で確認。変更は個別に外せます"), home({ edit: 1 }, { then: () => suggest(L("报名放前面，近况收起来", "Signups first, put the news away", "申込を先頭に、近況はしまう")) })],
    ["hm-back", L("找回来", "Put back", "元に戻す"), L("全收起来也能找回；没内容的说清什么时候能放", "Everything put away can come back", "すべてしまっても戻せます"), home({ edit: 1, list: [], hid: ["brief", "live", "data", "since", "todo"] })],
    ["hm-make", L("自己做一块", "Make your own", "自分で作る"), L("说一句，原地长出来；每次改动能撤一步", "Say it and it grows in place. Each change can be undone", "ひとことで作成。変更は1つ戻せます"), home({ edit: 1 }, { then: () => A.h3web("new") })],
    ["hm-made", L("做好了", "Made", "完成"), L("数是活的；要改就在下面说", "Live numbers. Say below what to change", "数値は常に最新。変更は下に入力"), home({ edit: 1, webs: "ok", web: 1, ask: "web", list: ["brief", "web", "live", "data", "since", "todo"] })],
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
