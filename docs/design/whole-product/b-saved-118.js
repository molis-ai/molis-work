/* 118-4 动手前补问、存成一套、「我存的」。三件事用户 2026-12-24 定：补问卡一题一行，点答案就改；
   存的是自己的一条记录，点一次就好；工作流带步骤、判断和手写的字，不带对象、账号和自动开关。全部是模拟数据。 */
Object.assign(P, { dots: "M6 12h.01M12 12h.01M18 12h.01", copy: "M8 8h11v12H8zM5 16V4h11", trash: "M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10.500 11v5M13.500 11v5" });

/* ---- 动手前补问 ---- */
/* 每题：问题、可选的答案、为什么问。答案都有建议时一题一行；有一题没有建议，就逐题问 */
const PQ = () => [
  { q: L("要哪种投影仪？", "Which projector?", "どのプロジェクター？"), o: [L("亮一点的", "A brighter one", "明るめのもの"), L("普通的", "A standard one", "標準のもの")], why: L("露台有路灯，亮一点看得清", "The terrace has street lights, so brighter reads better", "テラスは街灯があるので明るめが見やすい") },
  { q: L("几点送到？", "Delivered when?", "いつ届ける？"), o: [L("周六 13:00", "Saturday 13:00", "土曜 13:00"), L("周六 15:00", "Saturday 15:00", "土曜 15:00")] },
  { q: L("送到哪里？", "Delivered where?", "どこへ届ける？"), o: [L("东门", "The east gate", "東門"), L("放映厅", "The hall", "上映ホール")] }
];
const pqAns = i => F()["pw" + i] || PQ()[i].o[+(F()["pa" + i] || 0)];
const pqOwn = i => `<input class="tx pqw" data-pq="${i}" value="${esc(F()["pw" + i] || "")}" placeholder="${L("自己写", "Your own words", "自分で書く")}" aria-label="${esc(PQ()[i].q)} ${L("自己写", "Your own words", "自分で書く")}">`;
const pqPicks = i => `<div class="pqo" role="radiogroup" aria-label="${esc(PQ()[i].q)}">${PQ()[i].o.map((t, j) => { const on = !F()["pw" + i] && j === +(F()["pa" + i] || 0); return `<button class="bt s" role="radio" aria-checked="${on}" data-a="pqpick" data-v="${i}|${j}">${t}</button>`; }).join("")}${pqOwn(i)}</div>${PQ()[i].why ? `<p class="low sm pqy">${PQ()[i].why}</p>` : ""}`;
const pqGo = t => `<div class="fx wrap pqf">${bt(t, "prep", "", "p")}<span class="low sm">${L("只用在这一次，不改你的设置", "For this time only. Your settings stay", "今回だけ。設定は変わりません")}</span></div>`;
function PREPCARD() {
  if (F().pmix) return says(2, L("还差一样要你告诉我。", "One thing I need from you.", "1 つだけ教えてください。"), `<div class="bd card pq mix" style="margin-top:8px">${PQ().map((x, i) => `<section><div class="b">${x.q}</div>${pqPicks(i)}</section>`).join("")}<section><div class="b">${L("预算多少？", "What's the budget?", "予算は？")}</div><input class="tx pqw" id="pqb" value="${esc(F().pbud || "")}" placeholder="${L("例如 300 元以内", "For example, up to 300", "例：300 元以内")}" aria-label="${L("预算多少？", "What's the budget?", "予算は？")}"></section>${pqGo(L("提交回答", "Send answers", "回答を送る"))}</div>`);
  const open = F().pq;
  return says(2, L("先跟你对一下这几样。", "A few things to settle first.", "先にいくつか確認させてください。"), `<div class="bd card pq" style="margin-top:8px">${PQ().map((x, i) => { const on = open === String(i); return `<div class="pqr${on ? " on" : ""}"><button class="pqb" data-a="pqopen" data-v="${i}" aria-expanded="${on}"><span class="pqq">${x.q}</span><span class="pqa${F().phit === i ? " hit" : ""}">${esc(pqAns(i))}${I("down")}</span></button>${on ? pqPicks(i) : ""}</div>`; }).join("")}${pqGo(L("就这样做", "Go ahead", "これで進める"))}</div>`);
}
A.pqopen = v => { F().pq = F().pq === v ? "" : v; F().phit = null; draw(); };
A.pqpick = v => { const [i, j] = v.split("|"); F()["pa" + i] = j; F()["pw" + i] = ""; if (!F().pmix) { F().pq = ""; F().phit = +i; } draw(); };
/* 自己写：回车或离开就算数，一个字不改 */
const pqKeep = el => { const i = +el.dataset.pq, t = el.value.trim(); if (!Number.isInteger(i) || t === (F()["pw" + i] || "")) return; F()["pw" + i] = t; if (!F().pmix) { F().pq = ""; F().phit = i; } draw(); };
document.addEventListener("focusout", e => { if (e.target.matches?.("[data-pq]") && !e.relatedTarget?.closest?.("[data-a=pqpick]")) pqKeep(e.target); });
document.addEventListener("input", e => { if (e.target.id === "pqb") F().pbud = e.target.value; });
A.prep = () => {
  const m = (S.msgs[subKey(S.last)] || []).find(x => x.prep && !x.ack); if (!m) return; const w = $("[data-pq]:focus"); if (w) F()["pw" + w.dataset.pq] = w.value.trim();
  if (F().pmix && !F().pbud?.trim()) return $("#pqb")?.focus();
  m.said = PQ().map((_, i) => pqAns(i)).concat(F().pmix ? [F().pbud.trim()] : []).join(L("，", ", ", "、"));
  m.ack = L("好，问到价先给你看，不会直接下单。", "Right. You will see the price before anything is ordered.", "了解です。見積もりが出たら先に見せます。勝手に注文はしません。"); m.cell = L("问投影仪的价", "Get a projector price", "プロジェクターの見積もり"); draw(); if (!F().phold) setTimeout(() => { m.ok = true; draw(); }, still() ? 0 : 3400);
};
const PQ0 = { phold: "", pq: "", pmix: "", pbud: "", phit: null, pa0: "", pa1: "", pa2: "", pw0: "", pw1: "", pw2: "" };
const prepAt = (o = {}) => { chatAt(); Object.assign(F(), PQ0, o); send(HINTS("doc:guide")[0]); };

