/* 115-5 分叉、旁问、导出：一段 Coding 对话正跑着第 3 轮，从它身上分出一段、在旁边问一句、整段存成文件。全部是模拟数据。
   分叉和旁问都在右边分屏打开，原对话留在左边照常跑；窗口太窄放不下两边时才换成页签。导出：在同一张菜单里做完，不弹窗。 */
(() => {
  document.head.insertAdjacentHTML("beforeend", `<style id="tk115">
@keyframes tkin{from{opacity:0;transform:translateY(8px)}}@keyframes tkdim{from{opacity:1}}
.tkr{display:flex;flex-direction:column;gap:16px;border-radius:14px}.tkr .stp{padding:6px 0}.tkr .an .ans{line-height:1.7}
/* 每一轮末尾那一行：平时收着，指到这一轮才出现 */
.tkm{display:flex;align-items:center;gap:4px;min-height:28px;margin:-10px 0 0 32px;font-size:13px;color:var(--low)}.tkm .bt{height:28px;padding:0 9px;font-size:13px;color:var(--low)}.tkm>:first-child{margin-left:-9px}.tkm .bt:hover{color:var(--ink)}.tkm .bt svg.i{width:14px;height:14px}.tkm .on{opacity:0;transition:opacity .16s}.tkr:is(:hover,:focus-within) .tkm .on,.tkr.show .tkm .on,.phone .tkm .on{opacity:1}.tkr.show .tkm .on{color:var(--ink);background:var(--hov)}
@media(hover:none){.tkm .on{opacity:1}}
.tkkid{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 9px;border-radius:9px;color:var(--soft);min-width:0}.tkkid:hover{background:var(--hov);color:var(--ink)}.tkkid svg.i{width:14px;height:14px;flex:none}
/* 分出来的对话：原来的几轮退后一点，读得清，但一眼知道不是这边的 */
.tkold{display:flex;flex-direction:column;gap:22px;opacity:.72;transition:opacity .2s}.tkold.fresh{animation:tkdim .5s var(--ease)}.tkold:hover,.tkold:focus-within{opacity:1}
.tkfrom{display:grid;grid-template-columns:20px minmax(0,1fr) auto;gap:2px 12px;align-items:center;background:var(--mist);border-radius:14px;padding:13px 12px 13px 16px;margin:6px 0}.tkfrom.fresh{animation:tkin .34s var(--ease)}.tkfrom>svg.i{width:18px;height:18px;color:var(--low);grid-row:1/3;align-self:start;margin-top:3px}.tkfrom b{font-weight:560;line-height:1.5}.tkfrom button.tkback{text-align:left;font-weight:560;line-height:1.5;border-radius:6px}.tkfrom button.tkback:hover{text-decoration:underline;text-underline-offset:3px}.tkfrom p{margin:0;font-size:13px;line-height:1.55;color:var(--low);grid-column:2}.tkfrom .bt{grid-column:3;grid-row:1/3}
.tkgone{color:var(--low);font-size:14px;line-height:1.7;margin:0}
.tkask{background:var(--mist);border-radius:14px;padding:14px 16px;display:grid;gap:12px;animation:tkin .28s var(--ease)}.tkask b{font-weight:560}.tkask p{margin:2px 0 0;font-size:13px;line-height:1.6;color:var(--low)}.tkask .fx{gap:8px;flex-wrap:wrap}
/* 分屏里原对话就在左边，前面几轮收成一行 */
.tkfold{display:flex;align-items:center;gap:8px;min-height:32px;padding:0 10px 0 6px;margin-left:-6px;border-radius:9px;font-size:13px;color:var(--low);align-self:flex-start}.tkfold:hover{background:var(--hov);color:var(--ink)}.tkfold svg.i{width:13px;height:13px;transition:transform .2s var(--ease)}.tkfold[aria-expanded=true] svg.i{transform:rotate(90deg)}
/* 旁问：自己占右边一半，问的话只有细边、没有底色，和对话里说的分得开 */
.tkqa{display:flex;flex-direction:column;gap:14px}.tkqa .ans{line-height:1.7}.tkqa .r{font-size:13px;color:var(--low);display:flex;align-items:center;gap:7px;min-height:24px;margin-top:4px}.tkqa .r svg.i{width:13px;height:13px;flex:none}.tkqa.new .an{animation:tkin .3s var(--ease)}
.tkem{display:grid;gap:5px;color:var(--low);line-height:1.65;padding-top:6px}.tkem b{font-weight:560;color:var(--ink);font-size:16px}
.pl.tkto{align-self:center;margin-right:4px;max-width:168px}.pl.tkto .el{min-width:0}
/* 导出：同一张菜单换一面 */
.menu.tkx{padding:8px}.tkx .tkh{display:flex;align-items:center;gap:4px;min-height:34px;font-weight:560}.tkx .tkf{display:grid;grid-template-columns:20px minmax(0,1fr);gap:0 11px;width:100%;text-align:left;padding:10px 11px;border-radius:11px;background:var(--mist);margin-top:6px}.tkx .tkf:hover{background:var(--hov2)}.tkx .tkf svg.i{width:17px;height:17px;color:var(--low);grid-row:1/3;margin-top:3px}.tkx .tkf b{font-weight:560;line-height:1.55}.tkx .tkf small{font-size:12.5px;line-height:1.5;color:var(--low)}.tkx p{margin:10px 11px 6px;font-size:12.5px;line-height:1.6;color:var(--low)}
.tkok{display:grid;gap:3px;padding:10px 11px 6px;animation:tkin .24s var(--ease)}.tkok b{font-weight:560;overflow-wrap:anywhere;line-height:1.5}.tkok .fx{gap:8px;margin-top:10px}.tkok span{font-size:13px;color:var(--low);line-height:1.55}
/* 导出来的文件 */
.tkdoc{max-width:640px;line-height:1.75;padding-bottom:30px}.tkdoc h1{font-size:24px;letter-spacing:-.015em;line-height:1.35;margin:0 0 6px;font-weight:640}.tkdoc .mt{font-size:13px;color:var(--low);margin:0 0 30px}.tkdoc h2{font-size:13px;font-weight:560;color:var(--low);margin:34px 0 10px}.tkdoc .y{background:var(--mist);border-radius:14px;padding:12px 16px;margin:0 0 14px;overflow-wrap:anywhere}.tkdoc ul{margin:0 0 14px;padding:0;list-style:none;font-size:14px;color:var(--soft)}.tkdoc li{display:grid;grid-template-columns:16px minmax(0,1fr);gap:10px;line-height:1.8}.tkdoc li svg.i{width:13px;height:13px;margin-top:6px;color:var(--low)}.tkdoc p{margin:0 0 14px}.tkdoc mark{background:var(--hov2);color:var(--soft);border-radius:5px;padding:1px 6px;font:12.5px var(--mono)}.tkdoc .ft0{font-size:12.5px;color:var(--low);margin-top:38px}
.tkmd{font:13px/1.85 var(--mono);white-space:pre-wrap;overflow-wrap:anywhere;background:var(--mist);border-radius:14px;padding:20px 22px;margin:0 0 30px}
.tkcap{margin-bottom:18px}
.hd .ib[aria-expanded=true]{background:var(--hov);color:var(--ink)}
.phone .tkfrom{grid-template-columns:20px minmax(0,1fr)}.phone .tkfrom .bt{grid-column:2;grid-row:auto;justify-self:start;margin-top:8px}.phone .tkm .bt,.phone .tkkid,.phone .tkask .bt,.phone .tkfold{min-height:40px}.phone .tkm{margin-left:0}.phone .tkm .low.tkt{display:none}
.still :is(.tkold,.tkfrom,.tkask,.tkok,.tkqa .an){animation:none!important}@media (prefers-reduced-motion:reduce){.tkold,.tkfrom,.tkask,.tkok,.tkqa .an{animation:none!important}}
</style>`);
  P.tkdots = "M4.300 12a1.200 1.200 0 102.400 0 1.200 1.200 0 10-2.400 0M10.800 12a1.200 1.200 0 102.400 0 1.200 1.200 0 10-2.400 0M17.300 12a1.200 1.200 0 102.400 0 1.200 1.200 0 10-2.400 0";
  P.save ||= "M12 4v11M7 10.500l5 5 5-5M5 20h14";

  const MAIN = "code:tk", KID = "code:tk2", ASK = "ask:tk", FILE = "file:tk", CODING = 4;
  const T = () => F().talk5, on = () => !!F().talk5, mineNow = () => on() && [MAIN, KID, ASK].includes(cur());
  const later = (f, ms) => { const t = T(); setTimeout(() => { if (T() === t) f(t); }, still() ? 0 : ms); };
  const focus = q => requestAnimationFrame(() => $(q)?.focus({ preventScroll: true }));
  /* 放得下两边才分屏；手机和很窄的窗口换成页签 */
  const narrow = () => W() < 840, two = () => S.p.length > 1 && !narrow(), seen = id => (two() ? S.p.some(p => p.cur === id) : cur() === id);
  const colOf = id => $(`#main .paper[data-id="${id}"] .th`), end = id => { const b = $(`#main .paper[data-id="${id}"] .ct .sc`); if (b) b.scrollTop = b.scrollHeight; };
  /* 原对话滑到左边、新的一边从右边进来，是同一个动作；收起时反过来 */
  const slide = (f, id) => {
    const x = colOf(MAIN)?.getBoundingClientRect().left; f();
    if (still()) return; const ease = { duration: 280, easing: "cubic-bezier(.2,.8,.2,1)" }, m = colOf(MAIN), dx = m && x != null ? x - m.getBoundingClientRect().left : 0;
    if (Math.abs(dx) > 2) m.animate([{ transform: `translateX(${dx}px)` }, { transform: "none" }], ease);
    if (id) colOf(id)?.animate([{ opacity: 0, transform: "translateX(36px)" }, { opacity: 1, transform: "none" }], ease);
  };
  function besideOf(id) {
    if (narrow()) return open(id);
    if (seen(id)) { S.fp = S.p.findIndex(p => p.cur === id); S.last = id; return draw(); }
    slide(() => {
      S.pop = null; S.conv = false; S.p.forEach(q => { q.tabs = q.tabs.filter(x => x !== id); if (!q.tabs.includes(q.cur)) q.cur = q.tabs.at(-1); }); tidy();
      if (S.p.length < 2) { S.p.push({ tabs: [id], cur: id }); S.fp = 1; } else { const o = S.p[1 - S.fp]; o.tabs.push(id); o.cur = id; S.fp = 1 - S.fp; }
      Object.assign(S, { dir: "h", ratio: .5, last: id }); if (kind() === "mid") S.side = null; all();
    }, id);
  }
  const shut = id => slide(() => { S.p.forEach(q => { q.tabs = q.tabs.filter(x => x !== id); if (q.cur === id) q.cur = q.tabs.at(-1); }); tidy(); const i = S.p.findIndex(q => q.tabs.includes(T().at)); if (i >= 0) { S.fp = i; S.p[i].cur = T().at; } S.last = cur(); all(); });
  const low = t => `<span class="low">${t}</span>`;
  const TITLE = () => L("报名页场次选择", "Session picker", "申込ページの回選択");
  const KNAME = () => (T().name ? L("场次用下拉框", "Sessions as a dropdown", "回をプルダウンに") : L("新的分叉", "New fork", "新しい分岐"));
  /* 拼出来的假密钥，只为看导出时怎么遮 */
  const KEY = () => "sk-" + "river".repeat(4);

  /* ---- 三轮对话 ---- */
  const step = (s, t, sub = "") => `<div class="stp">${st(s)}<div>${t}${sub ? " " + low(sub) : ""}</div></div>`;
  const R = () => [
    { at: "10:12", me: L("让观众能在报名时选择场次。东门提前半小时开放，放映时间不变。", "Let people pick a session when signing up. The east gate opens half an hour early, film times stay.", "申込時に上映回を選べるようにして。東門の開場は 30 分早め、上映時間はそのまま。"),
      did: [["ok", L("改了 3 个文件", "Changed 3 files", "3 ファイルを変更"), "+53 −7"], ["ok", L("跑了测试", "Ran the tests", "テストを実行"), L("12 项通过", "12 passed", "12 件合格")]],
      says: L("能选场次了，三场都在报名页上，入场时间写成了 18:30。", "People can pick a session now. All three are on the signup page, and entry says 18:30.", "回を選べるようにしました。3 回とも申込ページにあり、入場は 18:30 と表示しています。") },
    { at: "10:31", me: L("满员的场次别让人再选。短信用这个 key 试：", "Don't let people pick a full session. Test the text message with this key: ", "満席の回は選べないようにして。SMS はこのキーで試して：") + KEY(), key: 1,
      did: [["ok", L("改了 1 个文件", "Changed 1 file", "1 ファイルを変更"), "+9 −2"], ["ok", L("给你发了一条测试短信", "Sent you one test message", "テスト SMS を 1 通送信"), L("你允许的", "you allowed it", "許可済み")]],
      says: L("满员的场次点不了了，短信也收得到。", "Full sessions can't be picked, and the text message arrives.", "満席の回は選べなくなり、SMS も届きます。") }
  ];
  const LIVE = () => L("再做候补名单，满员时能排队。", "Add a waitlist, so people can queue when a session is full.", "キャンセル待ちも作って、満席のとき並べるように。");
  const round = (r, i, o = {}) => {
    const kid = !o.old && T().fork === i + 1 && (T().sent || T().kept);
    return `<section class="tkr ${T().show === i + 1 && !o.old ? "show" : ""}" data-r="${i + 1}"><div class="me">${esc(r.me)}</div><div>${r.did.map(d => step(...d)).join("")}</div>${says(CODING, r.says)}${o.old ? "" : `<div class="tkm">${kid ? `<button class="tkkid" data-a="tkkid">${I("branch")}<span class="el">${KNAME()}</span></button>` : ""}${bt((kid ? "" : I("branch")) + (kid ? L("再分一次", "Fork again", "もう一度分岐") : L("从这里分叉", "Fork from here", "ここから分岐")), "tkfork", i + 1, "q on")}</div>`}</section>`;
  };
  const running = () => {
    const n = T().step;
    return `<section class="tkr"><div class="me">${LIVE()}</div><div aria-live="polite">${step("ok", L("加了候补表", "Added the waitlist table", "キャンセル待ちの表を追加"), "+31")}${step(n ? "ok" : "run", n ? L("改了报名页", "Changed the signup page", "申込ページを変更") : L("在改报名页", "Changing the signup page", "申込ページを変更中"), "signup.tsx")}${n ? step("run", L("在跑测试", "Running the tests", "テストを実行中")) : ""}</div></section>`;
  };
  const said = l => l.map(m => `<div class="mh">${m.att.map(a => `<span class="chip">${I(a.i)}<span class="el">${a.n}</span></span>`).join("")}</div>`.replace('<div class="mh"></div>', "") + `<div class="me">${esc(m.t)}</div>${m.ok ? `<div class="rc">${L("收到了，做完这一步就看", "Received. It reads this after the current step", "受け取りました。この作業のあとに読みます")}</div>` : ""}`).join("");

  /* ---- 标题栏：旁问、分叉、更多 ---- */
  const bar = id => `${ib("chat", L("旁问，不打断任务", "Side question, without interrupting", "作業を止めずに質問") + " /btw", "tkbtw", "", "", `aria-pressed="${seen(ASK)}"`)}${ib("branch", L("分叉", "Fork", "分岐") + " /fork", "tkfork", "", "")}<button class="ib tkmore" data-a="pop" data-v="at|tkmore" aria-haspopup="menu" aria-expanded="${S.pop === "at|tkmore" && cur() === id}" aria-label="${L("更多", "More", "その他")}" title="${L("更多", "More", "その他")}">${I("tkdots")}</button>`;
  REG[MAIN] = {
    meta: () => ({ t: TITLE(), i: "code", list: "coding", sub: "riverside/web · main", self: 1 }),
    render: id => (!on() ? `${hd(id)}<div class="sc"></div>` : `${hd(id, bar(id))}<div class="sc"><div class="th" style="gap:14px">${R().map((r, i) => round(r, i)).join("")}${running()}${said(T().more)}</div></div>`)
  };

  /* ---- 分出来的那段 ---- */
  const WTREE = "riverside/web-picker";
  const from = () => {
    const t = T(), n = t.fork, wt = t.wt;
    if (t.gone) return `<div class="tkfrom">${I("branch")}<b>${L(`从「${TITLE()}」第 ${n} 轮分出来`, `Forked from “${TITLE()}”, turn ${n}`, `「${TITLE()}」の ${n} 回目から分岐`)}</b><p>${L("原对话已经删除，前面几轮看不到了。接着说不受影响。", "The original was deleted, so its turns can't be shown. You can go on as usual.", "元の会話は削除され、以前のやり取りは表示できません。このまま続けられます。")}</p></div>`;
    return `<div class="tkfrom ${t.fresh ? "fresh" : ""}">${I("branch")}<button class="tkback" data-a="tkorig">${L(`从「${TITLE()}」第 ${n} 轮分出来`, `Forked from “${TITLE()}”, turn ${n}`, `「${TITLE()}」の ${n} 回目から分岐`)}</button><p>${wt ? L(`这边用自己的文件夹 ${WTREE}，两边互不影响。`, `This one has its own folder, ${WTREE}. Neither affects the other.`, `こちらは専用フォルダ ${WTREE} を使い、互いに影響しません。`) : L("文件没动。两边用同一个文件夹，原来那段还在改。", "No files changed. Both use the same folder, and the original is still working in it.", "ファイルは変更なし。同じフォルダを使い、元の会話は作業中です。")}</p>${t.phase === "ask" ? "" : wt ? bt(L("换回来", "Switch back", "元に戻す"), "tkwt", "", "s q") : bt(L("用单独的文件夹", "Use its own folder", "専用フォルダを使う"), "tkwt", "1", "s")}</div>`;
  };
  const both = () => `<div class="tkask" role="group" aria-label="${L("两边在改同一个文件夹", "Both are working in the same folder", "同じフォルダで作業中")}"><div><b>${L("原来那段正在改 signup.tsx，这句也要改它", "The original is changing signup.tsx, and this needs it too", "元の会話が signup.tsx を変更中で、この依頼でも変更します")}</b><p>${L("同时改容易互相盖掉。用单独的文件夹，两边都能接着做。", "Changing it at the same time can overwrite work. With its own folder, both can go on.", "同時に変更すると上書きの恐れがあります。専用フォルダなら両方続けられます。")}</p></div><div class="fx">${bt(L("用单独的文件夹", "Use its own folder", "専用フォルダを使う"), "tkboth", "wt", "s p")}${bt(L("等它做完", "Wait for it", "終わるまで待つ"), "tkboth", "wait", "s")}${bt(L("一起改", "Change it anyway", "同時に変更"), "tkboth", "go", "s q")}</div></div>`;
  const KIDRUN = () => (T().sent ? `<section class="tkr">${kidRun()}</section>` : "");
  const kidRun = () => {
    const t = T();
    const p = t.phase, first = said([{ t: t.sent, att: t.sentAtt || [] }]);
    if (p === "ask") return first + both();
    if (p === "wait") return first + `<div>${step("", L("等原来那段做完", "Waiting for the original to finish", "元の会話の完了待ち"), L("做完自己开始", "starts by itself", "自動で開始"))}</div>`;
    return `${first}<div aria-live="polite">${t.wt ? step("ok", L("准备好了单独的文件夹", "Set up its own folder", "専用フォルダを用意"), WTREE) : ""}${p === "run" ? step("run", L("在改文件", "Changing files", "ファイルを変更中"), "signup.tsx") : step("ok", L("改了 1 个文件", "Changed 1 file", "1 ファイルを変更"), "+18 −31")}</div>${p === "done" ? says(CODING, L("换成下拉框了，满员的场次是灰的，点不了。原来那段的写法没动。", "It is a dropdown now. Full sessions are grey and can't be picked. The original version is untouched.", "プルダウンにしました。満席の回は灰色で選べません。元の会話の作りはそのままです。")) : ""}`;
  };
  const OLD = () => {
    const t = T(), side = two() && seen(MAIN), open = !side || t.unfold, n = t.fork;
    return `${side ? `<button class="tkfold" data-a="tkfold" aria-expanded="${!!t.unfold}">${I("chev")}${L(`前面 ${n} 轮，和左边一样`, `${n === 1 ? "1 earlier turn" : n + " earlier turns"}, same as on the left`, `前の ${n} 回は左と同じ`)}</button>` : ""}${open ? `<div class="tkold">${R().slice(0, n).map((r, i) => round(r, i, { old: 1 })).join("")}</div>` : ""}`;
  };
  REG[KID] = {
    meta: () => ({ t: on() ? KNAME() : TITLE(), i: "branch", list: "coding", sub: on() && T().wt ? WTREE : "riverside/web · main", self: 1 }),
    render: id => {
      if (!on()) return `${hd(id)}<div class="sc"></div>`; const t = T();
      return `${hd(id, bar(id))}<div class="sc"><div class="th" style="gap:22px">${t.gone ? "" : OLD()}${from()}${KIDRUN()}</div></div>`;
    }
  };
  const bottom = () => end(cur());
  function fork(n) {
    const t = T(); n = +n || 2; if (cur() === ASK) S.fp = Math.max(0, S.p.findIndex(p => p.tabs.includes(MAIN)));
    Object.assign(t, { fork: n, fresh: 1, kept: 1, sent: "", phase: "", name: 0, wt: 0, gone: 0, show: 0, unfold: 0 }); S.pop = null;
    S.p.forEach(p => { p.tabs = p.tabs.filter(x => x !== KID); if (!p.tabs.includes(p.cur)) p.cur = p.tabs.at(-1); }); tidy(); besideOf(KID); if (narrow()) end(KID);
    land($(`#main .paper[data-id="${MAIN}"] .tkkid`)); $("#say").focus({ preventScroll: true }); later(x => { x.fresh = 0; }, 700);
  }
  function kidGo() { const t = T(); t.phase = "run"; draw(); bottom(); later(x => { x.phase = "done"; x.name = 1; draw(); end(KID); const tab = $(`.tab[data-v$="|${KID}"] .el`); if (tab && !still()) tab.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 420, easing: "ease-out" }); }, 2400); }

  /* ---- 旁问 ---- */
  const QS = () => ({ cap: L("名额是写死的吗？", "Is the capacity hard-coded?", "定員は固定ですか？"), next: L("改成后台能调，麻烦吗？", "Would it be hard to make it adjustable?", "管理画面で変えられるようにするのは大変？"), chg: L("帮我改成 120", "Change it to 120", "120 に変えて") });
  const reply = q => {
    const s = QS();
    if (q === s.cap) return [L("是。三场的上限都写在 screenings.ts 里，夜场是 100 人。", "Yes. All three limits are written in screenings.ts. The night show is 100.", "はい。3 回とも上限は screenings.ts に書かれていて、夜の回は 100 人です。"), "screenings.ts"];
    if (q === s.next) return [L("不麻烦。报名表里已经有「名额」这一列，改成从那里读就行，大约动两个文件。", "Not hard. The signup table already has a capacity column. Reading from it means changing about two files.", "大変ではありません。申込表に「定員」の列があるので、そこから読むだけです。変更は 2 ファイルほどです。"), "signup.tsx"];
    if (/改|换|加|删|change|make|add|remove|delete|変え|直し|追加|削除/i.test(q)) return [L("这里只能看，改不了。带进对话，就能让它动手。", "I can only look here, not change anything. Bring it into the conversation and it can be done.", "ここでは見るだけで、変更はできません。会話に取り込めば作業できます。"), ""];
    return [L("定样里只准备了几句回答。做好以后，它会看这段对话和项目文件来答。", "This specimen only has a few answers ready. The real one reads this conversation and the project's files.", "この見本の回答は数例だけです。実際は会話とプロジェクトのファイルを見て答えます。"), ""];
  };
  function ask(q, o = {}) {
    const t = T(), one = { q, s: "run" }; if (cur() !== ASK) t.at = cur(); t.btw.push(one); besideOf(ASK); end(ASK);
    later(x => { if (!x.btw.includes(one)) return; if (o.fail) one.s = "bad"; else { [one.a, one.r] = reply(q); one.s = "ok"; one.fresh = 1; } draw(); end(ASK); one.fresh = 0; }, 1500);
    if (!t.step) later(x => { x.step = 1; draw(); }, 3400);
  }
  const qa = x => `<div class="tkqa ${x.fresh ? "new" : ""}"><div class="me btw">${esc(x.q)}</div>${x.s === "run" ? `<div class="r" role="status">${st("run")}${L("在看这段对话和项目文件", "Reading the conversation and files", "会話とファイルを確認中")}</div>` : x.s === "bad" ? `<div class="r" role="status">${L("没答上来，模型没有响应。", "No answer. The model did not respond.", "回答できませんでした。モデルが応答しません。")}${bt(L("再问一次", "Ask again", "もう一度聞く"), "tkagain", "", "s q")}</div>` : says(CODING, x.a, x.r ? `<div class="r">${I("doc")}${L(`看了 ${x.r}`, `Read ${x.r}`, `${x.r} を確認`)}</div>` : "")}</div>`;
  REG[ASK] = {
    meta: () => ({ t: L("旁问", "Side question", "質問"), i: "chat", sub: L("不留记录，任务照常跑", "Not kept. The task goes on", "記録なし・作業は続行"), self: 1 }),
    render: id => {
      if (!on()) return `${hd(id)}<div class="sc"></div>`; const t = T(), done = t.btw.some(x => x.s === "ok");
      return `${hd(id, `${two() ? "" : ib("back", L("回到对话", "Back to the conversation", "会話に戻る"), "tkhome")}${done ? bt(L("带进对话", "Bring into the conversation", "会話に取り込む"), "tkbring", "", "s") : ""}${ib("x", L("丢掉", "Discard", "破棄"), "tkdrop")}`)}<div class="sc"><div class="th" style="gap:26px" aria-live="polite">${t.btw.length ? t.btw.map(qa).join("") : `<div class="tkem"><b>${L("想问什么？", "What do you want to know?", "何を知りたいですか？")}</b><span>${L("能看这段对话和项目文件，不会改东西。", "It can read this conversation and the project's files, and changes nothing.", "この会話とプロジェクトのファイルを見られます。変更はしません。")}</span></div>`}</div></div>`;
    }
  };

  /* ---- 导出：更多菜单里换一面 ---- */
  const NAMEF = f => `${TITLE()}.${f}`;
  POPS.tkmore = () => {
    const t = T() || {}, o = { at: ".foc .tkmore", right: 1, w: 296, c: "tkx" };
    if (t.exp === "done") return { ...o, h: `<div class="tkok" role="status"><b>${NAMEF(t.fmt)}</b><span>${L("存到「下载」了，遮住了 1 处密钥。", "Saved to Downloads. 1 key hidden.", "「ダウンロード」に保存。キー 1 件を伏せました。")}</span><div class="fx">${bt(L("打开看看", "Open it", "開いて見る"), "tklook", t.fmt, "s")}${bt(L("好了", "Done", "完了"), "tkmenu", "shut", "s q")}</div></div>` };
    if (t.exp === "pick") return { ...o, h: `<div class="tkh">${ib("back", L("返回", "Back", "戻る"), "tkmenu", "")}${L("导出对话", "Export conversation", "会話を書き出す")}</div>${[["html", "globe", L("网页 HTML", "Web page, HTML", "ウェブページ HTML"), L("双击就能看，适合发给别人", "Opens anywhere, good for sharing", "ダブルクリックで表示、共有向き")], ["md", "doc", "Markdown", L("适合贴进文档或仓库", "Good for documents and repositories", "文書やリポジトリ向き")]].map(([v, i, n, s]) => `<button class="tkf" data-a="tksave" data-v="${v}">${I(i)}<b>${n}</b><small>${s}</small></button>`).join("")}<p>${L("密钥会遮住。人名、邮箱和公司内容不会，发给别人前先看一遍。", "Keys are hidden. Names, emails and company details are not, so read it before you share.", "キーは伏せます。人名、メール、社内情報は伏せないため、共有前に確認してください。")}</p>` };
    return { ...o, w: 236, c: "", h: [["save", L("导出对话", "Export conversation", "会話を書き出す"), "tkmenu", "pick", I("chev")], ["folder", L("工作目录", "Folder", "作業フォルダ"), "tknone"], ["pack", L("归档", "Archive", "アーカイブ"), "tknone"]].map(([i, n, a, v = "", r = ""]) => rw({ i, n, a, v, r })).join("") };
  };
  const ICON = s => I(s === "ok" ? "check" : "clock");
  const DATE = () => L("2026 年 12 月 14 日 10:12 到 10:44", "December 14, 2026, 10:12 to 10:44", "2026 年 12 月 14 日 10:12〜10:44");
  const hide = r => (r.key ? r.me.replace(KEY(), "[REDACTED]") : r.me);
  const ENDS = () => L("第 3 轮还在跑，没有导出。", "Turn 3 is still running and is not included.", "3 回目は実行中のため含まれません。");
  const HTML = () => `<article class="tkdoc"><h1>${TITLE()}</h1><p class="mt">Coding · riverside/web · ${DATE()}</p>${R().map((r, i) => `<h2>${L(`第 ${i + 1} 轮`, `Turn ${i + 1}`, `${i + 1} 回目`)} · ${r.at}</h2><div class="y">${esc(hide(r)).replace("[REDACTED]", "<mark>[REDACTED]</mark>")}</div><ul>${r.did.map(d => `<li>${ICON(d[0])}<span>${d[1]} <span class="low">${d[2]}</span></span></li>`).join("")}</ul><p>${r.says}</p>`).join("")}<p class="ft0">${ENDS()}${S.lang === "en" ? " " : ""}${L("由 Molis Work 导出，遮住了 1 处密钥。", "Exported from Molis Work. 1 key hidden.", "Molis Work から書き出し。キー 1 件を伏せています。")}</p></article>`;
  const MD = () => `<pre class="tkmd">${esc([`# ${TITLE()}`, "", `Coding · riverside/web · ${DATE()}`, ...R().flatMap((r, i) => ["", `## ${L(`第 ${i + 1} 轮`, `Turn ${i + 1}`, `${i + 1} 回目`)} · ${r.at}`, "", ...hide(r).split("\n").map(x => "> " + x), "", ...r.did.map(d => `- [x] ${d[1]}（${d[2]}）`), "", r.says]), "", `---`, `${ENDS()}${S.lang === "en" ? " " : ""}${L("由 Molis Work 导出，遮住了 1 处密钥。", "Exported from Molis Work. 1 key hidden.", "Molis Work から書き出し。キー 1 件を伏せています。")}`].join("\n"))}</pre>`;
  REG[FILE] = { meta: () => ({ t: NAMEF((T() || {}).fmt || "html"), i: "doc", sub: L("导出的文件", "Exported file", "書き出したファイル") }), render: id => (!on() ? `${hd(id)}<div class="sc"></div>` : `${hd(id, `<span data-demo>${seg(T().fmt, [["html", "HTML"], ["md", "Markdown"]], "tkfmt")}</span>`)}<div class="sc">${T().fmt === "md" ? MD() : HTML()}</div>`) };

  /* ---- 目录里：分出来的排在原对话下面 ---- */
  const list0 = LIST.coding;
  if (list0) LIST.coding = id => { const l = list0(id); if (!on() || ![MAIN, KID].includes(id)) return l; const t = T(); return { ...l, g: [["", [{ v: MAIN, n: TITLE(), s: "run", x: L("在改报名页", "changing the signup page", "申込ページを変更中"), t: "10:44", cur: id === MAIN }, ...(t.fork ? [{ v: KID, n: `${I("branch")} ${KNAME()}`, s: t.phase === "run" ? "run" : "", x: L(`第 ${t.fork} 轮分出来`, `forked at turn ${t.fork}`, `${t.fork} 回目から分岐`), t: "10:46", cur: id === KID }] : [])]], ...l.g.slice(1)] }; };

  /* ---- 动作 ---- */
  A.tknone = () => { S.pop = null; pops(); toast(L("定样里不演示这一步", "Not part of this specimen", "この見本では省略しています")); };
  A.tkfork = v => { if (cur() === KID) return toast(L("定样里只分一次", "This specimen forks once", "この見本では 1 回だけ分岐します")); fork(v); };
  A.tkorig = () => { const n = T().fork; open(MAIN); const r = $(`.foc .tkr[data-r="${n}"]`); r?.scrollIntoView({ block: "center" }); land(r); };
  A.tkkid = () => besideOf(KID);
  A.tkhome = () => { open(T().at); end(cur()); };
  A.tkfold = () => { const t = T(); t.unfold = t.unfold ? 0 : 1; draw(); focus(".foc .tkfold"); };
  A.tkother = () => { S.fp = 1 - S.fp; S.last = cur(); draw(); $("#say").focus(); };
  A.tkwt = v => { T().wt = v ? 1 : 0; draw(); focus(".foc .tkfrom .bt"); };
  A.tkboth = v => { const t = T(); if (v === "wt") t.wt = 1; if (v === "wait") { t.phase = "wait"; draw(); bottom(); return; } kidGo(); };
  A.tkbtw = () => { if (seen(ASK)) return A.tkdrop(); T().at = cur(); besideOf(ASK); $("#say").focus(); };
  A.tkdrop = () => { const t = T(), had = t.btw; t.btw = []; shut(ASK); $("#say").focus(); if (had.length) toast(L("旁问没留下", "Side question discarded", "質問を破棄しました"), () => { t.btw = had; besideOf(ASK); }); };
  A.tkbring = (v, el) => { const t = T(), q = t.btw.filter(x => x.s === "ok"), from = el.getBoundingClientRect(), n = L("旁问：", "Side question: ", "質問：") + esc(q[0].q) + (q.length > 1 ? L(`等 ${q.length} 句`, ` and ${q.length - 1} more`, ` ほか ${q.length - 1} 件`) : ""); t.btw = []; S.att.push({ n, i: "chat" }); shut(ASK); transfer(from, "cap", { n, i: "chat" }); $("#say").focus(); };
  const untab0 = A.untab; A.untab = (v, el) => { if (on() && v.endsWith("|" + ASK)) return A.tkdrop(); if (on() && v.endsWith("|" + KID)) { T().at = MAIN; return shut(KID); } untab0(v, el); };
  A.tkmenu = v => { if (v === "pick" && cur() !== MAIN) { S.pop = null; pops(); return toast(L("定样里只演示原对话的导出", "This specimen exports the original only", "この見本では元の会話だけ書き出せます")); } T().exp = v === "shut" ? "" : v; if (v === "shut") S.pop = null; pops(); if (v !== "shut") focus(v === "pick" ? "#pop .tkf" : "#pop .rw"); else focus(".foc .tkmore"); };
  A.tksave = v => { const t = T(); t.fmt = v; t.exp = "done"; pops(); focus("#pop .tkok .bt"); };
  A.tklook = v => { T().exp = ""; S.pop = null; open(FILE); };
  A.tkfmt = v => { T().fmt = v; draw(); };
  A.tkagain = () => { const t = T(), x = t.btw.pop(); ask(x.q); };
  const pop0 = A.pop; A.pop = (v, el) => { if (v === "at|tkmore" && on() && S.pop !== v) T().exp = ""; pop0(v, el); };

  /* ---- 输入框 ---- */
  const options0 = options;
  options = function (t) {
    if (t.k !== "/" || !mineNow() || cur() === ASK) return options0(t);
    return [{ n: "/btw", r: L("问一句，不打断", "ask, no interruption", "止めずに質問"), i: "chat", cmd: "tk:btw" }, { n: "/fork", r: L("从做完的那一轮分出去", "branch off the last finished turn", "完了した回から分岐"), i: "branch", cmd: "tk:fork" }, { n: "/export", r: L("存成文件", "save as a file", "ファイルに保存"), i: "save", cmd: "tk:export" }].filter(c => c.n.slice(1).startsWith(t.q)).map(c => ({ ...c, g: 0 }));
  };
  const cmd0 = A.cmd;
  A.cmd = v => { if (v === "tk:btw") { if (!seen(ASK)) A.tkbtw(); return; } if (v === "tk:fork") return A.tkfork(""); if (v === "tk:export") { S.pop = "at|tkmore"; return A.tkmenu("pick"); } return cmd0(v); };
  const foot0 = foot;
  foot = function () {
    foot0(); if (!mineNow() || S.rec) return; const t = T(), ta = $("#say"), stt = $("#stt"), live = cur() !== KID || t.phase === "run", ask4 = cur() === KID && t.phase === "ask";
    stt.innerHTML = I(ask4 ? "clip" : "clock"); stt.dataset.s = ask4 ? "wait" : live ? "run" : ""; stt.dataset.cap = ask4 ? L("1 件待确认", "1 to confirm", "確認待ち 1件") : live ? L("在办 1 件", "1 running", "進行中 1件") : L("没有在办的", "Nothing running", "進行中なし"); stt.setAttribute("aria-label", stt.dataset.cap);
    const id = cur(), name = id === ASK ? L("旁问", "Side question", "質問") : meta(id).t;
    ta.setAttribute("aria-label", id === ASK ? L("旁问，不打断任务", "Side question, without interrupting", "作業を止めずに質問") : L("发给 Coding · ", "Message to Coding · ", "Coding へ · ") + name);
    if (two() && S.p.every(p => [MAIN, KID, ASK].includes(p.cur))) $("#tl").insertAdjacentHTML("afterbegin", `<button class="pl tkto" data-a="tkother" title="${L("换到另一边", "Switch sides", "反対側に切り替え")}" aria-label="${L(`这句给「${name}」，点一下换到另一边`, `This goes to ${name}. Click to switch sides`, `送信先は「${name}」。押すと反対側へ`)}">${I(meta(id).i)}<span class="el">${name}</span></button>`);
    if (two()) ta.placeholder = L("发消息…", "Message…", "メッセージ…");
    if (S.att.some(a => a.i === "chat")) ta.placeholder = L("想让它做什么？", "What should it do?", "何をしてほしい？");
    else if (id === ASK) ta.placeholder = t.btw.length ? L("接着问…", "Ask more…", "続けて質問…") : L("问一句，不打断任务…", "Ask without interrupting…", "作業を止めずに質問…");
    else if (id === KID && !t.sent) ta.placeholder = L("换个什么做法？", "What would you try instead?", "どんな別案にする？");
    grow();
  };
  const send0 = send;
  send = function (text) {
    if (!mineNow()) return send0(text); const t = T(), ta = $("#say"), v = (text ?? ta.value).trim(); if (!v) return;
    ta.value = ""; $("#mn")?.remove(); S.mn = null;
    if (/^\/fork\b/.test(v)) return fork(""); if (/^\/export\b/.test(v)) return A.cmd("tk:export");
    if (cur() === ASK || /^\/btw\s+\S/.test(v)) { ask(v.replace(/^\/btw\s+/, "")); ta.focus(); return; }
    const att = S.att; S.att = [];
    if (cur() === KID) { if (t.sent) return toast(L("定样里只演示第一句", "This specimen shows the first message only", "この見本では最初の一言だけです")); t.sent = v; t.sentAtt = att; if (t.wt) kidGo(); else { t.phase = "ask"; draw(); bottom(); } return; }
    const m = { t: v, att }; t.more.push(m); draw(); bottom(); later(() => { m.ok = 1; draw(); bottom(); }, 800); ta.focus();
  };
  document.addEventListener("keydown", e => { if (e.key !== "Escape" || e.isComposing || !on() || cur() !== ASK || S.pop || S.mn || $("#say").value) return; e.preventDefault(); e.stopPropagation(); A.tkdrop(); }, true);

  /* ---- 各屏 ---- */
  const scene = (o = {}, id = MAIN, split) => {
    F().talk5 = { more: [], btw: [], step: 0, exp: "", fmt: "html", at: MAIN, ...o }; S.msgs = {};
    if (split && !narrow()) at([[["home", MAIN], MAIN], [[id], id]], { m: "m:signup", f: 1 }); else at([[["home", MAIN, ...(id !== MAIN ? [id] : [])], id]], { m: "m:signup" });
    end(MAIN); end(id);
  };
  const answered = (...q) => q.map(x => { const [a, r] = reply(x); return { q: x, a, r, s: "ok" }; });
  const TRY = () => L("换成下拉框，少占地方。", "Use a dropdown to save space.", "プルダウンにして、場所を取らないように。");
  batch("115-5", () => ({ n: L("分叉、旁问、导出", "Fork, side question, export", "分岐・質問・書き出し"), s: [
    ["talk-try", L("自己试", "Try it", "試す"), L("第 3 轮正在跑。右上角三个：旁问、分叉、更多；输入 / 也能找到。指到哪一轮，就能从哪一轮分", "Turn 3 is running. Top right: side question, fork, more. Typing / finds them too. Point at a turn to fork from it", "3 回目を実行中。右上に質問、分岐、その他。/ でも選べます。回にポインタを合わせるとそこから分岐"), () => scene()],
    ["fork-new", L("分叉", "Fork", "分岐"), L("点一下，新对话开在右边，原来那段留在左边照常跑，两边对着看。文件没动", "One click opens the new conversation on the right. The original stays on the left and goes on, side by side. No files change", "1 回押すと右に新しい会話。元の会話は左に残って続き、並べて見られます。ファイルは変わりません"), () => { scene(); fork(2); }],
    ["fork-turn", L("从某一轮分", "From a turn", "途中から"), L("指到那一轮，末尾出现「从这里分叉」；分过的地方留着名字，点它在右边打开", "Point at a turn and “Fork from here” appears at its end. A turn already forked keeps the name. Click it to open on the right", "回に合わせると末尾に「ここから分岐」。分岐済みの回には名前が残り、押すと右に開きます"), () => { scene({ show: 1, fork: 2, sent: TRY(), phase: "done", name: 1, wt: 1 }); const b = $("#main .foc .ct .sc"); if (b) b.scrollTop = 0; }],
    ["fork-both", L("两边要改同一处", "Same file", "同じファイル"), L("原来那段正在改同一个文件时才问，推荐用单独的文件夹；别的时候直接开始", "Asked only when the original is changing the same file. Its own folder is recommended. Otherwise it just starts", "元の会話が同じファイルを変更中のときだけ確認。専用フォルダがおすすめです"), () => scene({ fork: 2, kept: 1, sent: TRY(), phase: "ask" }, KID, 1)],
    ["fork-go", L("各做各的", "Each on its own", "それぞれ進む"), L("做完第一轮，名字自己换成这边在做的事。输入框两边共用，写着这句给哪一边，点一下就换", "After its first turn it is renamed after what it does. The message box is shared. It says which side gets the message, and a click switches", "最初の回が終わると内容に合わせて改名。入力欄は共用で、送信先を表示し、押すと切り替わります"), () => scene({ fork: 2, kept: 1, sent: TRY(), phase: "done", name: 1, wt: 1 }, KID, 1)],
    ["fork-alone", L("单独打开", "On its own", "単独で開く"), L("以后单独打开它时，前面几轮接着显示，淡一点；点中间那行回到原对话分出来的地方", "Opened on its own later, the earlier turns are shown, a little lighter. The line in the middle goes back to where it was forked", "あとで単独で開くと、前のやり取りも少し薄く表示。中央の行から分岐元へ戻れます"), () => scene({ fork: 2, kept: 1, sent: TRY(), phase: "done", name: 1, wt: 1 }, KID)],
    ["fork-gone", L("原对话没了", "Original deleted", "元の会話なし"), L("原对话删掉以后，这边照常能用，只写明前面看不到了", "Once the original is deleted this one still works. It only says the earlier turns can't be shown", "元の会話を削除しても使えます。以前の内容が見えないことだけ示します"), () => scene({ fork: 2, gone: 1, sent: TRY(), phase: "done", name: 1, wt: 1 }, KID)],
    ["btw-ask", L("旁问", "Side question", "質問"), L("在右边问，左边的任务照常往下走。问答不进对话，用的是这段对话选的模型", "Ask on the right while the task on the left goes on. Nothing enters the conversation. It uses this conversation's model", "右で質問し、左の作業は続きます。会話には入りません。モデルはこの会話と同じ"), () => { scene(); ask(QS().cap); }],
    ["btw-more", L("接着问，带进去", "Ask more, bring in", "続けて質問・取り込む"), L("能接着问；有用就带进对话，变成输入框上的一条材料，等你说要做什么。不要就按 Esc", "Ask more. If it helps, bring it in as material on the input and say what to do. Or press Esc", "続けて質問できます。役立つなら材料として入力欄へ。不要なら Esc"), () => scene({ step: 1, btw: answered(QS().cap, QS().next) }, ASK, 1)],
    ["btw-look", L("只能看", "Look only", "見るだけ"), L("在旁问里让它改东西，它不会动手，也不会弹批准", "Ask it to change something here and it won't, nor will it ask for approval", "ここで変更を頼んでも実行せず、許可も求めません"), () => scene({ step: 1, btw: answered(QS().cap, QS().chg) }, ASK, 1)],
    ["btw-fail", L("没答上来", "No answer", "回答なし"), L("模型没响应时只影响这一句，任务不受影响", "If the model does not respond, only this question fails. The task is unaffected", "モデルが応答しなくても、この質問だけの失敗です"), () => scene({ step: 1, btw: [{ q: QS().cap, s: "bad" }] }, ASK, 1)],
    ["export-pick", L("导出", "Export", "書き出し"), L("「更多」里换一面就选好格式，点一下就存，不弹窗", "Pick a format inside the same menu. One click saves it, with no dialog", "同じメニュー内で形式を選び、1 回で保存。ダイアログは出ません"), () => { scene({ exp: "pick" }); S.pop = "at|tkmore"; pops(); }],
    ["export-file", L("导出来的样子", "The file", "書き出した内容"), L("你说的话和回答全文，每一步一行；密钥遮住，命令的原始输出不放。右上角切两种格式看", "Your words and the replies in full, one line per step. Keys are hidden and raw command output is left out. Switch formats at the top right", "発言と回答は全文、作業は 1 行ずつ。キーは伏せ、コマンド出力は含みません。右上で形式を切替"), () => scene({}, FILE)]
  ] }));
})();
