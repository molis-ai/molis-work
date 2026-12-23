/* 123-5 · AI 写的内容标明出处。方案见 specs/content-origins/spec.md。已确认的 123-1「出处」一屏不改，这里补它没画的交互和三处待定。
   内存样例，每次进一屏重新开始。没有真的读写、调模型或导出。 */
(() => {
  const DOC = "ogdoc", SLIDES = "ogslides", TODO = "ogtodo", REFS = "ogrefs";
  let s = null, seq = 0;
  const active = () => s && s.bat === S.bat;
  const button = (v, t, c = "s", x = "") => bt(t, "og", v, c, x);
  const say = t => `<p class="low sm ogline">${t}</p>`;
  const ver = n => L(`第 ${n} 版`, `Version ${n}`, `第 ${n} 版`);
  const T = {
    mark: () => L("AI 起草 · 可编辑", "AI draft · editable", "AI 下書き・編集可"),
    see: () => L("查看出处", "View sources", "出典を見る"),
    saved: () => L("已保存", "Saved", "保存済み"), saving: () => L("正在保存…", "Saving…", "保存中…"),
    undo: () => L("撤销", "Undo", "元に戻す")
  };

  const css = document.createElement("style");
  css.textContent = `
    .og{overflow-wrap:anywhere;letter-spacing:normal}
    .og .ogline{margin:10px 0;line-height:1.65}
    .ogp{position:relative}
    .ogp [contenteditable]{white-space:pre-wrap;min-height:1.6em;outline:none;border-radius:4px}
    .ogp [contenteditable]:focus-visible{outline:2px solid color-mix(in srgb,var(--accent) 45%,transparent);outline-offset:5px}
    .ogm{position:absolute;left:-22px;top:.35em;bottom:.35em;width:16px;padding:0;border:0;background:none;cursor:pointer;opacity:0;pointer-events:none;transition:opacity .28s}
    .ogm::after{content:"";position:absolute;left:7px;top:0;bottom:0;width:2px;border-radius:2px;background:color-mix(in srgb,var(--accent) 42%,var(--edge));transform-origin:top;transform:scaleY(0);transition:transform .32s cubic-bezier(.2,.8,.2,1),width .12s,left .12s,background .12s}
    .ogp.ai>.ogm{opacity:1;pointer-events:auto}.ogp.ai>.ogm::after{transform:none}
    .ogp.ai>.ogm:hover::after,.ogp.on>.ogm::after{width:4px;left:6px;background:var(--accent)}
    .ogt{height:0;opacity:0;overflow:hidden;transition:height .28s cubic-bezier(.2,.8,.2,1),opacity .2s;line-height:24px}
    .ogp.ai.oglead>.ogt{height:26px;opacity:1}
    .ogt button{display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 7px;margin-left:-7px;border-radius:7px;font-size:12px;color:var(--accent);background:none;border:0;cursor:pointer}
    .ogt button:hover{background:var(--acs)}.ogt svg.i{width:13px;height:13px}
    .ogp:not(.ai)>.ogt,.ogp:not(.oglead)>.ogt{visibility:hidden}
    .ogp.on:not(.ai)::before{content:"";position:absolute;left:-15px;top:.35em;bottom:.35em;width:2px;border-radius:2px;background:var(--edge)}
    .ogp.fresh{animation:ogin .5s cubic-bezier(.2,.8,.2,1)}
    @keyframes ogin{from{opacity:0;transform:translateY(6px)}}
    .ogq{border-left:3px solid var(--edge);padding-left:14px;color:var(--soft)}
    .ogq small{display:block;margin-top:2px;font-size:12.5px;color:var(--low)}
    .ogq small button{color:inherit;text-decoration:underline;text-underline-offset:3px;background:none;border:0;padding:0;font:inherit;cursor:pointer}
    .ogbar{display:flex;align-items:center;gap:8px;min-height:44px;padding:6px 14px;font-size:13px;color:var(--low);flex-wrap:wrap}
    .ogtry{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:26px 0 8px}
    .ogtry .bt{height:auto;min-height:30px;white-space:normal;text-align:left;line-height:1.4;padding-block:4px}
    .ogpick{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:4px 0 22px;padding:12px 14px;border-radius:12px;background:var(--mist);font-size:13.5px}
    .ogpick .seg{flex-wrap:wrap;max-width:100%;height:auto}.ogpick .seg button{white-space:normal;height:auto;min-height:30px;max-width:100%;line-height:1.4;padding-block:4px;text-align:left}.ogpick p{flex:1 1 100%;margin:0;color:var(--low);font-size:13px;line-height:1.6}
    .ogside blockquote{margin:0 0 14px;padding:8px 12px;border-radius:9px;background:var(--mist);font-size:13px;line-height:1.65;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
    .ogside .gh{margin-top:18px}
    .ogwho{display:flex;align-items:center;gap:9px;font-size:13.5px;line-height:1.5}.ogwho .low{font-size:12.5px;display:block}
    .ogs{border-top:1px solid var(--rule);padding:10px 0}
    .ogs:first-of-type{border-top:0}
    .ogs summary{display:flex;align-items:center;gap:8px;cursor:pointer;list-style:none;font-size:13.5px;min-height:28px}
    .ogs summary::-webkit-details-marker{display:none}
    .ogs summary .nm{flex:1;min-width:0}.ogs summary small{color:var(--low);font-size:12px;white-space:nowrap}
    .ogs summary svg.i{width:15px;height:15px;color:var(--low);flex:none}
    .ogs .ex{margin:8px 0 4px;padding-left:23px;font-size:13px;line-height:1.7;color:var(--soft)}
    .ogs .ex .bt{margin-top:8px}
    .ogs .gone{font-size:12.5px;color:var(--low);padding-left:23px;line-height:1.6}
    .ogdeck{display:flex;gap:8px;margin-bottom:16px;flex-wrap:wrap}
    .ogth{position:relative;width:104px;height:64px;border-radius:9px;background:var(--mist);border:0;box-shadow:0 0 0 1px var(--rule);font-size:11.5px;text-align:left;padding:8px 9px;cursor:pointer;color:var(--soft);line-height:1.35;overflow:hidden}
    .ogth[aria-current=true]{box-shadow:0 0 0 2px var(--accent)}
    .ogth.ai::before{content:"";position:absolute;left:0;top:10px;bottom:10px;width:3px;border-radius:0 3px 3px 0;background:var(--accent);opacity:.6}
    .ogvis{border-radius:14px;background:var(--mist);padding:28px 30px;min-height:250px;display:flex;flex-direction:column;gap:12px}
    .ogvis h2{font-size:23px;line-height:1.4;margin:0}.ogvis ul{margin:0;padding-left:20px;line-height:1.9}
    .ogbars{display:flex;gap:7%;align-items:flex-end;height:128px;margin-top:auto}
    .ogbars div{flex:1;text-align:center;font-size:12px}.ogbars i{display:block;border-radius:6px 6px 0 0;background:var(--accent);opacity:.75;transition:height .45s cubic-bezier(.2,.8,.2,1)}
    .ogcand{margin:6px 0 20px;padding:14px 16px;border-radius:13px;background:var(--float);box-shadow:var(--pop);font-size:14.5px;line-height:1.75}
    .ogcand .fx{margin-top:12px;gap:8px}
    .ogapp{margin-top:34px;padding-top:18px;border-top:1px solid var(--rule)}.ogapp h3{font-size:15px;margin:18px 0 4px}.ogapp p{font-size:14.5px}
    .ogpaper{background:#fff;color:#1b1c1f;border-radius:4px;box-shadow:0 0 0 1px rgb(0 0 0/.12);padding:26px 28px;font-size:12.5px;line-height:1.8;max-height:46vh;overflow:auto}
    .ogpaper h3{font-size:17px;margin:0 0 8px}.ogpaper h4{font-size:13px;margin:14px 0 2px}.ogpaper .x{color:#666}
    .phone .og :is(.bt,.seg button,summary){min-height:44px}
    .phone .ogp.ai.oglead>.ogt{height:36px}.phone .ogt button{height:36px}
    .phone .ogm{width:19px;left:-19px}.phone .ogm::after{left:9px}.phone .ogp.on>.ogm::after{left:8px}
    @media (prefers-reduced-motion:reduce){.og *,.ogp,.ogm::after{transition:none!important;animation:none!important}}
  `;
  document.head.append(css);

  /* 资料。given：交给它的；read：对话里读过；used：取数；quoted：原话。other：来自别的空间。 */
  const LIB = () => ({
    venue: { i: "mail", n: L("场地通知", "Venue notice", "会場のお知らせ"), v: 2, x: L("沿河步道本周临时封闭，观众请走东门。东门 18:30 开放。", "The river path is closed this week. Please use the east gate, open from 18:30.", "今週は遊歩道が通行止めです。東門（18時30分開場）をご利用ください。") },
    roster: { i: "table", n: L("志愿者值班表", "Volunteer roster", "ボランティア当番表"), v: 1, x: L("志愿者 18:00 在东门集合。", "Volunteers meet at the east gate at 18:00.", "ボランティアは18時に東門に集合します。") },
    signup: { i: "table", n: L("报名表", "Signups", "申込表"), v: 3, x: L("夜场 96 人报名，其余三场共 110 人。", "96 for the night show, 110 across the other three.", "夜の回は96名、ほか3回で計110名。") },
    lease: { i: "doc", n: L("场地合同", "Venue contract", "会場契約書"), v: 1, x: L("如遇降雨，甲方应提供室内放映厅，不另收费。", "In case of rain, the venue shall provide the indoor hall at no extra charge.", "雨天の場合、会場側は屋内ホールを追加料金なしで提供する。") },
    diary: { i: "note", n: L("我的行程笔记", "My schedule notes", "自分の予定メモ"), v: 5, other: true, x: L("周六下午要先去接设备。", "Pick up the equipment on Saturday afternoon.", "土曜の午後は先に機材を受け取る。") }
  });
  const text = {
    path: () => L("本周六在河岸露台放映。沿河步道临时封闭，请给路上多留十分钟。", "The screening is on the riverside terrace this Saturday. The river path is closed, so allow ten extra minutes.", "土曜日は川辺のテラスで上映します。遊歩道が通行止めのため、10分早めにお越しください。"),
    gate: () => L("东门 18:30 开放，放映 19:00 开始。志愿者会在门口指路。", "The east gate opens at 18:30 and the film starts at 19:00. Volunteers will point the way.", "東門は18時30分に開き、上映は19時からです。入口でボランティアが案内します。"),
    mine: () => L("停车场位子不多，能坐地铁就别开车。", "Parking is tight. Take the metro if you can.", "駐車場は少ないので、できれば地下鉄で。"),
    mine2: () => L("停车位有限，建议乘坐地铁前往，出站后步行约八分钟。", "Parking is limited. We suggest the metro, about eight minutes on foot from the station.", "駐車場には限りがあります。地下鉄のご利用をおすすめします。駅から徒歩約8分です。"),
    rain: () => L("如果下雨，改到东门旁的放映厅，座位不变。", "If it rains, we move to the hall by the east gate. Seats stay the same.", "雨天時は東門横のホールで上映します。座席はそのままです。")
  };
  const para = (t, o = {}) => ({ id: ++seq, t, ...o });
  const ai = (t, src, o = {}) => para(t, { ai: true, by: 0, at: "14:20", src, ...o });

  const parts = () => s.paras, part = id => s.paras.find(p => p.id === +id);
  const marked = p => p && p.ai && !p.edited;
  /* 相连的几段共用一个标签，不必每段都写一遍。 */
  const flags = i => { const p = parts()[i], q = parts()[i - 1]; return `${marked(p) ? "ai" : ""} ${marked(p) && !(marked(q) && !p.h) ? "oglead" : ""} ${isUp(REFS) && s.ref === p.id ? "on" : ""} ${p.fresh ? "fresh" : ""}`; };
  const paint = () => parts().forEach((p, i) => { const el = $(`[data-og="${p.id}"]`); if (el) el.className = "ogp " + flags(i); });

  function block(p, i) {
    const head = p.h ? `<h2>${p.h()}</h2>` : "";
    if (p.quote) return `${head}<div class="ogp ${flags(i)}" data-og="${p.id}"><div class="ogq"><p style="margin:0">「${esc(p.t)}」</p><small>${L("引自", "Quoted from", "引用元")} <button data-a="og" data-v="see-${p.id}">${LIB()[p.src[0][1]].n}</button></small></div></div>`;
    return `${head}<div class="ogp ${flags(i)}" data-og="${p.id}">
      <div class="ogt"><button data-a="og" data-v="see-${p.id}">${I("spark")}${T.mark()}</button></div>
      <button class="ogm" data-a="og" data-v="see-${p.id}" aria-label="${T.see()}" title="${T.see()}"></button>
      <p contenteditable="plaintext-only" role="textbox" aria-multiline="true" aria-label="${L("正文", "Text", "本文")}" data-ogt="${p.id}">${esc(p.t)}</p></div>`;
  }
  const bar = () => `<div class="ogbar og">${s.title()}<span role="status" data-ogs>${T.saved()}</span><span class="sp"></span></div>`;
  const choice = (key, opts, why) => `<div class="ogpick"><b>${L("待你定", "Your call", "要確認")}</b><span class="seg">${opts.map(([v, t]) => `<button data-a="og" data-v="set-${key}-${v}" aria-pressed="${s[key] === v}">${t}</button>`).join("")}</span><p>${why}</p></div>`;
  const demo = list => `<div class="ogtry">${list.map(([v, t]) => button(v, t, "s", "data-demo")).join("")}</div>`;

  function docView() {
    const m = s.mode;
    const top = m === "appendix" ? choice("appendix", [["side", L("放进右栏（建议）", "In the side panel (suggested)", "右の欄へ（提案）")], ["end", L("附在正文末尾（现在）", "At the end of the text (today)", "本文の末尾（現状）")]],
      s.appendix === "side" ? L("正文只有写好的稿子。材料原文在右栏逐份展开，但只在生成它的这台设备上看得到。", "The document holds only the draft. Materials open one by one in the side panel, on this device only.", "本文は原稿だけです。資料の原文は右の欄で開けますが、生成したこの端末でのみ見られます。") :
        L("所用材料全文接在稿子后面，导出 Word 也会带上。", "The full materials follow the draft and go into Word too.", "使った資料の全文が原稿の後に続き、Word にも出力されます。"))
      : m === "rewrite" ? choice("rewrite", [["none", L("替换的不标（建议）", "No mark on a replacement (suggested)", "置換は印なし（提案）")], ["mark", L("也标上", "Mark it too", "印を付ける")]],
        L("差别只在「替换原文」这一下。「插到下面」是 AI 新写的整段，两种都会标。", "They differ only for “Replace”. “Insert below” adds a paragraph AI wrote and is marked either way.", "違いは「置き換える」だけです。「下に挿入」は AI が書いた段落なので、どちらでも印が付きます。")) : "";
    const list = parts().map((p, i) => block(p, i) + (s.cand === p.id ? candidate() : "")).join("");
    const tries = m === "doc" ? demo([
      ["rewriteMine", L("让助理改你写的那段", "Ask the Assistant to rewrite your paragraph", "自分の段落を助手に直してもらう")],
      ["quote", L("让助理引用一句合同", "Ask it to quote the contract", "契約書の一文を引用してもらう")],
      ["addNote", L("给第一段加条评论", "Comment on the first paragraph", "最初の段落にコメント")]
    ]) : m === "appendix" ? `<div class="ogtry">${button("word", I("share") + L("预览导出的 Word", "Preview the Word file", "Word をプレビュー"))}</div>` : m === "rewrite" ? demo([["again", L("重来一遍", "Start over", "最初から")]]) : "";
    return `${bar()}<div class="sc og">${top}<article class="doc"><h1>${s.title()}</h1>${list}
      ${m === "appendix" && s.appendix === "end" ? appendix() : ""}</article>
      ${m === "rewrite" ? "" : `<div class="ogtry" style="margin-top:20px">${button("see-main", I("branch") + T.see(), "s q")}</div>`}${tries}</div>`;
  }
  const candidate = () => `<div class="ogcand" role="group" aria-label="${L("改写候选", "Suggested rewrite", "書き換え案")}">${esc(text.mine2())}
    <div class="fx wrap">${button("replace", L("替换原文", "Replace", "置き換える"), "s p")}${button("below", L("插到下面", "Insert below", "下に挿入"))}${button("nocand", L("不用", "Dismiss", "使わない"), "s q")}</div></div>`;
  const appendix = () => `<section class="ogapp"><h2>${L("采用材料与原始边界", "Materials used", "使用した資料")}</h2>${["venue", "roster", "signup"].map((k, i) => {
    const m = LIB()[k]; return `<h3>${L("材料", "Material", "資料")} ${i + 1}：${m.n}</h3><p class="low sm">${ver(m.v)}</p><p>${m.x}</p>`; }).join("")}</section>`;
  DLG.ogword = () => `<div class="og"><h2>${L("导出的 Word 里有什么", "What the Word file holds", "Word に含まれる内容")}</h2>
    ${say(s.appendix === "side" ? L("只有正文，没有标记，也没有来源。", "Text only. No marks and no sources.", "本文だけです。印も出典も含みません。") : L("没有标记，但材料全文会跟着出去。", "No marks, but the full materials go with it.", "印はありませんが、資料の全文が付いていきます。"))}
    <div class="ogpaper"><h3>${s.title()}</h3>${parts().map(p => (p.h ? `<h4>${p.h()}</h4>` : "") + `<div>${esc(p.t)}</div>`).join("")}
    ${s.appendix === "end" ? `<h4>${L("采用材料与原始边界", "Materials used", "使用した資料")}</h4>${["venue", "roster", "signup"].map(k => `<div class="x">${LIB()[k].n} · ${LIB()[k].x}</div>`).join("")}` : ""}</div>
    <div class="fx" style="margin-top:16px"><span class="sp"></span>${button("closeDlg", L("关闭", "Close", "閉じる"), "s p")}</div></div>`;

  /* 演示：一页一个标记，图表的数据另算。 */
  function slidesView() {
    const p = part(s.cur), i = parts().indexOf(p), data = s.fresh ? [31, 56, 119, 35] : [31, 56, 96, 23], names = [L("午后", "Matinee", "昼"), L("黄昏", "Dusk", "夕方"), L("夜场", "Night", "夜"), L("加映", "Late", "追加")];
    return `${bar()}<div class="sc og"><div class="ogdeck">${parts().map((x, n) => `<button class="ogth ${marked(x) ? "ai" : ""}" data-a="og" data-v="page-${x.id}" aria-current="${x.id === p.id}">${n + 1}　${esc(x.title)}</button>`).join("")}</div>
      <div class="ogp ${marked(p) ? "ai oglead" : ""} ${isUp(REFS) && s.ref === p.id ? "on" : ""}" data-og="${p.id}">
        <div class="ogt"><button data-a="og" data-v="see-${p.id}">${I("spark")}${T.mark()}</button></div>
        <button class="ogm" data-a="og" data-v="see-${p.id}" aria-label="${T.see()}" title="${T.see()}"></button>
        <section class="ogvis"><h2 contenteditable="plaintext-only" role="textbox" aria-label="${L("标题", "Title", "タイトル")}" data-ogt="${p.id}">${esc(p.title)}</h2>
          ${p.chart ? `<span class="low sm">${L("人数", "People", "人数")} · ${data.reduce((a, b) => a + b)}</span><div class="ogbars">${data.map((n, k) => `<div>${n}<i style="height:${n * .75}px"></i>${names[k]}</div>`).join("")}</div>` : `<ul>${p.t.split("\n").map(t => `<li>${esc(t)}</li>`).join("")}</ul>`}</section></div>
      <div class="ogtry">${button("see-" + p.id, I("branch") + T.see(), "s q")}${p.chart ? button("refresh", L("刷新最新数据", "Refresh figures", "最新データに更新"), "s", s.fresh ? "disabled" : "") : ""}${button("delPage", L("删掉这一页", "Delete this slide", "このスライドを削除"), "s q", parts().length < 2 ? "disabled" : "")}</div>
      ${say(p.chart ? L("刷新图表不算改过，标记还在。改标题才会撤。", "Refreshing the chart is not an edit, so the mark stays. Changing the title removes it.", "グラフの更新は編集に数えません。タイトルを変えると印が消えます。") : L("一页一个标记。改一个字试试，或删掉再撤销。", "One mark per slide. Change a word, or delete it and undo.", "印は1枚に1つ。文字を変えるか、削除して元に戻してみてください。"))}</div>`;
  }

  /* 待办：整条一个标记，只在详情里。 */
  function todoView() {
    const p = part(s.cur);
    return `${bar()}<div class="sc og"><div style="margin:6px 0 20px">${`<span class="seg">${parts().map(x => `<button data-a="og" data-v="page-${x.id}" aria-pressed="${x.id === p.id}">${x.tab()}</button>`).join("")}</span>`}</div>
      <div class="ogp ${marked(p) ? "ai oglead" : ""} ${isUp(REFS) && s.ref === p.id ? "on" : ""}" data-og="${p.id}">
        <div class="ogt"><button data-a="og" data-v="see-${p.id}">${I("spark")}${T.mark()}</button></div>
        <button class="ogm" data-a="og" data-v="see-${p.id}" aria-label="${T.see()}" title="${T.see()}"></button>
        <h1 class="pg" style="margin:0 0 10px" contenteditable="plaintext-only" role="textbox" aria-label="${L("标题", "Title", "タイトル")}" data-ogt="${p.id}">${esc(p.title)}</h1>
        <p style="margin:0;line-height:1.8" contenteditable="plaintext-only" role="textbox" aria-label="${L("备注", "Notes", "メモ")}" data-ogt="${p.id}">${esc(p.t)}</p></div>
      <div class="ogtry" style="margin-top:22px">${button("due", I("cal") + (p.due ? L("周五", "Friday", "金曜日") : L("周六", "Saturday", "土曜日")))}${button("star", p.star ? L("已标重要", "Important", "重要") : L("标为重要", "Mark important", "重要にする"), "s", `aria-pressed="${!!p.star}"`)}${button("see-" + p.id, I("branch") + T.see(), "s q")}</div>
      ${say(p.ai ? L("改日期、标重要都不动标记。改标题或备注才撤。", "Changing the date or importance keeps the mark. Editing the title or notes removes it.", "日付や重要の変更では印は残ります。タイトルかメモを直すと消えます。") : L("这条是你写的，只是并进了一封邮件，所以没有标记；出处里能看到那封邮件。", "You wrote this one. A mail was merged into it, so there is no mark, and the mail is listed as a source.", "これは自分で書いたもの。メールを1通まとめただけなので印はなく、出典にそのメールがあります。"))}</div>`;
  }

  /* 出处栏：由工作台画，三个插件共用。 */
  const KINDS = () => ({
    given: [L("依据", "Based on", "根拠"), ""],
    read: [L("起草前读过", "Read before drafting", "下書き前に読んだもの"), L("读过，不一定都用上了", "Read, not necessarily used", "読んだもので、すべて使ったとは限りません")],
    used: [L("数据来自", "Figures from", "データ元"), ""], quoted: [L("引自", "Quoted from", "引用元"), ""], merged: [L("并入的来源", "Merged in", "まとめた元"), ""]
  });
  function source([kind, key]) {
    const m = LIB()[key], gone = s.gone && key === "venue", seen = !gone || s.excerpt !== "drop";
    return `<details class="ogs" ${gone ? "open" : ""}><summary>${I(m.i)}<span class="nm">${m.n}</span><small>${kind === "used" && s.fresh ? ver(4) : ver(m.v)}</small></summary>
      ${gone ? `<div class="gone">${L("原件已不在或打不开。下面是起草时的内容。", "The original is gone or can’t be opened. This is what it said at the time.", "元の資料はないか、開けません。以下は下書き時の内容です。").split(/(?<=[。.]) ?/)[0]}${seen ? "" : `<br>${L("只留下标题和版本，核对不了原文。", "Only the title and version are kept, so the text can’t be checked.", "タイトルと版だけが残り、原文は確認できません。")}`}</div>` : ""}
      ${seen ? `<div class="ex">${m.x}${m.other ? `<div class="low sm" style="margin-top:6px">${L("来自你的个人空间，只有你在这台设备上看得到。", "From your personal space. Only you can see this, on this device.", "個人スペースの資料です。この端末であなただけに表示されます。")}</div>` : ""}
        ${gone ? "" : `<div>${button("openSrc", I("doc") + L("打开原件", "Open original", "元の資料を開く"))}</div>`}</div>` : ""}</details>`;
  }
  function refsPanel(id) {
    const p = part(s.ref), st = s.sample;
    const foot = s.mode === "excerpt" ? "" : `<div class="ogtry"><label class="d123pick" data-demo>${L("模拟", "Sample", "サンプル")}<select data-ogsample>${[["ok", L("正常", "Ready", "通常")], ["loading", L("读取中", "Loading", "読込中")], ["error", L("读取失败", "Read error", "読込失敗")], ["gone", L("原件已删", "Original deleted", "元が削除済み")], ["none", L("没有记下来源", "No source recorded", "記録なし")]].map(([v, t]) => `<option value="${v}" ${st === v ? "selected" : ""}>${t}</option>`).join("")}</select></label></div>`;
    let body;
    if (!p) body = say(L("这一段已经删掉了。", "This paragraph was deleted.", "この段落は削除されました。"));
    else if (st === "loading") body = `<p role="status" aria-busy="true" class="low sm">${L("正在读取出处…", "Loading sources…", "出典を読み込んでいます…")}</p>`;
    else if (st === "error") body = `<p role="alert" class="sm">${L("暂时读不到出处，正文不受影响。", "Sources can’t be loaded right now. The text is unaffected.", "出典を読み込めません。本文に影響はありません。")}</p>${button("retry", L("重新读取", "Try again", "再読み込み"))}`;
    else {
      const names = [[0, L("助理起草", "Drafted by the Assistant", "助手の下書き")], [1, L("你写的", "Written by you", "あなたが書いたもの")]];
      const line = p.ai ? L("今天", "Today", "今日") + " " + p.at + (p.edited ? " · " + L("你后来改过，标记已撤", "You edited it since, so the mark is gone", "その後あなたが編集し、印は消えました") : "") : p.quote ? L("助理照原文引用，不算起草", "Quoted word for word, not drafted", "原文どおりの引用で、下書きではありません") : L("没有 AI 起草的内容", "No AI-drafted text here", "AI の下書きはありません");
      const src = st === "none" ? [] : p.src || [];
      body = `<blockquote>${esc(p.title ? p.title + (p.t && !p.chart ? " · " + p.t.replace(/\n/g, " · ") : "") : p.t)}</blockquote>
        <div class="ogwho">${p.ai || p.quote ? who(0) : I("me")}<span>${p.ai ? names[0][1] : p.quote ? L("引用", "Quote", "引用") : names[1][1]}<span class="low">${line}</span></span></div>
        ${Object.entries(KINDS()).map(([k, [t, note]]) => { const own = src.filter(x => x[0] === k); return own.length ? `${gh(t)}${note ? `<p class="low xs" style="margin:-2px 0 4px">${note}</p>` : ""}${own.map(source).join("")}` : ""; }).join("")}
        ${src.length ? "" : p.ai ? `${gh(L("来源", "Sources", "出典"))}<p class="low sm">${L("没有记下来源。", "No source was recorded.", "出典の記録はありません。")}</p>` : ""}`;
    }
    const pick = s.mode === "excerpt" ? choice("excerpt", [["keep", L("留着摘录（建议）", "Keep the excerpt (suggested)", "抜粋を残す（提案）")], ["drop", L("只留标题和版本", "Title and version only", "タイトルと版だけ")]], L("「场地通知」的原件已经删了。", "The original venue notice was deleted.", "「会場のお知らせ」は削除済みです。")) : "";
    return `${hd(id)}<div class="sc og ogside">${pick}${body}${foot}</div>`;
  }

  REG[DOC] = { meta: () => ({ t: s ? s.title() : "", i: "doc", wide: 680 }), render: docView };
  REG[SLIDES] = { meta: () => ({ t: s ? s.title() : "", i: "slides", wide: 680 }), render: slidesView };
  REG[TODO] = { meta: () => ({ t: L("待办", "To-do", "タスク"), i: "todo", wide: 680 }), render: todoView };
  REG[REFS] = { meta: () => ({ t: L("出处", "Sources", "出典"), place: "side" }), render: refsPanel };

  let timer;
  function saving() {
    const el = $("[data-ogs]"); if (!el) return;
    el.textContent = T.saving(); clearTimeout(timer);
    timer = setTimeout(() => { const x = $("[data-ogs]"); if (x) x.textContent = T.saved(); }, 420);
  }
  const redraw = () => { draw(); parts().forEach(p => { delete p.fresh; }); };
  const flash = (t, undo) => toast(t, undo && (() => { undo(); redraw(); }), T.undo());
  /* 页末的「查看出处」跟着最近点过的那一段。 */
  document.addEventListener("focusin", e => { if (active() && e.target.dataset?.ogt) s.main = +e.target.dataset.ogt; });
  const see = id => { s.ref = +id; S.side = REFS; redraw(); };

  document.addEventListener("input", e => {
    const el = e.target;
    if (!active() || !el.dataset || !el.dataset.ogt) return;
    const p = part(el.dataset.ogt); if (!p) return;
    const heading = p.title !== undefined && /^H/.test(el.tagName), now = el.innerText.replace(/\n$/, "");
    if (now === (heading ? p.title : p.t)) return;
    if (heading) p.title = now; else p.t = now;
    if (p.ai) p.edited = true;
    saving();
    if (s.mode === "slides" || s.mode === "todo") { el.closest(".ogp").classList.remove("ai", "oglead"); const th = $(".ogth[aria-current=true]"); if (th) { th.classList.remove("ai"); th.textContent = parts().indexOf(p) + 1 + "\u3000" + p.title; } } else paint();
    if (isUp(REFS)) floats(true);
  });
  document.addEventListener("change", e => {
    if (!active() || !e.target.matches?.("[data-ogsample]")) return;
    s.sample = e.target.value; s.gone = s.sample === "gone"; floats(true); $("[data-ogsample]")?.focus();
  });
  document.addEventListener("keydown", e => {
    if (!active() || e.isComposing || e.keyCode === 229) return;
    const el = e.target;
    if (el.dataset?.ogt && e.key === "Enter" && !e.shiftKey) {
      e.preventDefault(); e.stopImmediatePropagation();
      if (!["doc", "appendix", "rewrite"].includes(s.mode)) return el.blur();
      /* 拆开的后半段沿用前半段的出处；两半文字都变了，标记撤掉。 */
      const p = part(el.dataset.ogt), r = getSelection().getRangeAt(0).cloneRange(); r.selectNodeContents(el); r.setEnd(getSelection().focusNode, getSelection().focusOffset);
      const at = r.toString().length, rest = p.t.slice(at);
      if (!p.t.slice(0, at).trim() || !rest.trim()) return;
      const next = para(rest.trimStart(), { ai: p.ai, by: p.by, at: p.at, src: p.src, edited: p.ai });
      p.t = p.t.slice(0, at).trimEnd(); if (p.ai) p.edited = true;
      parts().splice(parts().indexOf(p) + 1, 0, next); redraw(); saving();
      $(`[data-ogt="${next.id}"]`)?.focus();
      if (p.ai) flash(L("拆成两段，两段都还能查出处。", "Split in two. Both keep their sources.", "2つに分けました。どちらも出典を確認できます。"));
    }
  }, true);

  A.og = v => {
    if (!active()) return;
    const [op, a, b] = v.split("-");
    if (op === "see") return see(a === "main" ? s.main : a);
    if (op === "set") { s[a] = b; if (a === "rewrite") reset("rewrite", { rewrite: b })(); return redraw(); }
    if (op === "page") { s.cur = +a; if (isUp(REFS)) s.ref = s.cur; return redraw(); }
    switch (v) {
      case "rewriteMine": {
        const p = parts().find(x => x.mine); if (!p) return flash(L("那段已经改过了，先撤销。", "Already rewritten. Undo first.", "書き換え済みです。先に元に戻してください。"));
        const was = { ...p };
        Object.assign(p, { t: text.mine2(), ai: true, edited: false, by: 0, at: "14:32", src: [["read", "venue"]], mine: false, fresh: true });
        redraw();
        return flash(L("助理改了你写的那段。", "The Assistant rewrote your paragraph.", "助手があなたの段落を書き換えました。"), () => { ["ai", "edited", "by", "at", "src"].forEach(k => { delete p[k]; }); Object.assign(p, was, { fresh: true }); });
      }
      case "quote": {
        if (parts().some(p => p.quote)) return see(parts().find(p => p.quote).id);
        const q = para(LIB().lease.x, { quote: true, src: [["quoted", "lease"]], fresh: true });
        parts().push(q); redraw();
        $(`[data-og="${q.id}"]`)?.scrollIntoView({ block: "center", behavior: still() ? "auto" : "smooth" });
        return flash(L("引用的是原话，所以没有「AI 起草」。", "These are the contract’s own words, so there is no AI mark.", "契約書の原文なので「AI 下書き」は付きません。"), () => { s.paras = parts().filter(p => p !== q); });
      }
      case "addNote": return flash(L("评论加上了。正文没变，标记还在。", "Comment added. The text is unchanged, so the mark stays.", "コメントを追加しました。本文は同じなので印は残ります。"));
      case "replace": {
        const p = part(s.cand); p.t = text.mine2(); p.fresh = true; s.cand = null;
        if (s.rewrite === "mark") Object.assign(p, { ai: true, at: "14:40", src: [] });
        return redraw();
      }
      case "below": { const p = part(s.cand); parts().splice(parts().indexOf(p) + 1, 0, ai(text.mine2(), [], { at: "14:40", fresh: true })); s.cand = null; return redraw(); }
      case "nocand": s.cand = null; return redraw();
      case "again": reset("rewrite", { rewrite: s.rewrite })(); return;
      case "refresh": s.fresh = true; redraw(); return flash(L("图表换成最新人数，标记没动。", "Chart refreshed. The mark is unchanged.", "グラフを更新しました。印はそのままです。"));
      case "delPage": {
        const p = part(s.cur), at = parts().indexOf(p); parts().splice(at, 1); s.cur = parts()[Math.min(at, parts().length - 1)].id; if (isUp(REFS)) s.ref = s.cur; redraw();
        return flash(L("删掉了一页。", "Slide deleted.", "スライドを削除しました。"), () => { parts().splice(at, 0, p); s.cur = p.id; if (isUp(REFS)) s.ref = p.id; });
      }
      case "due": part(s.cur).due = !part(s.cur).due; redraw(); return saving();
      case "star": part(s.cur).star = !part(s.cur).star; redraw(); return saving();
      case "retry": s.sample = "ok"; return floats(true);
      case "openSrc": return toast(L("样例里不打开原件。", "Originals don’t open in this sample.", "サンプルでは元の資料を開きません。"));
      case "word": S.dlg = "ogword"; return pops();
      case "closeDlg": S.dlg = null; return pops();
    }
  };

  const guide = () => L("周六入场指引", "Saturday entry guide", "土曜日の入場案内");
  const doors = () => L("入场时间", "Doors open", "開場時間"), park = () => L("停车", "Parking", "駐車"), wet = () => L("雨天安排", "If it rains", "雨天時");
  const reads = [["read", "venue"], ["read", "roster"], ["read", "diary"]], given = [["given", "venue"], ["given", "roster"], ["given", "signup"]];
  const START = {
    doc: () => ({ title: guide, paras: [ai(text.path(), reads), ai(text.gate(), reads), para(text.mine(), { h: park, mine: true }), ai(text.rain(), [["read", "lease"]], { h: wet, at: "14:26" })] }),
    appendix: () => ({ title: guide, appendix: "side", paras: [ai(text.path(), given), ai(text.gate(), given, { h: doors }), ai(text.rain(), given, { h: wet })] }),
    excerpt: () => ({ title: guide, excerpt: "keep", gone: true, paras: [ai(text.path(), given), ai(text.gate(), given, { h: doors })] }),
    rewrite: () => ({ title: guide, rewrite: "none", paras: [para(text.mine(), { h: park, mine: true })] }),
    slides: () => ({ title: () => L("放映介绍", "Screening intro", "上映案内"), paras: [
      ai(L("东门 18:30 开放\n沿河步道封闭，多留十分钟\n下雨改到放映厅", "East gate opens at 18:30\nRiver path closed, allow ten minutes\nIndoor hall if it rains", "東門は18時30分に開場\n遊歩道は通行止め、10分の余裕を\n雨天時はホールへ"), [["given", "venue"]], { title: L("怎么到场", "Getting here", "アクセス") }),
      ai("", [["given", "venue"], ["used", "signup"]], { title: L("夜场最热门", "The night show is busiest", "夜の回が一番人気"), chart: true }),
      para(L("谢谢来看电影", "Thank you for coming", "ご来場ありがとうございます"), { title: L("致谢", "Thanks", "お礼") })] }),
    todo: () => ({ title: () => L("待办", "To-do", "タスク"), paras: [
      ai(L("18:00 前在东门放好指示牌，提醒大家沿河步道封闭。", "Put a sign at the east gate before 18:00 about the river path.", "18時までに東門に、遊歩道の通行止めを知らせる案内板を置く。"), [["given", "venue"], ["given", "roster"]], { title: L("核对入场路线", "Check the route", "入場経路を確認"), tab: () => L("从邮件整理出来的", "Made from a mail", "メールから作成") }),
      para(L("顺便问问能不能借两把伞。", "Also ask whether we can borrow two umbrellas.", "ついでに傘を2本借りられるか聞く。"), { title: L("给场地打电话", "Call the venue", "会場に電話する"), src: [["merged", "venue"]], tab: () => L("我自己记的", "One I wrote", "自分で書いたもの") })] })
  };
  const PAGE = { slides: SLIDES, todo: TODO };
  const reset = (mode, patch = {}, side = false) => () => {
    s = { bat: S.bat, mode, sample: "ok", ...START[mode](), ...patch };
    s.cur = s.paras[0].id; s.main = s.paras[0].id; s.ref = s.paras[0].id;
    if (mode === "rewrite") s.cand = s.paras[0].id;
    if (mode === "slides") { s.cur = s.paras[patch.at || 0].id; s.ref = s.cur; }
    const id = PAGE[mode] || DOC;
    at([[["home", id], id]], { side: side ? REFS : null });
  };
  batch("123-5", () => ({ n: L("AI 写的标明出处", "Sources for AI text", "AI の文章の出典"), s: [
    ["origin-doc", L("文稿里", "In a document", "文書"), L("改一段，只有那一段的标记退掉", "Edit one paragraph and only its mark goes", "直した段落の印だけが消える"), reset("doc")],
    ["origin-side", L("出处栏", "Sources panel", "出典の欄"), L("读过什么、哪份只有你看得到", "What was read, and what only you can see", "読んだ資料と、自分だけに見えるもの"), reset("doc", {}, true)],
    ["origin-slides", L("演示里", "In slides", "スライド"), L("一页一个标记，刷新图表不算改过", "One mark per slide; refreshing a chart keeps it", "印は1枚に1つ。グラフの更新では消えない"), reset("slides", { at: 1 })],
    ["origin-todo", L("待办里", "In a to-do", "タスク"), L("改标题才撤，并入邮件不会变成 AI 写的", "Only words count; a merged mail is not AI text", "本文を直した時だけ消える"), reset("todo")],
    ["origin-appendix", L("要定：材料附录", "Decide: materials", "要確認：資料の付録"), L("原文放右栏，还是附在末尾", "Side panel or end of the text", "右の欄か、本文の末尾か"), reset("appendix", {}, true)],
    ["origin-excerpt", L("要定：原件删了", "Decide: deleted original", "要確認：元が消えたら"), L("还显不显示当时的摘录", "Whether the excerpt stays", "当時の抜粋を残すか"), reset("excerpt", {}, true)],
    ["origin-rewrite", L("要定：AI 改写", "Decide: AI rewrite", "要確認：AI の書き換え"), L("替换你写的字，标不标", "Whether a replacement is marked", "置き換えた文章に印を付けるか"), reset("rewrite")]
  ] }));
})();