/* ---- 我存的 ---- */
const SAVED0 = () => [{ id: "mine", n: L("放映活动", "Screening event", "上映イベント"), r: L("5 个插件、2 个角色、2 个工作流", "5 plugins, 2 roles, 2 workflows", "プラグイン 5・役割 2・ワークフロー 2") }, { id: "read", n: L("读书会", "Book club", "読書会"), r: L("3 个插件、1 个角色", "3 plugins, 1 role", "プラグイン 3・役割 1") }];
const SAVED = () => F().svl || SAVED0(), svOne = id => SAVED().find(x => x.id === id), svPut = l => { F().svl = l; draw(); };
const svNow = () => svOne(F().osv || "mine")?.n || SAVED0()[0].n;
function SAVEDROWS() {
  if (!SAVED().length) return "";
  return `<div class="obsl">${L("我存的", "Saved by me", "自分で保存したもの")}</div><div class="obpks">${SAVED().map(x => F().svr === x.id ? `<div class="obpk svw"><span class="obpi">${I("pack")}</span><input class="tx" id="svren" data-id="${x.id}" value="${esc(x.n)}" aria-label="${L("名字", "Name", "名前")}"></div>`
    : `<div class="svw"><button class="obpk" data-a="svuse" data-v="${x.id}"><span class="obpi">${I("pack")}</span><span><b>${esc(x.n)}</b><small>${x.r}</small></span></button>${ib("dots", `${L("更多", "More", "その他")} · ${esc(x.n)}`, "svmenu", x.id, "", `id="svb-${x.id}" aria-haspopup="menu"`)}</div>`).join("")}</div>`;
}
A.svuse = v => { F().osv = v; A.obpack("mine"); };
A.svmenu = v => { F().svm = v; S.pop = S.pop === "at|svmore" ? null : "at|svmore"; pops(); };
POPS.svmore = () => ({ at: "#svb-" + F().svm, w: 230, right: 1, h: rw({ i: "edit", n: L("改名", "Rename", "名前を変える"), a: "svren", v: F().svm }) + rw({ i: "look", n: L("看里面，去掉不要的", "Look inside and trim", "中身を見て減らす"), a: "svedit", v: F().svm }) + rw({ i: "copy", n: L("复制一份", "Duplicate", "複製"), a: "svcopy", v: F().svm }) + "<hr>" + rw({ i: "trash", n: L("删除", "Delete", "削除"), a: "svdel", v: F().svm }) });
const svFocus = () => setTimeout(() => { const n = $("#svren"); n?.focus(); n?.select(); }, 0);
A.svren = v => { S.pop = null; F().svr = v; draw(); svFocus(); };
A.svedit = v => { F().svd = v; Object.assign(F(), SVD0); A.dlg("scene"); };
A.svcopy = v => { const l = SAVED(), i = l.findIndex(x => x.id === v), id = "c" + Date.now(), n = l[i].n + " 2"; S.pop = null; F().svr = id; svPut([...l.slice(0, i + 1), { ...l[i], id, n }, ...l.slice(i + 1)]); svFocus(); toast(L("复制好了，改个名字吧", "Duplicated. Give it a name", "複製しました。名前を付けてください"), () => { F().svr = ""; svPut(SAVED().filter(x => x.id !== id)); }); };
A.svdel = v => { const l = SAVED(), n = svOne(v).n; S.pop = null; svPut(l.filter(x => x.id !== v)); toast(L(`删掉了「${n}」，用它建的项目不受影响`, `Deleted “${n}”. Projects made with it are not affected`, `「${n}」を削除しました。これで作ったプロジェクトはそのままです`), () => svPut(l)); };
function svRename(el, keep) { if (F().svr !== el.dataset.id) return; const id = el.dataset.id, l = SAVED(), was = svOne(id).n, n = el.value.trim(); F().svr = ""; if (!keep || !n || n === was) return draw(); svPut(l.map(x => x.id === id ? { ...x, n } : x)); toast(L("改好了", "Renamed", "変更しました"), () => svPut(l)); }
document.addEventListener("keydown", e => { const el = e.target; if (e.isComposing || !el.matches?.("#svren,[data-pq],#pqb,#svn")) return; if (e.key === "Enter") { e.preventDefault(); e.stopImmediatePropagation(); el.id === "svren" ? svRename(el, true) : el.id === "svn" ? A.scenesave() : el.id === "pqb" ? A.prep() : pqKeep(el); } if (e.key === "Escape" && el.id === "svren") { e.stopImmediatePropagation(); svRename(el, false); } }, true);
document.addEventListener("focusout", e => { if (e.target.id === "svren") svRename(e.target, true); });

