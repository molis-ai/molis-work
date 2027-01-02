/* 121-2c 「在办」圆钮的第一层：输入框左边那个圆，点一次就看懂发生了什么、和我有什么关系、现在能做什么。
   沿用 121-1 已定的外壳、输入框和圆的位置，只换点开以后的那一层。改了什么、为什么写在 README「121-2 圆钮怎么做」。全部是模拟数据。 */
{
  const on = () => S.bat !== null && (TOPICS()[S.bat]?.n === "121-2" || TOPICS()[S.bat]?.n === "122-3" && !!F().relring || !!F().p5r), c = () => (F().c2 ||= { has: [], got: {}, open: "", later: null, n: 2 });
  const GROUPS = () => [["you", L("等你", "Needs you", "あなた待ち")], ["sug", L("建议", "Suggestions", "提案")], ["run", L("在办", "Under way", "進行中")], ["next", L("接下来", "Next", "このあと")], ["done", L("办完", "Done", "完了")]];

  /* 同一层里四种不同的内容：批准看清后果，别人的话看原话，在做的看成果，建议看依据。字和按钮来自各自的主人，批准由平台画 */
  const facts = rows => `<dl class="c2k">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`;
  const shot = (n, ready) => ready
    ? `<button class="c2s" data-a="toast" data-v="${L("打开这一张", "Opens this one", "この1枚を開く")}" aria-label="${L(`第 ${n + 1} 张`, `Picture ${n + 1}`, `${n + 1}枚目`)}"><svg viewBox="0 0 80 60" aria-hidden="true"><rect width="80" height="60" fill="${["#22304a", "#2d2a44", "#1f3a3d", "#3a2c35"][n]}"/><circle cx="${[58, 24, 52, 30][n]}" cy="${[17, 15, 22, 19][n]}" r="7" fill="#fbeac2"/><path d="M0 ${[44, 41, 46, 42][n]}q20-6 40 0t40 0V60H0z" fill="#fffcdb" opacity=".22"/></svg></button>`
    : `<span class="c2s ph" role="img" aria-label="${L(`第 ${n + 1} 张还在画`, `Picture ${n + 1} is still being made`, `${n + 1}枚目は作成中`)}"></span>`;
  const bar = (from, to, t, k = "") => `<span class="c2t ${k}" style="left:${(from - 14) / 2 * 100}%;width:${(to - from) / 2 * 100}%"><span class="el">${t}</span></span>`;

  const IT = {
    send: { g: "you", i: "mail", ask: 1, t: () => L("把入场指引发给 206 位观众？", "Send the entry guide to 206 people?", "入場案内を206人に送りますか？"), r: () => L("助理", "Assistant", "アシスタント"), open: "doc:guide",
      h: () => facts([[L("从哪发", "From", "送信元"), "hello@riverside.example"], [L("为什么问", "Why ask", "確認の理由"), L("发出后收不回来", "It cannot be recalled", "送信後は取り消せません")], [L("管多久", "Covers", "有効範囲"), L("只管这一次", "This once only", "今回だけ")]]),
      acts: () => [[L("发出", "Send", "送信"), L("已发给 206 位观众", "Sent to 206 people", "206人に送信しました")], [L("先不发", "Not yet", "まだ送らない"), L("先不发，指引留在原处", "Held. The guide stays put", "送信を見送りました"), 1]] },
    dep: { g: "you", i: "code", ask: 1, t: () => L("让开发者装 2 个依赖？", "Let the developer install 2 packages?", "依存パッケージを2つ入れますか？"), r: () => "Coding", open: "code:signup",
      h: () => facts([[L("装什么", "What", "内容"), L("date-fns、zod", "date-fns, zod")], [L("动到哪", "Touches", "影響範囲"), L("只有报名页这个文件夹", "Only the signup page folder", "申込ページのフォルダだけ")]]),
      acts: () => [[L("这次可以", "This time", "今回は許可"), L("在装依赖，接着跑用例", "Installing, then running tests", "インストール中。続けてテスト")], [L("这个项目都可以", "Always here", "このプロジェクトでは常に許可"), L("以后不再问，设置 › 权限里能撤", "Won't ask again. Undo in Settings › Permissions", "今後は確認しません。設定 › 権限で取り消せます"), 1], [L("不装", "Don't", "入れない"), L("不装，用现有的写", "Not installing, using what is there", "入れずに既存のもので書きます"), 1]] },
    say: { g: "you", i: "chat", t: () => L("小满在「露台布置」里问你", "Xiaoman asked you in Terrace setup", "小満さんが「テラス設営」で質問"), r: () => "10:42",
      h: () => `<blockquote class="c2q"><b>${L("@你", "@you", "@あなた")}</b> ${L("东门的指示牌今晚能定下来吗？印刷厂 6 点收稿。", "Can we settle the east gate sign tonight? The printer closes at 6.", "東門の案内板、今夜決められますか？印刷所の締切は18時です。")}</blockquote>`,
      go: () => [bt(L("回复", "Reply", "返信") + "<kbd>1</kbd>", "c2talk", "re", "p s"), bt(L("看前后文", "See it in context", "前後を見る"), "c2talk", "at", "q s")] },
    img: { g: "run", i: "img", t: () => L("海报第二版", "Poster, second version", "ポスター第2版"), r: () => `${c().n} / 4`,
      h: () => `<div class="c2g">${[0, 1, 2, 3].map(n => shot(n, n < c().n)).join("")}</div>`,
      go: () => [bt(L("停下", "Stop", "停止"), "c2do", "img|" + L("停下了，画好的留着", "Stopped. Finished ones are kept", "停止しました。完成分は残ります"), "s"), bt(L("看过程", "See the work", "過程を見る"), "open", "art:1", "q s"), `<span class="sp"></span>`, bt(L("模拟画好一张", "Simulate one more", "1枚完成を試す"), "c2more", "", "q s", "data-demo")] },
    two: { g: "sug", i: "cal", t: () => L("周六下午有两件事撞了", "Two things clash on Saturday", "土曜の午後に予定が重なっています"), r: () => L("助理发现的", "Found by the assistant", "アシスタントが発見"),
      h: () => `<div class="c2l" role="img" aria-label="${L("场地走位 14:00 到 15:30，和印刷厂核对 15:00 到 16:00，重叠半小时", "Venue walk-through 14:00 to 15:30, printer check 15:00 to 16:00, half an hour overlaps", "会場リハーサル14:00〜15:30、印刷所と確認15:00〜16:00、30分重複")}"><div>${bar(14, 15.5, L("场地走位 14:00", "Walk-through 14:00", "会場リハ 14:00"))}</div><div>${bar(15, 16, L("印刷厂 15:00", "Printer 15:00", "印刷所 15:00"), "b")}</div><i style="left:50%;width:25%"></i></div><p class="low sm">${L("走位要你在场，印刷厂那边可以电话说。", "You are needed at the walk-through. The printer can be a call.", "リハーサルは立ち会いが必要です。印刷所は電話でも可能です。")}</p>`,
      go: () => [bt(L("帮我挪印刷厂", "Move the printer", "印刷所の予定を動かす"), "c2do", "two|" + L("助理在起草改期的话，发出前先给你看", "Drafting a note to move it. You see it before it goes", "変更の連絡文を作成中。送信前に確認できます"), "s"), bt(L("看日程", "Calendar", "予定を見る"), "open", "cal", "q s"), bt(L("不用管", "Leave it", "このままで"), "c2do", "two|" + L("知道了。时间没变就不再提", "Noted. Not raised again unless the times change", "了解。時間が変わらなければ再通知しません"), "q s")] },
    pr: { g: "you", i: "branch", t: () => L("开 PR 时断线了，不知道建成没有", "Connection dropped while opening the PR", "PR作成中に切断。作成済みか不明です"), r: () => "Git", open: "diff:signup",
      h: () => `<p class="low sm">${L("再来一次可能会多出一个。核对只是去看，不改任何东西。", "Trying again could create a second one. Checking only looks.", "再実行すると重複の可能性があります。確認は読み取りだけです。")}</p>`,
      go: () => [bt(L("先去核对", "Check first", "先に確認") + "<kbd>1</kbd>", "c2do", "pr|" + L("核对过了，PR #42 已经建成", "Checked: PR #42 exists", "確認済み：PR #42 は作成済み"), "p s")] },
    /* 122-3：事项页那一条原样列在这里，字和按钮都一样 */
    rel: { g: "sug", i: "flag", t: () => L("报名页加场次选择", "Add sessions to signup", "申込時に回を選べるようにする"), r: () => L("要定谁先", "Who goes first", "順番を決める"),
      h: () => `<p class="low sm">${L("和「更新入场指引」都在改《周六入场指引》。", "This and “Update the entry guide” are both editing the Saturday entry guide.", "「入場案内を更新」と同じ『土曜の入場案内』を編集しています。")}</p>`,
      go: () => [bt(L("让它先", "Let it go first", "先に譲る"), "relRing", "clash", "s"), bt(L("让这件先", "This one first", "こちらを先に"), "relRing", "clash!", "s"), bt(L("不用", "No", "不要"), "relRing", "", "q s")] },
    bare: { g: "run", i: "plug", t: () => L("周会签到", "Weekly check-in", "週次チェックイン"), r: () => L("签到 · 还在进行", "Check-in · under way", "チェックイン · 進行中"),
      h: () => `<p class="low sm">${L("这个插件只说了名字和状态，详细的在它自己的页面里。", "This plugin only gives a name and a state. The rest is on its own page.", "このプラグインは名前と状態だけを提供しています。詳細は専用ページにあります。")}</p>`,
      go: () => [bt(L("打开", "Open", "開く"), "toast", L("打开签到插件的页面", "Opens the plugin's page", "プラグインのページを開きます"), "s")] }
  };
  /* 别的批次自己的几件也放进同一层：字、按钮和撤销由它们给 */
  A.c2add = o => Object.assign(IT, o);
  const live = () => c().has.filter(k => !c().got[k] && c().later !== k), group = k => (c().got[k]?.old || (k === "img" && c().n > 3) ? "done" : IT[k].g), waits = () => live().filter(k => group(k) === "you"), LATER = () => [L("1 小时后", "In an hour", "1時間後"), L("今晚", "Tonight", "今夜"), L("明早", "Tomorrow", "明日の朝")];

  function item(k) {
    const x = IT[k], got = c().got[k], open = !got && c().open === k, cut = c().off ? "disabled" : "", keys = x.acts?.();
    if (got) return `<div class="c2i got" data-k="${k}">${`<div class="c2h">${st("ok")}<span class="nm el">${got.t}</span>${got.undo && x.after ? x.after() : ""}${got.undo ? bt(L("撤销", "Undo", "元に戻す"), "c2un", k, "s q") : ""}</div>`}</div>`;
    const does = keys ? keys.map(([t, r, u], n) => bt(`${t}<kbd>${n + 1}</kbd>`, "c2do", `${k}|${r}|${u || ""}`, `${n ? "" : "p"} s`, cut)) : k === "img" && c().n > 3 ? [bt(L("看这四张", "See all four", "4枚を見る"), "open", "art:1", "p s")] : x.go().map(b => (cut && /c2do|c2more|p5/.test(b) ? b.replace("<button", `<button ${cut}`) : b));
    const more = group(k) === "you" ? `<span class="fx c2m">${x.open ? bt(L("看原件", "Open it", "原本を見る"), "open", x.open, "q s") : ""}${bt(L("稍后", "Later", "あとで"), "c2late", k, "q s", `aria-expanded="${c().ask === k}"`)}</span>` : x.more ? `<span class="fx c2m">${x.more()}</span>` : "";
    const late = c().ask === k ? `<div class="fx wrap c2w"><span class="low sm">${L("什么时候再提？", "When should it come back?", "いつ戻しますか？")}</span>${LATER().map(t => bt(t, "c2put", `${k}|${t}`, "s")).join("")}</div>` : "";
    return `<div class="c2i ${open ? "open" : ""}" data-k="${k}"><button class="c2h" data-a="c2see" data-v="${k}" aria-expanded="${open}">${I(x.i)}<span class="nm el">${x.t()}</span><span class="r">${k === "img" && c().n > 3 ? L("画好了", "Ready", "完成") : x.r()}</span></button><div class="c2b" ${open ? "" : "inert"}><div><div class="c2x">${x.h()}<div class="fx wrap c2a">${does.join("")}${more}</div>${late}</div></div></div></div>`;
  }
  /* 对话里先说这段对话自己办到哪，再说别处的；两处各数各的 */
  const here = () => { if (!S.conv || !c().board) return ""; const k = convOf(S.last), run = tbLive(k), ok = tbDone(k).length, all = ok + run.length; return `<button class="c2h c2o" data-a="c2board"><span class="c2n" aria-hidden="true"><i style="width:${Math.round(ok / Math.max(1, all) * 100)}%"></i></span><span class="nm el">${L("这段对话：", "This conversation: ", "この会話：")}${run[0]?.n || L("都办完了", "all done", "すべて完了")}</span><span class="r">${ok} / ${all}</span></button>`; };
  function layer() {
    const all = c().has.filter(k => c().later !== k), g = GROUPS().map(([id, t]) => [t, all.filter(k => group(k) === id)]).filter(([, l]) => l.length), rest = c().later ? `<div class="c2z">${L("稍后", "Later", "あとで")}</div><div class="c2i"><button class="c2h" data-a="c2back">${I("clock")}<span class="nm el">${IT[c().later].t()}</span><span class="r">${c().at}</span></button></div>` : "";
    const say = c().off ? `<p class="c2c" role="status">${L("断线了，下面是 3 分钟前的样子。连上会自动对一遍，再让你点。", "Offline. This is how it was 3 minutes ago. It is checked again before you can act.", "オフラインです。3分前の状態を表示中。再接続後に確認してから操作できます。")}${bt(L("模拟连上", "Simulate reconnect", "再接続を試す"), "c2net", "", "q s", "data-demo")}</p>` : c().note ? `<p class="c2c" role="status">${c().note}</p>` : "";
    return `<div role="dialog" aria-label="${L("在办", "Under way", "進行中")}" class="c2">${say}${here()}${S.conv && c().board && g.length ? `<div class="c2z">${L("别处的", "Elsewhere", "ほかの場所")}</div>` : ""}${g.map(([t, l]) => `${S.conv && c().board ? "" : `<div class="c2z">${t}</div>`}${l.map(item).join("")}`).join("")}${rest}${all.length || rest || here() ? "" : `<p class="low c2e">${L("没有在办的，也没有等你的。", "Nothing under way, nothing waiting for you.", "進行中のものも、あなた待ちもありません。")}</p>`}</div>`;
  }
  POPS.c2 = () => ({ at: "#cap", w: 480, c: "c2p", h: layer() });

  /* 圆上的样子：有真正等你的才变橙；对话里也在，数的是等你的，不是这段对话的步数 */
  const foot0 = foot; foot = () => {
    foot0(); if (!on()) return; const n = waits().length, r = live().some(k => group(k) === "run") || (S.conv && c().board), g = live().filter(k => group(k) === "sug").length, s = $("#stt"), t = n ? L(`${n} 件等你`, `${n} need you`, `あなた待ち ${n}件`) : r ? L("在办", "Under way", "進行中") : g ? L(`${g} 条建议`, `${g} ${g > 1 ? "suggestions" : "suggestion"}`, `提案 ${g}件`) : L("没有在办的", "Nothing under way", "進行中なし");
    s.innerHTML = I(n ? "clip" : "clock"); Object.assign(s.dataset, { a: "c2", s: n ? "wait" : r ? "run" : "", cap: t }); s.setAttribute("aria-label", t); s.setAttribute("aria-expanded", S.pop === "at|c2");
  };
  /* 只重画这一层：草稿、选区和下面的页面都不动；展开收起走高度，不闪。等这一下点击走完再换，按下的那个按钮还在原处 */
  const paint = focus => { foot(); queueMicrotask(() => redraw(focus)); };
  const redraw = focus => {
    const p = $("#pop .c2"); if (!p) return; const was = $$(".c2i.open", p).map(x => x.dataset.k), y = $("#pop").scrollTop; p.outerHTML = layer(); $("#pop").scrollTop = y;
    $$("#pop .c2i").forEach(x => { const now = x.classList.contains("open"), b = $(".c2b", x); if (!b || now === was.includes(x.dataset.k) || still()) return; const h = b.firstElementChild.scrollHeight; b.animate([{ height: (now ? 0 : h) + "px", opacity: now ? 0 : 1 }, { height: (now ? h : 0) + "px", opacity: now ? 1 : 0 }], { duration: 220, easing: "cubic-bezier(.2,.8,.2,1)" }); });
    (focus && $(focus, $("#pop")))?.focus({ preventScroll: true });
  };
  const next = () => { c().open = waits()[0] || ""; c().ask = ""; };
  Object.assign(A, {
    c2: () => { const o = S.pop === "at|c2"; S.pop = o ? null : "at|c2"; Object.values(c().got).forEach(g => { g.old = 1; g.undo = ""; }); /* 刚答的留在原处能撤销，关掉再开才归到办完 */ if (!o && !live().includes(c().open)) next(); pops(); foot(); if (!o) $("#pop .c2i.open .c2h, #pop .c2h")?.focus({ preventScroll: true }); },
    c2see: k => { c().open = c().open === k ? "" : k; c().ask = ""; paint(`[data-k="${k}"] .c2h`); },
    c2do: v => { const [k, t, u] = v.split("|"); c().got[k] = { t, undo: u }; next(); paint(c().open ? `[data-k="${c().open}"] .c2h` : ".c2h"); },
    c2un: k => { if (k === "rel") A.relRingBack(); IT[k].undo?.(); delete c().got[k]; c().open = k; paint(`[data-k="${k}"] .c2h`); },
    c2late: k => { c().ask = c().ask === k ? "" : k; paint(c().ask ? ".c2w .bt" : `[data-k="${k}"] .c2h`); },
    c2put: v => { const [k, t] = v.split("|"); c().later = k; c().at = t; next(); paint(".c2h"); },
    c2back: () => { const k = c().later; c().later = null; c().open = k; paint(`[data-k="${k}"] .c2h`); },
    c2more: () => { c().n = Math.min(4, c().n + 1); paint('[data-k="img"] .c2h'); },
    c2net: () => { c().off = false; c().got.dep = { t: L("你在手机上答过了：这次可以", "You answered on your phone: this time", "スマートフォンで回答済み：今回は許可") }; next(); paint(".c2h"); },
    c2board: () => { S.pop = null; pops(); foot(); toast(L("打开这段对话的任务板", "Opens this conversation's task board", "この会話のタスクボードを開きます")); },
    c2talk: v => { const say = $("#say").value; F().c2re = v; S.pop = null; S.side = "c2talk"; all(); $("#say").value = say; foot(); if (v === "re") $("#c2re")?.focus(); },
    c2sent: () => { const t = $("#c2re").value.trim(); if (!t) return; F().c2sent = t; c().got.say = { t: L("回复了小满", "Replied to Xiaoman", "小満さんに返信しました") }; const say = $("#say").value; all(); $("#say").value = say; foot(); }
  });
  /* 回到原话：引用带好，发不发由本人；底下输入框里写了一半的话不动 */
  REG.c2talk = { meta: () => ({ t: L("讨论 · 露台布置", "Discussion · Terrace setup", "ディスカッション · テラス設営"), place: "side", i: "chat" }), render: id => `${hd(id)}<div class="sc c2d"><p><b>${L("阿岩", "Ayan", "アヤン")}</b><small class="low">10:31</small><br>${L("指示牌改成朝东，箭头也要换。", "The sign now faces east, so the arrow changes too.", "案内板は東向きに。矢印も変更が必要です。")}</p><p class="hit"><b>${L("小满", "Xiaoman", "小満")}</b><small class="low">10:42</small><br><span class="b">${L("@你", "@you", "@あなた")}</span> ${L("东门的指示牌今晚能定下来吗？印刷厂 6 点收稿。", "Can we settle the east gate sign tonight? The printer closes at 6.", "東門の案内板、今夜決められますか？印刷所の締切は18時です。")}</p>${F().c2sent ? `<p><b>${L("我", "Me", "自分")}</b><small class="low">${L("刚刚", "now", "たった今")}</small><br>${esc(F().c2sent)}</p>` : ""}${F().c2re === "re" && !F().c2sent ? `<div class="box"><p class="low sm el">${L("回复小满：东门的指示牌今晚能定下来吗？", "Replying to Xiaoman: can we settle the sign tonight?", "小満さんへの返信：案内板、今夜決められますか？")}</p><textarea id="c2re" class="tx" rows="2" aria-label="${L("回复", "Reply", "返信")}"></textarea><div class="fx" style="margin-top:8px"><span class="sp"></span>${bt(L("发出", "Send", "送信"), "c2sent", "", "p s")}</div></div>` : ""}</div>` };

  document.addEventListener("keydown", e => {
    if (!on() || S.pop !== "at|c2" || e.metaKey || e.ctrlKey || e.altKey || e.isComposing || e.target.closest?.("input,textarea,[contenteditable=true]")) return;
    if (/^[1-3]$/.test(e.key)) { const b = $$("#pop .c2i.open .c2a .bt").filter(x => $("kbd", x))[+e.key - 1]; if (b && !b.disabled) { e.preventDefault(); e.stopImmediatePropagation(); b.click(); } return; }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { const h = $$("#pop button.c2h"), n = h.indexOf(document.activeElement.closest?.(".c2i")?.querySelector("button.c2h") || document.activeElement); e.preventDefault(); e.stopImmediatePropagation(); h[(n + (e.key === "ArrowDown" ? 1 : -1) + h.length) % h.length]?.focus(); return; }
    if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); if (c().ask) { const k = c().ask; c().ask = ""; return paint(`[data-k="${k}"] .c2h`); } S.pop = null; pops(); foot(); $("#stt").focus(); }
  }, true);

  /* say：写了一半的话，开关这一层前后都要原样 */
  const go = (has, o = {}, page = {}) => { Object.assign(F(), { c2: { has, got: {}, open: "", later: null, n: 2, ...o }, c2re: "", c2sent: "", cv: "", ask: false, ag: false }); S.msgs = {}; one("doc:guide", page); if (o.max) { S.max = true; } if (o.split) at([[["home", "doc:guide"], "doc:guide"], [["data:signup"]]], { conv: !!page.conv }); if (o.say) $("#say").value = o.say; if (!c().open) next(); if (o.shut) return foot(); S.pop = "at|c2"; pops(); foot(); };
  const half = () => L("志愿者名单里再加上", "Also add to the volunteer list", "ボランティア名簿に追加して");
  batch("121-2", () => ({ n: L("在办圆钮", "Status circle", "進行中の丸"), s: [
    ["circle", L("一起到了", "All at once", "同時に届く"), L("四种内容四种样子，等你的在最前，答完自动换下一件", "Four kinds, four forms. What needs you comes first, then the next one opens", "4種類を別々の形で表示。あなた待ちが先頭"), () => go(["send", "say", "img", "two"])],
    ["circle-split", L("分屏", "Split", "分割表示"), L("同一个位置，同样的内容", "Same place, same content", "同じ位置・同じ内容"), () => go(["send", "say", "img", "two"], { split: 1 })],
    ["circle-ask", L("批准", "Approval", "承認"), L("谁要在哪做什么、动到哪、管多久；放行整个项目的写明在哪撤", "Who, what, where and for how long, and where to undo it", "誰が何をどこで、有効範囲と取り消し場所"), () => go(["dep", "send"])],
    ["circle-say", L("有人找我", "Someone asked", "質問が届く"), L("看到原话；点「回复」带着引用过去，底下写了一半的话还在", "The actual words. Reply takes the quote along and keeps your draft", "原文を表示。返信は引用付き、下書きは保持"), () => go(["say", "img"], { say: half() })],
    ["circle-run", L("在做的", "Under way", "作成中"), L("看得到成果在长出来；画好了就能打开", "Watch it take shape, open it when ready", "できあがりを確認、完成後に開く"), () => go(["img"], { open: "img" })],
    ["circle-two", L("助理的建议", "A suggestion", "提案"), L("单独一栏，在等你下面，写明依据；不算等你，圆不变橙", "In a group of its own under Needs you, with its reason. Not counted, so the circle stays calm", "「あなた待ち」の下に独立した欄。理由付きで、件数には含めない"), () => go(["two"], { open: "two" })],
    ["circle-conv", L("在对话里", "In a conversation", "会話の中"), L("先说这段对话办到哪，再说别处等你的；两处各数各的", "This conversation first, then what waits elsewhere", "この会話の進み具合、その下にほかの場所"), () => go(["send", "say"], { board: 1 }, { conv: 1 })],
    ["circle-max", L("对话放大", "Conversation enlarged", "会話を拡大"), L("放大了也在同一个圆里", "Still the same circle", "拡大しても同じ丸"), () => go(["send"], { board: 1, max: 1 }, { conv: 1 })],
    ["circle-chat", L("只是聊聊", "Just chatting", "雑談だけ"), L("这段对话没有任务，别处等你的照样找得到", "No task here, yet what waits elsewhere is still found", "タスクがなくても、ほかの待ちは見つかる"), () => go(["say"], {}, { conv: 1 })],
    ["circle-later", L("稍后", "Later", "あとで"), L("在原处选什么时候再提；到时按最新状态回来", "Pick when, right there. It returns as it then stands", "その場で時間を選択。最新の状態で戻る"), () => go(["send", "dep"], { later: "send", at: L("今晚", "Tonight", "今夜") })],
    ["circle-know", L("不知道成没成", "Outcome unknown", "結果不明"), L("只给核对，不给再来一次", "Only a check, never a blind retry", "確認だけ。再実行は出さない"), () => go(["pr"])],
    ["circle-off", L("断线", "Offline", "オフライン"), L("能看不能点；连上先对一遍，别处答过的直接收起", "Readable, not pressable. Checked again on reconnect", "閲覧のみ。再接続後に再確認"), () => go(["dep", "send"], { off: 1 })],
    ["circle-gone", L("插件停用了", "Plugin turned off", "プラグイン停止"), L("它的内容立刻撤下，不留旧内容", "Its content leaves at once, nothing stale stays", "内容はすぐに消え、古い表示は残らない"), () => go(["say"], { note: L("「图片」停用了，它在做的已撤下。", "Images was turned off. Its work was removed.", "「画像」を停止したため、表示を外しました。") })],
    ["circle-bare", L("只有名字", "Name only", "名前だけ"), L("插件没写怎么显示，也有名字、状态和打开", "A plugin that declares little still gets a name, a state and Open", "表示宣言がなくても名前・状態・開くは表示"), () => go(["bare"], { open: "bare" })],
    ["circle-none", L("没有", "Nothing", "なし"), L("一句话说清", "One plain line", "一文で伝える"), () => go([])]
  ] }));
}