/* ---- 存成一套：左边是会存成的样子，跟着勾选变；点一样，左边换成它的全文 ---- */
const SVD0 = { svo: "", svx: "", svp: "", svname: null };
const SVPARTS = () => [
  { k: "pl", i: "plug", t: L("5 个插件", "5 plugins", "プラグイン 5"), r: L("Pages、Dataset、Todo、Images、Coding", "Pages, Dataset, Todo, Images, Coding", "Pages・Dataset・Todo・Images・Coding") },
  { k: "ro", i: "me", t: L("2 个角色", "2 roles", "役割 2"), r: L("编辑、制片", "Editor, Producer", "編集・制作") },
  { k: "sk", i: "bulb", t: L("1 项技能", "1 skill", "スキル 1"), r: L("写活动通知，自动用", "Event notices, used automatically", "イベントのお知らせ・自動で使用") },
  { k: "wf", i: "branch", t: L("2 个工作流", "2 workflows", "ワークフロー 2"), r: L("快满时写提醒、放映前一天核对", "Nearly full reminder, day-before check", "満席前のお知らせ・前日の確認") },
  { k: "ly", i: "split", t: L("页签和分屏", "Tabs and splits", "タブと分割"), r: L("左右两栏", "Two panes side by side", "左右 2 画面") }
];
const svOff = k => (F().svx || "").split(",").includes(k), svGone = k => k === "wf" && F().svp;
A.svtick = v => { const s = new Set((F().svx || "").split(",").filter(Boolean)); s.has(v) ? s.delete(v) : s.add(v); F().svx = [...s].join(","); svDraw(); };
A.svopen = v => { F().svo = F().svo === v ? "" : v; svDraw(); }; A.svagain = () => { F().svp = ""; svDraw(); };
const svDraw = () => { const n = $("#svn"); if (n) F().svname = n.value; pops(); };
const svTick = (k, t) => { const on = !svOff(k); return `<button class="ck${on ? " on" : ""}" role="checkbox" aria-checked="${on}" aria-label="${L("带上", "Include", "含める")} ${esc(t)}" data-a="svtick" data-v="${k}">${I("check")}</button>`; };
/* 左边的小样：两栏、插件、角色、工作流；没勾的那样淡下去 */
function SVPIC() {
  const d = k => svOff(k) || svGone(k) ? " dim" : "", pane = (t, ic) => `<div class="svmp"><span class="svmt">${I(ic)}${t}</span><i></i><i class="s"></i><i class="t"></i></div>`;
  return `<div class="svm" aria-hidden="true"><div class="svmw${svOff("ly") ? " one" : ""}">${pane("Pages", "doc")}${svOff("ly") ? "" : pane("Dataset", "table")}</div><div class="svmb"><span class="svmi${d("pl")}">${["doc", "table", "todo", "img", "code"].map(I).join("")}</span><span class="svmr${d("ro")}">${who(1)}${who(2)}</span></div><div class="svmf"><span class="svmc${d("wf")}">${I("branch")}${L("快满时写提醒", "Nearly full reminder", "満席前のお知らせ")}</span><span class="svmc${d("sk")}">${I("bulb")}${L("写活动通知", "Event notices", "イベントのお知らせ")}</span></div></div>`;
}
/* 全文：角色和工作流里可能写着这个项目的事，存之前看得到，也能单独去掉 */
const SVFULL = () => ({
  pl: `<p>${["Pages", "Dataset", "Todo", "Images", "Coding"].map(x => `<span class="chip">${x}</span>`).join(" ")}</p><p class="low sm">${L("只记打开了哪几个。在这个项目里停用的不带。", "Only which ones are on. Ones paused in this project are left out.", "使っているものだけを記録。停止中のものは含みません。")}</p>`,
  ro: [["ro1", 1, L("编辑", "Editor", "編集"), L("文稿先给我一版短的。对外的通知用您，不用感叹号。", "Give me a short draft first. Public notices stay polite, no exclamation marks.", "まず短い下書きを。対外のお知らせは丁寧に、感嘆符なしで。")], ["ro2", 2, L("制片", "Producer", "制作"), L("场地和设备归你。场地方周一不回消息，要紧的事找林澈。", "Venue and gear are yours. The venue doesn't reply on Mondays; go to Lin Che when it's urgent.", "会場と機材を担当。会場は月曜に返信がないので、急ぎは林澈へ。")]].map(([k, w, n, t]) => `<div class="svq${svOff(k) ? " dim" : ""}"><div class="fx">${who(w)}<span class="b">${n}</span><span class="sp"></span>${svTick(k, n)}</div><p>${t}</p></div>`).join(""),
  sk: `<div class="svq"><div class="b">${L("写活动通知", "Event notices", "イベントのお知らせ")}</div><p>${L("这个项目里设成了自动用。", "Set to be used automatically in this project.", "このプロジェクトでは自動で使う設定です。")}</p></div>`,
  wf: [["wf1", L("快满时写提醒", "Nearly full reminder", "満席前のお知らせ"), [[L("看", "Look at ", "見る："), L("一张表", "a table", "表")], [L("剩不到 15 个位子，就请制片写提醒，发给 rin@riverside.example", "Under 15 seats left, have the Producer write a reminder to rin@riverside.example", "残り 15 席を切ったら、制作が rin@riverside.example へのお知らせを書く")]]], ["wf2", L("放映前一天核对", "Day-before check", "前日の確認"), [[L("列出没办完的待办，给我看一眼", "List unfinished to-dos and show me", "未完了の ToDo を挙げて見せる")]]]].map(([k, n, s]) => `<div class="svq${svOff(k) ? " dim" : ""}"><div class="fx"><span class="b">${n}</span><span class="sp"></span>${svTick(k, n)}</div><ol>${s.map(([t, blank]) => `<li>${t}${blank ? `<span class="svk">${blank}</span>` : ""}</li>`).join("")}</ol></div>`).join("") + `<p class="low sm">${L("空框里原来选着报名表，不带走，用的时候再选。「自己跑」也要到时再开。", "The boxed blank was your signup table. It stays here; pick one when you use the setup. Running by itself is off until you turn it on.", "枠の部分は申込表でした。持ち出さず、使うときに選びます。自動実行もそのときにオンにします。")}</p>`,
  ly: `<p>${L("左边 Pages，右边 Dataset，各占一半。", "Pages on the left, Dataset on the right, half each.", "左に Pages、右に Dataset、半分ずつ。")}</p><p class="low sm">${L("只记哪一格放哪个插件，不记打开的是哪一篇。", "Which plugin sits where, not which document was open.", "どこに何のプラグインを置くかだけ。開いていた文書は記録しません。")}</p>`
});
DLG.scene = () => {
  const edit = F().svd && svOne(F().svd), parts = SVPARTS().filter(x => !edit || x.k !== "sk"), o = parts.find(x => x.k === F().svo), none = parts.every(x => svOff(x.k) || svGone(x.k)), name = F().svname ?? (edit ? edit.n : L("放映活动", "Screening event", "上映イベント"));
  return `<div class="sv${o ? " open" : ""}"><div class="svl">${o ? `<div class="svh">${ib("back", L("回到小样", "Back to the picture", "見本に戻る"), "svopen", o.k)}<span class="b">${o.t}</span></div><div class="svt" tabindex="0">${SVFULL()[o.k]}</div>` : SVPIC()}</div><div class="svd"><h2>${edit ? L("看里面，去掉不要的", "Look inside and trim", "中身を見て減らす") : L("把这套摆法存下来", "Save this setup", "この配置を保存")}</h2><input class="tx" id="svn" value="${esc(name)}" aria-label="${L("名字", "Name", "名前")}"><div class="svs">${parts.map(x => svGone(x.k) ? `<div class="svr"><span class="ck" style="visibility:hidden"></span><span class="svn"><b>${L("工作流", "Workflows", "ワークフロー")}</b><small class="bad">${L("这次没读到，其余照存", "Couldn't be read. The rest still saves", "読み取れませんでした。ほかは保存できます")}</small></span>${bt(L("再读一次", "Try again", "もう一度"), "svagain", "", "s")}</div>` : `<div class="svr${svOff(x.k) ? " off" : ""}${o?.k === x.k ? " cur" : ""}">${svTick(x.k, x.t)}<button class="svn" data-a="svopen" data-v="${x.k}" aria-expanded="${o?.k === x.k}"><b>${x.t}</b><small class="el">${x.r}</small>${I("chev")}</button></div>`).join("")}</div><p class="svz">${I("shield")}<span>${edit ? L("改它不影响已经建好的项目", "Projects already made are not affected", "作成済みのプロジェクトはそのままです") : L("文稿、选好的对象、账号和密钥都不带走", "Documents, chosen items, accounts and keys stay here", "文書・選んだ項目・アカウント・キーは持ち出しません")}</span></p><div class="fx svg">${bt(L("不用", "Cancel", "やめる"), "dlg", "", "q")}${bt(edit ? L("存好", "Save changes", "変更を保存") : L("存下来", "Save", "保存"), "scenesave", "", "p", none ? "disabled" : "")}</div></div></div>`;
};
A.scenesave = () => {
  const el = $("#svn"), n = el?.value.trim(); if (el && !n) return el.focus(); if ($(".sv .bt.p")?.disabled) return; const l = SAVED(), edit = F().svd; F().svd = ""; Object.assign(F(), SVD0); A.dlg("");
  if (edit) { svPut(l.map(x => x.id === edit ? { ...x, n } : x)); return toast(L("存好了", "Saved", "保存しました"), () => svPut(l)); }
  svPut([{ id: "s" + Date.now(), n, r: SAVED0()[0].r }, ...l.filter(x => x.id !== "mine")]);
  toast(L(`存好了「${esc(n)}」，新建项目时在「我存的」里挑`, `Saved “${esc(n)}”. Find it under Saved by me when starting a project`, `「${esc(n)}」を保存しました。新規プロジェクトの「自分で保存したもの」から選べます`), () => svPut(l));
};
const dlgWas = A.dlg; A.dlg = v => { if (!v) F().svd = ""; else if (v === "scene" && !F().svd) Object.assign(F(), SVD0); dlgWas(v); };

/* 进屏 */
const saveAt = (o = {}) => { one("home"); Object.assign(F(), SVD0, { svd: "" }, o); S.dlg = "scene"; S.pop = null; };
const savedAt = (o = {}) => { obAt({ ob: 2, obk: "new" }); Object.assign(F(), { svl: null, svr: "", svm: "", svd: "", osv: "" }, SVD0, o); };
const saveAsk = () => { chatAt(); S.msgs["doc:guide"] = [{ me: L("这套摆法挺顺手，存下来下次用", "This setup works well. Keep it for next time", "この配置は使いやすいので、次のために残したい"), att: [], to: null, ack: `${L("能存。插件、角色、工作流和分屏带上，文稿和账号不带。要不要去掉哪一样，你看一眼再存。", "I can. Plugins, roles, workflows and splits come along; documents and accounts don't. Have a look before it's saved.", "保存できます。プラグイン・役割・ワークフロー・分割は含め、文書とアカウントは含めません。確認してから保存してください。")}<div style="margin-top:10px">${bt(L("看一眼再存", "Look and save", "確認して保存"), "dlg", "scene")}</div>`, ok: false }]; draw(); talk(); };
const plainAsk = () => { chatAt(); S.msgs["doc:guide"] = [{ me: L("记个待办：周五前交稿", "Add a to-do: hand in the draft by Friday", "ToDo に追加：金曜までに原稿を提出"), att: [], to: null, ack: `${L("记好了：<b>交稿</b>，周五截止。", "Added: <b>hand in the draft</b>, due Friday.", "追加しました：<b>原稿を提出</b>（金曜まで）。")} ${bt(L("撤销", "Undo", "元に戻す"), "toast", L("撤销了", "Undone", "元に戻しました"), "s q")}`, ok: false }]; draw(); talk(); };
batch("118-4", () => ({ n: L("动手前补问与存成一套", "Quick check and saved setups", "始める前の確認と保存したセット"), s: [
  ["prep", L("动手前补问", "Before starting", "始める前の確認"), L("一题一行，点答案就改；都对就按一下", "One line each. Tap an answer to change it", "1 問 1 行。答えを押すと変えられる"), () => prepAt()],
  ["prep-open", L("改一个答案", "Changing one", "答えを変える"), L("就地展开，选一个或自己写", "Opens in place. Pick one or write your own", "その場で開き、選ぶか自分で書く"), () => prepAt({ pq: "1" })],
  ["prep-mix", L("有一题猜不出", "One it can't guess", "推測できない質問"), L("有一题没有建议答案，就逐题问", "Without a suggestion for every question, each is asked in full", "1 つでも候補がなければ、1 問ずつ聞く"), () => prepAt({ pmix: "1" })],
  ["prep-done", L("答完接着办", "After answering", "回答のあと"), L("回答以你的话留下，助理接着刚才那件事", "Your answers stay as your words and the work goes on", "回答は自分の言葉で残り、作業が続く"), () => { prepAt({ pa1: "1", phold: "1" }); A.prep(); }],
  ["prep-none", L("不用问就不问", "Nothing to ask", "聞く必要がないとき"), L("话里都有了，直接建好", "It was all in your message, so it's done", "必要なことは書いてあるので、そのまま作成"), plainAsk],
  ["ob-save", L("存成一套", "Save a setup", "セットとして保存"), L("左边是会存成的样子，跟着勾选变", "The picture on the left follows what you tick", "左の見本がチェックに合わせて変わる"), () => saveAt()],
  ["save-trim", L("去掉两样", "Leave two out", "2 つ外す"), L("不勾的在小样里淡下去", "What you untick fades in the picture", "外したものは見本で薄くなる"), () => saveAt({ svx: "sk,ly" })],
  ["save-role", L("看角色全文", "Read a role", "役割の全文"), L("里面写着项目里的事，看得到，能单独去掉", "It may mention this project. Read it, or leave one out", "プロジェクトの内容が書かれていれば、見て外せる"), () => saveAt({ svo: "ro" })],
  ["save-flow", L("看工作流全文", "Read a workflow", "ワークフローの全文"), L("手写的字照带，选好的表空出来", "Your words come along; the chosen table is left blank", "書いた文は含め、選んだ表は空欄にする"), () => saveAt({ svo: "wf" })],
  ["save-part", L("有一样没读到", "One part unread", "一部が読めない"), L("说清是哪一样，其余照存", "Says which. The rest still saves", "どれかを示し、ほかは保存できる"), () => saveAt({ svp: "1" })],
  ["save-ask", L("让助理存", "Ask the assistant", "アシスタントに頼む"), L("助理只给按钮，你看过才存", "It only offers a button. You look, then save", "ボタンを出すだけ。確認してから保存"), saveAsk],
  ["saved", L("我存的", "Saved by me", "自分で保存したもの"), L("新建项目时排在最前；没存过就没有这一组", "First when starting a project. Hidden until there is one", "新規プロジェクトで最初に並ぶ。なければ出ない"), () => savedAt()],
  ["saved-menu", L("管理一套", "Manage one", "セットを管理"), L("改名、看里面、复制、删除，都能撤销", "Rename, look inside, duplicate, delete. All can be undone", "名前変更・中身・複製・削除。すべて元に戻せる"), () => { savedAt({ svm: "mine" }); S.pop = "at|svmore"; }],
  ["saved-rename", L("就地改名", "Rename in place", "その場で名前変更"), L("回车存，Esc 不改", "Return saves, Esc cancels", "Enter で保存、Esc で取り消し"), () => { savedAt({ svr: "mine" }); svFocus(); }],
  ["saved-edit", L("去掉不要的", "Trim one", "中身を減らす"), L("和保存时是同一张；不影响建好的项目", "The same sheet as saving. Existing projects stay", "保存時と同じ画面。作成済みには影響しない"), () => { savedAt({ svd: "mine" }); S.dlg = "scene"; S.pop = null; }],
  ["saved-plan", L("用它开新项目", "Start from it", "これで始める"), L("说清哪些要重新选、什么是关着的", "Says what to pick again and what is off", "選び直すものとオフのものを示す"), () => obAt({ ob: 6, obk: "new", o1: "mine", osv: "" })]
] }));
