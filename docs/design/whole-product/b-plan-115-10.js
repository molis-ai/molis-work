/* 115-10 能直接改的实施计划。计划在对话右边打开，和任务一样随时能收起，对话留在左边不动；每一步、它要动的代码、要你定的事放在一起；跳过、换顺序、改文字、写批注都在原处，按一次就执行。
   执行以后还是这一页，方框换成进度，点一步在左边看它的记录。手机上放不下两栏，计划是对话里的一个标签页。定下来的计划能存为文档。老代码现代化（115-11）用同一张页。全部是模拟数据。 */
(() => {
  document.head.insertAdjacentHTML("beforeend", `<style id="ip115">
.tbb .ln[data-id=ip]{display:none}
/* 页头：标题、一句话，状态另起一行 */
.ip{padding-top:6px}.ip h2{font-size:25px;line-height:1.35;font-weight:640;letter-spacing:-.012em;margin:0;text-wrap:balance}.ip .le{font-size:15px;line-height:1.7;color:var(--low);margin:8px 0 0;max-width:56ch}
.ip .sx{display:flex;align-items:center;gap:8px 12px;flex-wrap:wrap;margin:16px 0 0;font-size:14px;line-height:1.6;color:var(--ink);min-height:28px}.ip .sx .st{margin:0}
.ip h3{font-size:13px;font-weight:400;color:var(--low);margin:32px 0 6px;line-height:20px}
/* 摸清的事实：一行一条，出处靠右对齐 */
.ipk{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:0 24px;font-size:15px;line-height:24px}.ipk>div{grid-column:1/-1;display:grid;grid-template-columns:subgrid;align-items:baseline;padding:5px 0}.ipk small{font-size:13px;color:var(--low);text-align:right}
/* 步骤：方框、序号、文字各占一列；展开的内容跟文字对齐 */
.ips{margin:26px 0 0;display:grid;gap:2px}.ip h3+.ips{margin-top:0}
.ips>.s{display:grid;grid-template-columns:20px 22px minmax(0,1fr) auto;align-items:start;border-radius:12px;scroll-margin:80px}
.ips .c{width:20px;height:38px;display:grid;place-items:center}.ips .c i{width:16px;height:16px;border-radius:5px;box-shadow:inset 0 0 0 1.5px var(--line);display:grid;place-items:center;color:transparent;transition:background .14s,box-shadow .14s}.ips .c i svg.i{width:11px;height:11px}.ips .c[aria-checked=true] i{background:var(--ink);box-shadow:none;color:var(--paper)}.ips button.c:hover i{box-shadow:inset 0 0 0 1.5px var(--low)}.ips button.c[aria-checked=true]:hover i{box-shadow:none;opacity:.8}.ips .c .st{margin:0}
.ips .n{font-size:13px;line-height:38px;color:var(--low);text-align:center;font-variant-numeric:tabular-nums}
.ips .t{text-align:left;padding:7px 0 7px 4px;min-width:0;display:block;width:100%}.ips .t b{display:block;font-size:15px;line-height:24px;font-weight:560;overflow-wrap:anywhere}.ips .t small{display:block;font-size:13px;line-height:20px;color:var(--low);overflow-wrap:anywhere}.ips button.t b{text-decoration:underline;text-decoration-color:transparent;text-underline-offset:4px;transition:text-decoration-color .16s}.ips button.t:hover b,.ips button.t[aria-expanded=true] b{text-decoration-color:var(--line)}
.ips .off .t b,.ips .off button.t:is(:hover,[aria-expanded=true],:not(:hover)) b{color:var(--low);font-weight:400;text-decoration:line-through;text-decoration-color:var(--edge)}.ips .v{font-size:13px;line-height:38px;color:var(--low);padding-left:16px;white-space:nowrap}.ips .v .new{color:var(--accent)}
.ips .in{grid-column:3/-1;padding-left:4px;min-width:0}
.ips .ed{width:100%;border:0;outline:0;background:none;font:inherit;font-size:15px;line-height:24px;font-weight:560;padding:7px 0 7px 4px;color:var(--ink);box-shadow:inset 0 -1px 0 var(--line)}.ips .ed:focus{box-shadow:inset 0 -1.5px 0 var(--ink)}
/* 展开：左边一列说明，右边一列内容 */
.ipw{display:grid;grid-template-columns:60px minmax(0,1fr);gap:12px 16px;margin:4px 0 18px;animation:dnup .22s var(--ease)}.ipw>.k{font-size:13px;line-height:24px;color:var(--low)}.ipw>.w{min-width:0;font-size:14px;line-height:24px}.ipw .df{border-radius:10px;font-size:12.5px;padding:10px 0}.ipw .df div{padding:0 14px}.ipw .pa{font-size:13px;color:var(--low);display:block}.ipw .w>.pa+.df{margin-top:4px}.ipw .was{color:var(--low);text-decoration:line-through;text-decoration-color:var(--line)}
.ipn{width:100%;border:0;outline:0;background:var(--mist);border-radius:10px;font:inherit;font-size:14px;line-height:22px;padding:8px 12px;color:var(--ink);resize:none;display:block;field-sizing:content;min-height:38px}.ipn:focus{background:var(--paper);box-shadow:inset 0 0 0 1.5px color-mix(in srgb,var(--accent) 70%,transparent)}
.ipl{display:flex;gap:4px 18px;flex-wrap:wrap}.ipl button{font-size:13px;color:var(--low);min-height:28px;text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:4px}.ipl button:hover{color:var(--ink)}.ipl button:disabled{opacity:.45;text-decoration:none}
.ipe{width:100%;border:0;outline:0;background:none;font:inherit;color:inherit;padding:0;resize:none;display:block;field-sizing:content;line-height:24px;border-radius:4px}.ipe:hover{box-shadow:0 1px 0 var(--line)}.ipe:focus{box-shadow:0 1.5px 0 var(--ink)}
/* 写过的批注，和改完以后的回复 */
.ipm{margin:2px 0 12px;font-size:14px;line-height:22px;max-width:60ch}.ipm p{margin:0;overflow-wrap:anywhere}.ipm p+p{margin-top:2px}.ipm .who-t{color:var(--low);font-size:13px;margin-right:8px}
/* 要你定的：整页只有这一块有底色 */
.ipq{background:var(--mist);border-radius:14px;padding:14px 16px 10px;margin:4px 0 14px}.ipq .q{font-size:15px;line-height:24px;font-weight:600}.ipq .h{font-size:13px;line-height:20px;color:var(--low);margin:2px 0 0}.ipq .os{display:grid;grid-template-columns:16px max-content minmax(0,1fr);column-gap:12px;margin-top:4px}.ipq .o{grid-column:1/-1;display:grid;grid-template-columns:subgrid;align-items:start;text-align:left;padding:5px 0;min-height:34px}.ipq .o i{width:16px;height:16px;border-radius:50%;box-shadow:inset 0 0 0 1.5px var(--edge);margin-top:4px;background:var(--paper)}.ipq .o[aria-checked=true] i{box-shadow:inset 0 0 0 5px var(--ink)}.ipq .o:hover i{box-shadow:inset 0 0 0 1.5px var(--low)}.ipq .o[aria-checked=true]:hover i{box-shadow:inset 0 0 0 5px var(--ink)}.ipq .o b{font-weight:530;font-size:14px;line-height:24px}.ipq .o em{font-style:normal;font-size:12.5px;color:var(--low);margin-left:8px}.ipq .o small{font-size:13px;line-height:24px;color:var(--low);padding-left:8px}.ipq .o.w>span{grid-column:2/-1}.ipq .ipn{background:var(--paper);margin:2px 0 8px}.ipq .b{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0 6px}
.ips .c:disabled,.ipq .o:disabled{opacity:.5;cursor:default}
/* 最后一行：一个主按钮。步骤多时钉在输入框上面 */
.ipf{position:sticky;bottom:-42px;display:flex;align-items:center;gap:10px 12px;flex-wrap:wrap;margin:22px 0 -42px;padding:10px 0;background:var(--paper);z-index:2;font-size:13px;line-height:20px;color:var(--low)}.ipf::before{content:"";position:absolute;left:0;right:0;bottom:100%;height:16px;background:linear-gradient(transparent,var(--paper));pointer-events:none}.ipf::after{content:"";position:absolute;left:0;right:0;top:100%;height:96px;background:var(--paper)}.ipf .bt{min-height:32px;padding:0 14px}
.ipa{margin:6px 0 0 42px}.ipa .lk{font-size:13.5px;color:var(--low);min-height:32px;display:inline-flex;align-items:center;gap:8px}.ipa .lk:hover{color:var(--ink)}.ipa .lk svg.i{width:13px;height:13px}
/* 按 Tab 走到的东西不会停在钉住的按钮后面 */
.sc:has(.ipf){scroll-padding:16px 0 calc(var(--ftb,76px) + 90px)}
.pth:has(.ipd){box-sizing:border-box;max-width:calc(var(--pl,48px) + var(--mw,680px) + var(--pr,36px));width:100%}/* 右边那一栏：从上到下撑满，按钮钉在底边 */
.fc[data-id=ipside]{flex:1 1 auto}.fc[data-id=ipside].fold{flex:none}.fc[data-id=ipside] .hd{padding-left:26px}.fc[data-id=ipside] .sc{flex:1 1 auto;padding:6px 26px 20px}.fc .ip{container-type:inline-size;min-height:100%;display:flex;flex-direction:column}.fc .ip h2{font-size:22px}.fc .ip .le+.ips,.fc .ip .sx+.ips{margin-top:20px}.hd [data-a=ipside][aria-pressed=true]{box-shadow:none;background:var(--hov);font-weight:530}.fc .ipf{bottom:-20px;margin:auto 0 -20px;padding:16px 0}.fc .ipf::after{content:none}.fc .ipf .bt.p{box-shadow:none}.sc:has(.ipf){scroll-padding:16px 0 90px}
@container (max-width:540px){.ipq .os{grid-template-columns:16px minmax(0,1fr)}.ipq .o small{grid-column:2;padding:0;line-height:20px}.ipw{grid-template-columns:minmax(0,1fr);gap:2px}.ipw>.w{margin-bottom:10px}.ipk{grid-template-columns:minmax(0,1fr)}.ipk small{text-align:left}.ipw .pn1{display:none}}
.phone .ipw .pn1{display:none}
.pth .ipd{display:flex;gap:4px;margin:0 -10px 0 12px;flex:none}
/* 存成的文档：勾选清单 */
.ipdoc ul{list-style:none;padding:0;margin:0 0 20px}.ipdoc li{display:grid;grid-template-columns:18px minmax(0,1fr);gap:0 12px;padding:5px 0}.ipdoc li i{width:16px;height:16px;border-radius:5px;box-shadow:inset 0 0 0 1.5px var(--edge);margin-top:7px;display:grid;place-items:center;color:transparent}.ipdoc li.on i{background:var(--ink);color:var(--paper);box-shadow:none}.ipdoc li i svg.i{width:11px;height:11px}.ipdoc li small{grid-column:2;font-size:14px;line-height:1.7;color:var(--low)}.ipdoc li span{line-height:30px}
.phone .ip h2{font-size:22px}.phone .ips .c{height:44px}.phone .ips .n,.phone .ips .v{line-height:44px}.phone .ips .t{padding:10px 0 10px 4px}.phone .ips .in{grid-column:1/-1;padding-left:0}.phone .ipw{grid-template-columns:minmax(0,1fr);gap:2px}.phone .ipw>.w{margin-bottom:10px}.phone .ipl button,.phone .ipq .o{min-height:44px}.phone .ipq .os{grid-template-columns:16px minmax(0,1fr)}.phone .ipq .o small{grid-column:2;padding:0;line-height:20px}.phone .ipq .o{padding:8px 0}.phone .ipf{gap:8px}.phone .ipf .bt{min-height:44px;flex:1 1 auto}.phone .ipf>span{flex:1 0 100%;order:-1}.phone .ipa{margin-left:0}.phone .ipa .lk{min-height:44px}.phone .ipk{grid-template-columns:minmax(0,1fr)}.phone .ipk small{text-align:left}.phone .pth .who-t{display:none}.phone .ipn{font-size:16px}
.still .ipw{animation:none!important}@media(prefers-reduced-motion:reduce){.ipw{animation:none!important}}
@media(hover:none){.ips button.t b{text-decoration-color:var(--line)}}
</style>`);

  const ID = "code:ip", OLD = "code:ipo", DOC = "doc:ip", D = () => F().ip, on = () => !!F().ip, here = () => (D().set === "old" ? OLD : ID);
  const SIDE = "ipside", phone = () => kind() === "phone", seen = () => isUp(SIDE) || showing(ID) || showing(OLD) || showing("plan:signup");
  /* 开着计划时右边占到接近一半；自己拖过的宽度各记各的 */
  { let w = S.sw; Object.defineProperty(S, "sw", { configurable: true, get: () => isUp(SIDE) && on() ? D().w || W() * .45 : w, set: v => { if (isUp(SIDE) && on()) D().w = v; else w = v; } }); }
  const later = (f, ms) => { const d = D(); setTimeout(() => { if (D() === d && seen()) f(d); }, still() ? 0 : ms); };
  const focus = q => requestAnimationFrame(() => $(q)?.focus({ preventScroll: true }));
  const lk = (t, a, v = "", x = "") => `<button data-a="${a}" data-v="${esc(v)}" ${x}>${t}</button>`;
  const code = d => `<div class="df">${d.map(([c, t]) => `<div class="${c}">${esc(t)}</div>`).join("")}</div>`;
  const line = (p, n) => `<span class="pa">${p} · ${n}<span class="pn1"> · ${L("加的部分是大致写法", "added lines are a sketch", "追加行は概略です")}</span></span>`, L8 = (a, b) => b ? L(`${a}–${b} 行`, `lines ${a}–${b}`, `${a}–${b} 行目`) : L(`${a} 行`, `line ${a}`, `${a} 行目`);

  /* ---- 计划的内容 ---- */
  const SETS = {
    sign: () => ({
      t: L("让观众自己选场次", "Let people pick a session", "上映回を自分で選べるようにする"),
      lead: L("报名页现在只认 19:00 一场。改完三场都能选，已经报名的人不受影响。", "The signup page only knows the 19:00 show. After this, people can pick any of three, and existing signups stay as they are.", "申込ページは現在 19:00 の回だけです。変更後は 3 回から選べ、既存の申込はそのままです。"),
      s: {
        a: { t: L("场次写在一处", "Keep the sessions in one place", "上映回を 1 か所にまとめる"), f: "src/screenings.ts", ac: L("14:00、17:00、19:00 只在这一个文件里写。", "14:00, 17:00 and 19:00 are written in this one file only.", "14:00、17:00、19:00 の記載はこのファイルだけ。"),
          d: ["src/screenings.ts", L8(8, 10), [["o", "  export const saturday = {"], ["d", '-   show: "19:00",'], ["a", '+   sessions: ["14:00", "17:00", "19:00"],'], ["o", "  };"]]] },
        b: { t: L("报名页加上场次选择", "Add a session picker to the signup page", "申込ページに回の選択を追加"), f: "src/signup.tsx", ac: L("选了哪一场，确认短信里写的就是哪一场。", "The confirmation text names the session that was picked.", "確認 SMS に、選んだ回が書かれている。"),
          d: ["src/signup.tsx", L8(31), [["d", "- <SignupForm onSubmit={save} />"], ["a", "+ <SessionPicker sessions={saturday.sessions} />"], ["a", "+ <SignupForm session={picked} onSubmit={save} />"]]] },
        c: { t: L("处理满员的场次", "Handle a full session", "満席の回の扱い"), f: L("src/signup.ts，新建 src/waitlist.ts", "src/signup.ts, new src/waitlist.ts", "src/signup.ts、新規 src/waitlist.ts"), ac: L("第 51 个人报名时进入排队，有人退订就按顺序补上。", "Person 51 joins a queue and moves up in order when someone cancels.", "51 人目は待機に入り、キャンセルが出たら順に繰り上がる。"), ac2: L("第 51 个人报名时进入排队，有人退订就按顺序补上，名单显示在报名表里，不发短信。", "Person 51 joins a queue and moves up in order when someone cancels. The list shows in the signup table. No text is sent.", "51 人目は待機に入り、キャンセルが出たら順に繰り上がる。名簿は申込表に表示し、SMS は送らない。"),
          d: ["src/signup.ts", L8(18, 20), [["o", "  if (session.taken >= session.max) {"], ["d", "-   return refuse();"], ["a", "+   return joinQueue(session.id, person);"], ["o", "  }"]]],
          q: { t: L("满员以后怎么办？", "What happens when a session is full?", "満席になったらどうしますか？"), o: [
            ["w", L("收候补", "Take a waiting list", "キャンセル待ちにする"), L("有人退订就按顺序补上。要多写一个文件。", "People move up in order when someone cancels. Needs one more file.", "キャンセルが出たら順に繰り上げ。ファイルが 1 つ増えます。"), 1],
            ["x", L("直接关掉报名", "Close signup", "受付を締め切る"), L("改动最少。之后有人退订，空出的位子没人知道。", "The smallest change. Nobody learns of a seat that opens later.", "変更は最小。後で空いた席は誰にも伝わりません。")]] } },
        d: { t: L("删掉旧的单场字段", "Remove the old single-show field", "古い 1 回用の項目を削除"), f: L("src/signup.tsx，另有 2 处用到", "src/signup.tsx, used in 2 more places", "src/signup.tsx、ほか 2 か所で使用"), ac: L("代码里搜不到 form.show。", "A search for form.show finds nothing.", "form.show を検索しても見つからない。"),
          d: ["src/signup.tsx", L8(12), [["d", '- const show = form.show ?? "19:00";']]] },
        e: { t: L("补测试", "Add tests", "テストを追加"), f: "tests/signup.test.ts", ac: L("满员、退订、两人同时抢最后一位，都有用例。", "Full, cancelled, and two people taking the last seat are all covered.", "満席、キャンセル、最後の 1 席の同時申込を網羅。"), ac2: L("满员、退订、两人同时抢最后一位，都有用例，并确认不会发出短信。", "Full, cancelled, and two people taking the last seat are all covered, and no text goes out.", "満席、キャンセル、最後の 1 席の同時申込を網羅し、SMS が送られないことも確認。"),
          d: ["tests/signup.test.ts", L("新增", "new", "新規"), [["a", L('+ test("满员以后进入排队", async () => {', '+ test("joins the queue once full", async () => {', '+ test("満席なら待機に入る", async () => {')]]] }
      }, ord: "abcde" }),
    old: () => ({
      t: L("换掉旧海报页", "Replace the poster page", "古いポスターページの置き換え"),
      lead: L("2019 年写的，只有一个人改过。分 3 步换，每步都和旧页对过再继续。", "Written in 2019 and touched by one person. It goes in 3 steps, each compared with the old page before the next.", "2019 年に書かれ、変更したのは 1 人だけ。3 ステップに分け、毎回旧ページと照合してから次へ進みます。"),
      know: [[L("从 posters.json 读 48 张海报", "Reads 48 posters from posters.json", "posters.json から 48 枚を読む"), L("posters.js 12 行，路径写死了 3 处", "posters.js line 12, path hard-coded in 3 places", "posters.js 12 行目、パスの直書き 3 か所")], [L("一年一页，共 12 页", "One page a year, 12 pages", "1 年 1 ページ、全 12 ページ"), L("posters.js 41 行", "posters.js line 41", "posters.js 41 行目")], [L("点开海报能放大", "A poster opens larger", "ポスターを拡大表示できる"), L("手机上关不掉", "can't be closed on a phone", "スマートフォンでは閉じられない")]],
      s: {
        a: { t: L("读取海报", "Reading the posters", "ポスターの読み込み"), f: L("48 张海报逐张对照", "Compare all 48 posters", "48 枚を 1 枚ずつ照合"), ac: L("48 张的名字、年份和图片都和旧页一样。", "Names, years and images of all 48 match the old page.", "48 枚の名前、年、画像が旧ページと一致。"), d: ["public/posters.js", L8(12), [["d", '- const all = load("/data/posters.json");'], ["a", "+ export const posters = readPosters(POSTERS_FILE);"]]] },
        b: { t: L("按年份分页", "Pages by year", "年ごとのページ分け"), f: L("12 个年份逐页对照", "Compare all 12 years", "12 年分をページごとに照合"), ac: L("每一年的张数和顺序都和旧页一样。", "The count and order in every year match the old page.", "各年の枚数と順番が旧ページと一致。"), d: ["public/posters.js", L8(41, 42), [["d", "- const year = query.year || latest;"], ["d", "- show(all.filter(p => p.y == year));"], ["a", "+ <YearPages posters={posters} />"]]],
          q: { t: L("带 ?year= 的旧地址还要能打开吗？", "Should old addresses with ?year= still open?", "?year= 付きの古いアドレスは開けるままにしますか？"), h: L("代码里没有地方用它。别的网站有没有链过来，从这里查不到，所以没有推荐。", "Nothing in the code uses it. Whether other sites link to it can't be checked from here, so there is no recommendation.", "コード内では使われていません。外部サイトからのリンクはここでは確認できないため、推奨はありません。"), o: [["k", L("要，自动转到新地址", "Yes, send them to the new address", "はい、新しいアドレスへ転送する"), ""], ["r", L("不要", "No", "いいえ"), ""]] },
          stop: { t: L("2021 年少了 1 张", "2021 is missing 1 poster", "2021 年が 1 枚少ない"), h: L("旧页显示 5 张，新页 4 张。旧页把《夏夜》算了两次。", "The old page shows 5, the new one 4. The old page counts “Summer Night” twice.", "旧ページは 5 枚、新ページは 4 枚。旧ページは「夏の夜」を 2 回数えています。"), o: [["n", L("按新页的 4 张", "Keep the 4 on the new page", "新ページの 4 枚にする")], ["o", L("和旧页保持一样", "Match the old page", "旧ページに合わせる")]] } },
        c: { t: L("放大查看", "The larger view", "拡大表示"), f: L("三种宽度截图对照", "Compare screenshots at three widths", "3 つの幅でスクリーンショットを照合"), ac: L("三种宽度的截图和旧页一样，手机上能关掉。", "Screenshots at three widths match, and it closes on a phone.", "3 つの幅で旧ページと一致し、スマートフォンでも閉じられる。"), d: ["public/posters.js", L8(77), [["d", '- box.onclick = () => box.classList.add("big");'], ["a", "+ <PosterViewer onClose={close} />"]]] }
      }, ord: "abc" })
  };
  const P0 = () => SETS[D().set](), name = k => D().ti[k] ?? (k[0] === "u" ? "" : P0().s[k].t);
  const live = () => D().ord.filter(k => !D().off[k]), notes = () => D().ord.filter(k => D().note[k]?.trim());
  const open1 = () => live().filter(k => P0().s[k]?.q && !D().pick[k]), noRec = () => open1().filter(k => !P0().s[k].q.o.some(o => o[3]));
  const before = () => D().k === "ready" || D().k === "new" || D().k === "stale";

  /* ---- 零件 ---- */
  const ask = (k, q) => {
    const d = D(), cur = d.pick[k] || (q.o.find(o => o[3]) || [""])[0], lock = !before() && !(d.k === "going" && d.at[k] === "you"), own = L("都不合适，写一句", "Neither, I'll write my own", "どちらでもない。自分で書く");
    const now = d.k === "going" && d.at[k] === "you" && !d.pick0; if (!now && (d.k === "going" || d.k === "done" || d.k === "away")) { const o = q.o.find(o => o[0] === cur); return `<div class="ipm"><p><span class="who-t">${q.t}</span>${cur === "own" ? esc(d.own[k] || "") : o ? o[1] : L("还没定", "Not decided", "未定")}</p></div>`; }
    return `<div class="ipq" role="radiogroup" aria-label="${esc(q.t)}"><div class="q">${q.t}</div>${q.h ? `<p class="h">${q.h}</p>` : ""}<div class="os">${[...q.o, ["own", own, ""]].map(([v, t, s, r]) => `<button class="o ${s ? "" : "w"}" role="radio" aria-checked="${cur === v}" data-a="ippick" data-v="${k}|${v}" ${lock ? "disabled" : ""}><i></i><span><b>${t}</b>${r ? `<em>${L("推荐", "Recommended", "推奨")}</em>` : ""}</span>${s ? `<small>${s}</small>` : ""}</button>`).join("")}</div>${cur === "own" ? `<textarea class="ipn" rows="1" data-ipown="${k}" aria-label="${own}" ${lock ? "disabled" : ""}>${esc(d.own[k] || "")}</textarea>` : ""}${now ? `<div class="b">${bt(L("确定，接着做", "Confirm and continue", "決定して続ける"), "ipgoon", `${k}|pick`, "s p", cur ? "" : "disabled")}</div>` : ""}</div>`;
  };
  const STUCK = () => ({
    unsure: { t: L("结果未确认", "Outcome not confirmed", "結果が未確認です"), h: L("跑 pnpm db:migrate 时 Molis 退出了，不知道跑完没有。先看一眼数据库，再决定。", "Molis quit while pnpm db:migrate was running, so it is not known whether it finished. Check the database first.", "pnpm db:migrate の実行中に Molis が終了し、完了したか分かりません。データベースを確認してから決めてください。"), o: [["ok", L("确认已完成", "Confirm done", "完了として確定")], ["again", L("重新执行这一步", "Run this step again", "このステップを再実行")]] },
    fail: { t: L("pnpm test signup 未通过", "pnpm test signup failed", "pnpm test signup が不合格"), h: L("改了 2 次还是没过：退订以后，名额没有放出来。", "Still failing after 2 fixes: the seat does not open up after a cancellation.", "2 回直しても不合格：キャンセル後に席が空きません。"), o: [["again", L("让它接着修", "Have it keep fixing", "続けて直してもらう")], ["ok", L("跳过失败的步骤", "Skip failed step", "失敗したステップをスキップ")]] }
  });
  const halt = (k, s) => `<div class="ipq"><div class="q">${s.t}</div><p class="h">${s.h}</p><div class="b">${s.o.map(([v, t]) => bt(t, "ipgoon", `${k}|${v}`, "s")).join("")}</div></div>`;
  const acText = k => D().ac[k] ?? (D().set === "sign" && (D().k === "new" || D().v2) && P0().s[k]?.ac2 || P0().s[k]?.ac || "");
  const acOf = (k, edit) => edit ? `<textarea class="ipe" rows="1" data-ipac="${k}" aria-label="${L("完成条件", "Done when", "完了条件")}" placeholder="${L("怎样算完成，可以不写", "How to tell it is done (optional)", "完了の目安（任意）")}">${esc(acText(k))}</textarea>` : esc(acText(k));
  const inside = (k, i) => {
    const d = D(), s = P0().s[k], edit = before() || (d.k === "going" && !d.at[k] && !d.off[k]), w = (a, c) => `<div class="k">${a}</div><div class="w">${c}</div>`;
    const NT = d.k === "going" ? L("补充", "Add", "補足") : L("批注", "Note", "コメント"), chg = d.k === "new" && s?.ac2, AC = D().set === "old" ? L("怎么核对", "How to check", "照合方法") : L("完成条件", "Done when", "完了条件");
    const ta = edit ? `<textarea class="ipn" rows="1" data-ipnote="${k}" placeholder="${d.k === "going" ? L("写一句，回车发给 Coding", "Write a line, Enter sends it to Coding", "1 文書いて Enter で Coding に送る") : L("哪里要改，写一句", "Say what to change", "直してほしい点を書く")}" aria-label="${L("批注", "Note", "コメント")}">${esc(d.note[k] || "")}</textarea>` : "";
    const ops = edit && d.k !== "going" ? `<div class="ipl">${lk(L("改文字", "Edit text", "文字を編集"), "iped", k)}${lk(L("上移", "Move up", "上へ移動"), "ipmv", k + "|-1", i ? "" : "disabled")}${lk(L("下移", "Move down", "下へ移動"), "ipmv", k + "|1", i < d.ord.length - 1 ? "" : "disabled")}</div>` : edit ? `<div class="ipl">${lk(L("改文字", "Edit text", "文字を編集"), "iped", k)}${lk(L("跳过", "Skip", "スキップ"), "ipck", k)}<span class="low" style="font-size:13px;line-height:28px">${L("跳过后不能恢复", "Skipping can't be undone", "スキップは元に戻せません")}</span></div>` : "";
    if (!s) return `<div class="ipw">${w(AC, acOf(k, edit))}${w(NT, ta + ops)}</div>`;
    return `<div class="ipw">${w(AC, `${chg ? `<div class="was">${s.ac}</div>` : ""}${acOf(k, edit)}`)}${w(L("代码", "Code", "コード"), d.k === "away" ? `<span class="low">${L("代码在「工作室 Mac」上，这里看不到。", "The code is on “Studio Mac” and can't be shown here.", "コードは「スタジオ Mac」にあり、ここでは表示できません。")}</span>` : line(s.d[0], s.d[1]) + code(s.d[2]))}${ta ? w(NT, ta + ops) : ""}</div>`;
  };
  const step = (k, i) => {
    const d = D(), s = P0().s[k], off = !!d.off[k], at = d.at[k], x = d.x === k, run = d.k === "going" || d.k === "done", ro = d.k === "away" || d.k === "redo";
    const box = run && !off ? `<span class="c">${at === "no" ? `<span class="st no" role="img" aria-label="${L("没做成", "Not finished", "未完了")}" style="color:var(--bad)">${I("x")}</span>` : st(at || "")}</span>` : run || d.k === "away" ? `<span class="c"></span>` : `<button class="c" role="checkbox" aria-checked="${!off}" aria-label="${esc(L(`执行这一步：${name(k)}`, `Do this step: ${name(k)}`, `このステップを実行：${name(k)}`))}" data-a="ipck" data-v="${k}" ${ro ? "disabled" : ""}><i>${I("check")}</i></button>`;
    const small = s ? s.f : L("你添加的", "Added by you", "あなたが追加"), note = d.note[k]?.trim(), reply = d.k === "new" && k === "c";
    const v = off ? L("跳过", "Skipped", "スキップ") : d.k === "new" && s?.ac2 ? `<span class="new">${L("有修改", "Changed", "変更あり")}</span>` : d.k === "stale" && k === "b" ? L("代码已变", "Code changed", "コードに変更あり") : "";
    const title = d.ed === k ? `<input class="ed" data-iped="${k}" value="${esc(name(k))}" aria-label="${L("步骤", "Step", "ステップ")}" autocomplete="off">` : `<button class="t" data-a="ipx" data-v="${k}" aria-expanded="${x}"><b>${esc(name(k))}</b><small>${small}</small></button>`;
    return `<div class="s ${off ? "off" : ""}" data-ip="${k}">${box}<span class="n">${i + 1}</span>${title}<span class="v">${v}</span>${d.stuck?.[0] === k ? `<div class="in">${halt(k, d.stuck[1] === "stop" ? s.stop : STUCK()[d.stuck[1]])}</div>` : s?.q && !off ? `<div class="in">${ask(k, s.q)}</div>` : ""}${reply ? `<div class="in"><div class="ipm"><p><span class="who-t">${L("你的批注", "Your note", "あなたのコメント")}</span>${esc(d.said)}</p><p><span class="who-t">${L("已改", "Changed", "変更済み")}</span>${L("去掉了发短信，候补名单放进报名表。补测试那一步跟着改了。", "No texts are sent. The waiting list goes in the signup table, and the tests step changed to match.", "SMS 送信をやめ、待機名簿は申込表に入れます。テストのステップも合わせて変更しました。")}</p></div></div>` : ""}${note && !x ? `<div class="in"><div class="ipm"><p><span class="who-t">${L("你的批注", "Your note", "あなたのコメント")}</span>${esc(note)}</p></div></div>` : ""}${x ? `<div class="in">${inside(k, i)}</div>` : ""}</div>`;
  };
  const GO = () => { const n = live().length; return L(`执行这 ${n} 步`, n === 1 ? "Run this step" : `Run these ${n} steps`, `この ${n} ステップを実行`); };
  const foot1 = () => {
    const d = D(), n = live().length, m = notes().length, u = open1().length, nr = noRec().length, old = d.set === "old";
    if (d.k === "away") return `<div class="ipf"><span>${L("在「工作室 Mac」上执行和修改。这里只能看。", "Run or change it on “Studio Mac”. It is read-only here.", "実行と変更は「スタジオ Mac」で行います。ここでは閲覧のみです。")}</span></div>`;
    if (d.k === "redo") return `<div class="ipf">${bt(L("停止", "Stop", "停止"), "ipstop", "", "")}</div>`;
    if (d.k === "done") return "";
    if (d.k === "going") { const w = d.ord.findIndex(k => d.at[k] === "you" || d.at[k] === "no"), left = live().filter(k => d.at[k] !== "ok").length; return d.stop ? `<div class="ipf">${bt(L(`继续执行剩下的 ${left} 步`, `Continue with the remaining ${left}`, `残り ${left} ステップを続行`), "ipgoon", "|stop", "p")}<span>${L("你停止了执行。没开始的步骤还能改", "You stopped it. Steps that have not started can still be changed", "実行を停止しました。未開始のステップは変更できます")}</span></div>` : `<div class="ipf"><span>${w >= 0 ? L(`停在第 ${w + 1} 步，等你决定。`, `Stopped at step ${w + 1}, waiting for you.`, `ステップ ${w + 1} で停止し、判断を待っています。`) : L("没开始的步骤还能改。", "Steps that have not started can still be changed.", "未開始のステップはまだ変更できます。")}</span></div>`; }
    const why = !n ? L("至少保留一步", "Keep at least one step", "1 ステップ以上残してください") : m ? L(`${m} 条批注`, `${m} note${m > 1 ? "s" : ""}`, `コメント ${m} 件`) : nr ? L("有 1 处没定，做到第 2 步会停下来问你", "1 question is open. It stops at step 2 to ask you", "未定が 1 件あります。ステップ 2 で止まって確認します") : u ? L("有 1 处要你定，没选就按推荐的做", "1 question for you. Left alone, the recommended choice is used", "確認が 1 件あります。選ばなければ推奨どおりに進めます") : "";
    return `<div class="ipf">${m ? bt(L("按批注修改计划", "Revise from notes", "コメントに沿って修正"), "ipback", "", "p") + bt(GO(), "iprun", "", "", n ? "" : "disabled") : bt(GO(), "iprun", "", "p", n ? "" : "disabled")}${why ? `<span>${why}</span>` : ""}</div>`;
  };
  const PAGE = () => {
    const d = D(), p = P0(), say = d.k === "redo" ? `<span class="st run"></span>${L("正在按批注修改。改好以前，这里还是原来的计划。", "Revising from your notes. Until it is done, this is still the earlier plan.", "コメントに沿って修正中。完了するまでは元の計画を表示します。")}` : d.k === "new" ? L("按你的批注改了第 3 步和第 5 步。", "Steps 3 and 5 changed from your note.", "コメントに沿ってステップ 3 と 5 を変更しました。") : d.k === "stale" ? `${L("写计划以后，src/signup.tsx 有改动。第 2 步的内容可能对不上。", "src/signup.tsx changed after the plan was written. Step 2 may no longer match.", "計画の作成後に src/signup.tsx が変更されました。ステップ 2 が合わない可能性があります。")}${bt(L("重新规划", "Plan again", "計画し直す"), "ipagain", "", "s")}` : "";
    return `<div class="ip"><h2>${p.t}</h2><p class="le">${p.lead}</p>${say ? `<div class="sx" role="status">${say}</div>` : ""}${p.know ? `<h3>${L("它现在做的事", "What it does today", "現在の動作")}</h3><div class="ipk">${p.know.map(([a, b]) => `<div><span>${a}</span><small>${b}</small></div>`).join("")}</div><h3>${L("分 3 步换", "Three steps", "3 ステップで置き換え")}</h3>` : ""}<div class="ips">${d.ord.map(step).join("")}</div>${before() ? `<div class="ipa">${d.add ? `<input class="tx soft" id="ip-add" autocomplete="off" placeholder="${L("要多做什么，写一句，回车添加", "Say what else to do, then Enter", "追加する作業を書いて Enter")}" aria-label="${L("添加步骤", "Add step", "ステップを追加")}">` : `<button class="lk" data-a="ipadd">${I("plus")}${L("添加步骤", "Add step", "ステップを追加")}</button>`}</div>` : ""}${foot1()}</div>`;
  };

  /* ---- 对话 ---- */
  const LIVE = () => [L("在看 signup.tsx", "Reading signup.tsx", "signup.tsx を確認中"), L("在看 screenings.ts", "Reading screenings.ts", "screenings.ts を確認中"), L("在查哪里用到 form.show", "Finding where form.show is used", "form.show の使用箇所を検索中"), L("在写计划", "Writing the plan", "計画を作成中")];
  const proc = (t, m) => `<div class="dnp"><button data-a="toast" data-v="${L("定样里不演示这一步", "Not part of this specimen", "この見本では省略しています")}" aria-expanded="false">${I("dnr")}<span class="el">${t}</span><span class="t">${m}</span></button></div>`;
  const run1 = t => `<div class="dnp live" role="status"><span class="st run"></span><span class="w">${t}</span></div>`;
  const an = (t, more = "") => `<div class="an">${who(3)}<span class="b">${WHOS()[3][0]}</span><div class="ans"><div class="dna">${t}</div>${more}</div></div>`;
  const TALK = () => {
    const d = D(), old = d.set === "old", me = `<div class="me">${old ? L("/plan 换掉旧的海报页，行为别变。", "/plan Replace the old poster page without changing what it does.", "/plan 古いポスターページを、動作を変えずに置き換えて。") : L("/plan 报名页改成能选场次，三场都要。", "/plan Let people pick a session on the signup page, all three shows.", "/plan 申込ページで 3 回すべてから選べるようにして。")}</div>`;
    if (d.k === "play" && d.n < LIVE().length) return me + run1(LIVE()[d.n]);
    if (d.k === "fail") return me + proc(L("看了 6 个文件", "Read 6 files", "6 ファイルを確認"), L("1 分钟", "1 min", "1 分")) + an(L("计划没写出来：模型服务没有回应，试了 3 次。没有改动任何文件。", "The plan could not be written. The model service did not answer after 3 tries. No files were changed.", "計画を作成できませんでした。モデルサービスが 3 回とも応答しませんでした。ファイルは変更していません。"), `<div class="dnf" style="margin-left:0">${bt(L("再试一次", "Try again", "もう一度"), "ipplay", "", "s")}</div>`);
    const n = d.ord.length, first = old ? L("摸清了。分 3 步换，每步都和旧页对过再继续。旧地址还要不要能打开，得你来定。", "Surveyed. It goes in 3 steps, each compared with the old page first. Whether old addresses should still open is for you to decide.", "調査が終わりました。3 ステップに分け、毎回旧ページと照合します。古いアドレスを残すかどうかは、判断をお願いします。") : L("要改 4 个文件，再补测试。满员以后怎么办要你定，我建议收候补。", "It touches 4 files, plus tests. What happens when a session is full is for you to decide. I suggest a waiting list.", "4 ファイルの変更とテストの追加です。満席時の扱いは判断が必要です。キャンセル待ちを勧めます。");
    const out = me + proc(old ? L("看了 9 个文件", "Read 9 files", "9 ファイルを確認") : L("看了 6 个文件", "Read 6 files", "6 ファイルを確認"), L("1 分钟", "1 min", "1 分")) + an(first, `<div class="dnf" style="margin-left:0">${bt(L("查看计划", "See the plan", "計画を見る"), "ipopen", "", (d.k === "play" || before()) && !isUp(SIDE) ? "s p" : "s")}<span class="low">${L(`${old ? 3 : n} 步，1 处要你定`, `${old ? 3 : n} steps, 1 question for you`, `${old ? 3 : n} ステップ、確認 1 件`)}</span></div>`);
    const back = d.said ? `<div class="me">${L("按批注修改计划。", "Revise the plan from my notes.", "コメントに沿って計画を修正して。")}\n${L("第 3 步：", "Step 3: ", "ステップ 3：")}${esc(d.said)}</div>` + (d.k === "redo" ? run1(L("在改计划", "Revising the plan", "計画を修正中")) : an(L("改好了，第 3 步和第 5 步有修改。", "Done. Steps 3 and 5 changed.", "修正しました。ステップ 3 と 5 に変更があります。"))) : "";
    const go = d.k === "going" || d.k === "done" ? `<div class="me">${L(`执行计划「${P0().t}」，${live().length} 步。`, `Run the plan “${P0().t}”, ${live().length} steps.`, `計画「${P0().t}」を実行、${live().length} ステップ。`)}</div>` + (d.k === "going" && d.stop ? `<p class="low sm">${L("你停止了执行", "You stopped it", "実行を停止しました")}</p>` : d.k === "going" && d.stuck && d.stuck[1] !== "stop" ? an(d.stuck[1] === "fail" ? L("停在第 5 步：测试改了 2 次还是没过。", "Stopped at step 5: the tests still fail after 2 fixes.", "ステップ 5 で停止：2 回直してもテストが不合格です。") : L("停在第 3 步：有一条命令不知道跑完没有，要你看一眼。", "Stopped at step 3: one command may or may not have finished. Please check.", "ステップ 3 で停止：完了したか不明なコマンドがあります。確認してください。")) : d.k === "going" && !d.ord.some(k => d.at[k] === "you") ? run1(name(live().find(k => d.at[k] === "run") || live()[0])) : d.k === "going" && !d.stuck ? an(L("停在第 2 步：旧地址还要不要能打开，要你定。", "Stopped at step 2: please decide whether old addresses should still open.", "ステップ 2 で停止：古いアドレスを残すか決めてください。")) : d.k === "going" ? an(L("停在第 2 步：2021 年少了 1 张海报，要你定按哪边。", "Stopped at step 2: 2021 is missing 1 poster. Please decide which side to follow.", "ステップ 2 で停止しました。2021 年のポスターが 1 枚少なく、どちらに合わせるか判断が必要です。")) : "") : "";
    const sup = d.sup.map(([k, t]) => `<div class="me">${L(`第 ${d.ord.indexOf(k) + 1} 步：`, `Step ${d.ord.indexOf(k) + 1}: `, `ステップ ${d.ord.indexOf(k) + 1}：`)}${esc(t)}</div>`).join("");
    return out + back + go + sup;
  };
  const tasks = () => { const d = D(), run = d && (d.k === "going" || d.k === "done"); return { items: [...(run ? d.ord.filter(k => !d.off[k]).map(k => T("ip" + k, d.at[k] || "", 3, esc(name(k)))) : []), { id: "ip", s: "no", w: 3, n: L("计划", "Plan", "計画") }] }; };
  const DOCB = () => { const d = D(); return d.k === "play" || d.k === "fail" || d.k === "redo" ? "" : d.doc ? bt(L("打开文档", "Open document", "文書を開く"), "ipdoc", "open", "s q") + (d.doc === 2 ? bt(L("再存一份", "Save again", "もう一度保存"), "ipdoc", "", "s q") : "") : bt(L("存为文档", "Save as document", "文書として保存"), "ipdoc", "", "s q"); };
  const path = k => `<nav class="pth" aria-label="${L("路径", "Path")}"><button class="el" data-a="vt" data-v="${k}|">${meta(k).t}</button><i>/</i><span class="el on" aria-current="page">${L("计划", "Plan", "計画")}</span><span class="sp"></span><span class="ipd">${DOCB()}</span></nav>`;
  /* 标题栏上的「计划」，和旁边的任务一样点一下开、再点一下收 */
  const TOG = () => { const d = D(); return d && !phone() && d.k !== "play" && d.k !== "fail" ? bt(L("计划", "Plan", "計画"), "ipside", "", "s q" + (isUp(SIDE) ? " on" : ""), `aria-pressed="${isUp(SIDE)}"`) : ""; };
  const talk = id => { const h = SUB(id, `${hd(id, (on() ? TOG() : "") + TBB())}<div class="sc"><div class="th dnt">${on() ? TALK() : ""}${msgs(id)}</div></div>`); return F().tbc?.[id] === "ip" ? h.replace(/<nav class="pth"[\s\S]*?<\/nav>/, () => path(id)) : h; };
  for (const [id, t, sub] of [[ID, () => L("场次选择", "Session picker", "回の選択"), "riverside/web · main"], [OLD, () => L("旧海报页", "Poster page", "ポスターページ"), "riverside/web · main"]]) { TB[id] = tasks; REG[id] = { meta: () => ({ t: t(), i: "code", list: "coding", sub, self: 1 }), render: talk }; }
  REG[SIDE] = { meta: () => ({ t: L("计划", "Plan", "計画"), place: "side" }), render: id => `${hd(id, on() ? DOCB() : "")}<div class="sc">${on() ? PAGE() : ""}</div>` };
  /* 窗口变窄变宽时，计划跟着换地方 */
  { const d0 = draw; draw = function () { if (on()) { const k = here(), d = D(); if (!phone() && isUp(SIDE) && !showing(k) && !showing("plan:signup")) { drop(SIDE); d.tuck = 1; } else if (!phone() && d.tuck && showing(k)) { d.tuck = 0; if (!isUp(SIDE)) lift(SIDE); } if (phone() && isUp(SIDE)) { drop(SIDE); tk(k); F().tbt[k] = [...new Set([...tk(k), "ip"])]; F().tbc[k] = "ip"; } else if (!phone() && (F().tbt?.[k] || []).includes("ip")) { F().tbt[k] = tk(k).filter(x => x !== "ip"); if (tc(k) === "ip") F().tbc[k] = ""; lift(SIDE); } } d0(); }; }
  RECS.ip = () => (on() ? PAGE() : "");
  /* 别的批次里单独开着的那一页，也换成新的样子 */
  REG["plan:signup"].render = id => { if (!on()) fill(); return `${hd(id)}<div class="sc"><div class="th">${PAGE()}</div></div>`; };
  /* 一步的记录照 115-7 的排法 */
  const REC1 = k => `<div class="dns seen"><h2>${esc(name(k))}</h2><p class="ac">${P0().s[k]?.ac || ""}</p><div class="dnw"><div class="k">${L("改了", "Changed", "変更")}</div><div class="c"><div class="dng"><div class="row"><span class="f">${P0().s[k]?.f || ""}</span><span class="v">+3 −1</span></div></div></div><div class="k">${L("它说", "It says", "回答")}</div><div class="c"><p class="sy">${L("做完了，和计划一致。", "Done, as planned.", "計画どおり完了しました。")}</p></div></div></div>`;
  for (const k of "abcde") RECS["ip" + k] = () => REC1(k);

  /* ---- 存成的文档 ---- */
  REG[DOC] = {
    meta: () => ({ t: SETS.sign().t, i: "doc", list: "pages", sub: L("已存", "Saved", "保存済み") }),
    render: id => {
      const d = D(), p = SETS.sign(), q = p.s.c.q, c = d?.snap || { ord: [...p.ord], off: {}, ti: {}, pick: {}, at: {}, v2: 0, own: {} }, nm = k => esc(c.ti[k] ?? p.s[k]?.t ?? ""), sel = c.pick.c || "w", li = k => `<li class="${c.at[k] === "ok" ? "on" : ""}"><i>${I("check")}</i><span>${nm(k)}</span>${p.s[k] ? `<small>${esc(c.ac?.[k] ?? (c.v2 ? p.s[k].ac2 || p.s[k].ac : p.s[k].ac))}<br>${p.s[k].f}</small>` : ""}</li>`, off = c.ord.filter(k => c.off[k]);
      return `${hd(id)}<div class="sc"><article class="doc ipdoc"><h1 contenteditable="true">${p.t}</h1><p contenteditable="true">${p.lead}</p>${c.off.c ? "" : `<h2>${L("定下来的", "Decided", "決まったこと")}</h2><p contenteditable="true">${q.t}<br>${sel === "own" ? esc(c.own.c || "") : q.o.find(o => o[0] === sel)[1] + L("。", ". ", "。") + q.o.find(o => o[0] === sel)[2]}</p>`}<h2>${L("步骤", "Steps", "ステップ")}</h2><ul>${c.ord.filter(k => !c.off[k]).map(li).join("")}</ul>${off.length ? `<h2>${L("这次不做", "Not this time", "今回は行わない")}</h2><p contenteditable="true">${off.map(nm).join(L("、", ", ", "、"))}</p>` : ""}<p class="low sm">${L("来自 Coding 的计划，13:20 存。之后计划再改，这里不会跟着变。", "From a Coding plan, saved 13:20. Later changes to the plan do not change this document.", "Coding の計画から 13:20 に保存。以後の計画の変更は、この文書には反映されません。")}</p></article></div>`;
    }
  };

  /* ---- 动作 ---- */
  const fill = (o = {}) => { F().ip = { k: "ready", set: "sign", n: 9, x: "", off: {}, ord: [...SETS[o.set || "sign"]().ord], pick: {}, own: {}, note: {}, ti: {}, ed: "", add: 0, at: {}, said: "", doc: 0, snap: null, v2: 0, u: 0, ac: {}, sup: [], stuck: null, stop: 0, tuck: 0, ...o }; };
  const dirty = () => { const d = D(); if (d.doc) d.doc = 2; };
  const save = () => { const d = D(); d.snap = JSON.parse(JSON.stringify({ ord: d.ord, off: d.off, ti: d.ti, pick: d.pick, own: d.own, at: d.at, ac: d.ac, v2: d.v2 || d.k === "new" ? 1 : 0 })); };
  const show1 = () => { if (phone()) goSub(here(), "ip"); else { S.side = [SIDE]; draw(); } };
  const reach = k => requestAnimationFrame(() => { const e = $(`[data-ip="${k}"]`), b = e?.closest(".sc"), f = b && $(".ipf", b); if (!e || !b) return; const over = e.getBoundingClientRect().bottom - ((f || $("#cap")).getBoundingClientRect().top - 20), top = e.getBoundingClientRect().top - b.getBoundingClientRect().top - 12; if (over > 0) b.scrollTo({ top: b.scrollTop + Math.min(over, Math.max(0, top)), behavior: still() ? "auto" : "smooth" }); });
  const up = () => requestAnimationFrame(() => { const b = $(".ip")?.closest(".sc"); if (b) b.scrollTop = 0; });
  A.ipopen = () => { const d = D(); if (d.k === "play") d.k = "ready"; show1(); up(); focus(".ips .t"); };
  A.ipside = () => { D().tuck = 0; if (isUp(SIDE)) { drop(SIDE); draw(); } else { show1(); up(); } focus("[data-a=ipside]"); };
  A.ipx = k => { const d = D(); if ((d.k === "going" || d.k === "done") && (d.at[k] === "ok" || d.at[k] === "run") && here() === ID) { if (!showing(ID)) open(ID); return goSub(ID, "ip" + k); } d.x = d.x === k ? "" : k; d.ed = ""; draw(); focus(`[data-a=ipx][data-v=${k}]`); if (d.x) reach(k); };
  A.ipck = k => { const d = D(); if (d.k === "going" && d.off[k]) return; d.off[k] = !d.off[k]; dirty(); draw(); focus(`.ips [data-a=ipck][data-v=${k}]`); };
  A.ippick = v => { const [k, o] = v.split("|"), d = D(); d.pick[k] = o; dirty(); draw(); focus(o === "own" ? `[data-ipown=${k}]` : `[data-a=ippick][data-v="${v}"]`); if (o === "own") reach(k); };
  A.iped = k => { const d = D(); d.ed = k; draw(); requestAnimationFrame(() => { const e = $(`[data-iped=${k}]`); e?.focus({ preventScroll: true }); e?.select(); }); };
  A.ipadd = () => { D().add = 1; draw(); focus("#ip-add"); };
  A.ipmv = v => {
    const [k, n] = v.split("|"), d = D(), i = d.ord.indexOf(k), j = i + +n; if (j < 0 || j >= d.ord.length) return;
    const was = new Map($$("[data-ip]").map(e => [e.dataset.ip, e.getBoundingClientRect().top])); [d.ord[i], d.ord[j]] = [d.ord[j], d.ord[i]]; dirty(); draw();
    if (!still()) $$("[data-ip]").forEach(e => { const y = was.get(e.dataset.ip) - e.getBoundingClientRect().top; if (y) e.animate([{ transform: `translateY(${y}px)` }, { transform: "none" }], { duration: 260, easing: "cubic-bezier(.2,.8,.2,1)" }); });
    focus(d.x === k ? `[data-a=ipmv][data-v="${k}|${n}"]:not(:disabled),[data-a=ipx][data-v=${k}]` : `[data-a=ipx][data-v=${k}]`);
  };
  A.ipback = () => { const d = D(), k = notes()[0]; Object.assign(d, { said: d.note[k].trim(), note: {}, k: "redo", x: "" }); dirty(); draw(); up(); later(() => { d.k = "new"; draw(); }, 2600); };
  A.ipstop = () => { const d = D(); d.k = "ready"; d.note = d.said ? { c: d.said } : {}; d.said = ""; draw(); };
  A.ipagain = () => { const d = D(); d.k = "redo"; draw(); later(() => { d.k = "ready"; draw(); }, 2200); };
  A.iprun = () => {
    const d = D(), l = live(), next = i => { if (D() !== d) return; if (i > 0) d.at[l[i - 1]] = "ok"; if (i >= l.length) { d.k = "done"; return draw(); } const s = P0().s[l[i]]; if (s?.q && !s.q.o.some(o => o[3]) && !d.pick[l[i]]) { d.at[l[i]] = "you"; draw(); reach(l[i]); return; } d.at[l[i]] = "run"; if (d.doc) d.doc = 2; draw(); if (i < 2 && !still()) later(() => next(i + 1), 2600); };
    d.v2 = d.v2 || d.k === "new" ? 1 : 0; Object.assign(d, { k: "going", x: "", ed: "", add: 0 }); F().plan = 1; next(0); up();
  };
  A.ipgoon = v => { const [k, o] = v.split("|"), d = D(), l = live(); if (o === "stop") { d.stop = 0; const n = l.find(x => d.at[x] !== "ok"); if (n) d.at[n] = "run"; } else if (o === "pick" || o === "again") { d.stuck = null; d.at[k] = "run"; } else { d.stuck = null; d.at[k] = "ok"; const n = l[l.indexOf(k) + 1]; if (n) d.at[n] = "run"; else d.k = "done"; } draw(); toast(L("记下了，接着做", "Noted, carrying on", "了解しました。続けます")); };
  A.ipdoc = v => { if (v === "open") return open(DOC); const d = D(); save(); d.doc = 1; draw(); toast(L(`已存为文档「${P0().t}」`, `Saved as document “${P0().t}”`, `文書「${P0().t}」として保存しました`), () => open(DOC), L("打开", "Open", "開く")); };
  A.ipplay = () => { const d = D(); Object.assign(d, { k: "play", n: still() ? 9 : 0 }); draw(); const go = () => { if (d.k !== "play") return; d.n++; draw(); if (d.n < LIVE().length) later(go, 1300); }; if (!still()) later(go, 1300); };

  document.addEventListener("input", e => { const s = e.target.dataset || {}; if (!on()) return; if (s.ipnote !== undefined) { const was = notes().length; D().note[s.ipnote] = e.target.value; if (was !== notes().length) { const f = $(".ipf"); if (f) f.outerHTML = foot1(); } } if (s.ipown !== undefined) D().own[s.ipown] = e.target.value; if (s.ipac !== undefined) { D().ac[s.ipac] = e.target.value; dirty(); } });
  const endEdit = (e, keep) => { const d = D(), k = e.dataset.iped; if (!d || d.ed !== k) return; const t = e.value.trim(); if (keep && t) { if (t !== name(k)) dirty(); d.ti[k] = t; } d.ed = ""; draw(); focus(`[data-a=ipx][data-v=${k}]`); };
  document.addEventListener("focusout", e => { if (e.target.dataset?.iped && e.target.isConnected) endEdit(e.target, 1); });
  document.addEventListener("keydown", e => {
    if (!on() || e.isComposing) return; const s = e.target.dataset || {}, stop = () => { e.preventDefault(); e.stopPropagation(); };
    if (s.iped) { if (e.key === "Enter") { stop(); endEdit(e.target, 1); } if (e.key === "Escape") { stop(); endEdit(e.target, 0); } return; }
    if (e.target.id === "ip-add") { const d = D(), t = e.target.value.trim(); if (e.key === "Enter" && t) { stop(); const k = "u" + ++d.u; d.ord.push(k); d.ti[k] = t; d.add = 0; dirty(); draw(); focus(`[data-a=ipx][data-v=${k}]`); } if (e.key === "Escape") { stop(); d.add = 0; draw(); focus("[data-a=ipadd]"); } return; }
    if (s.ipnote !== undefined && D().k === "going" && e.key === "Enter" && !e.shiftKey) { const d = D(), t = e.target.value.trim(); stop(); if (t) { d.sup.push([s.ipnote, t]); delete d.note[s.ipnote]; draw(); focus(`[data-ipnote=${s.ipnote}]`); toast(L("已发给 Coding", "Sent to Coding", "Coding に送りました")); } return; }
    if (s.ipnote !== undefined || s.ipown !== undefined || s.ipac !== undefined) { if (e.key === "Escape") { stop(); if (s.ipnote || s.ipac) { D().x = ""; draw(); focus(`[data-a=ipx][data-v=${s.ipnote || s.ipac}]`); } else e.target.blur(); } return; }
    if (s.a !== "ipx") return; const k = s.v, all = $$(".ips [data-a=ipx]"), i = all.indexOf(e.target);
    if (e.altKey && /^Arrow(Up|Down)$/.test(e.key) && before()) { stop(); return A.ipmv(`${k}|${e.key === "ArrowUp" ? -1 : 1}`); }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { stop(); all[i + (e.key === "ArrowDown" ? 1 : -1)]?.focus(); }
    if (/^x$/i.test(e.key) && !e.metaKey && !e.ctrlKey && before()) { stop(); A.ipck(k); focus(`[data-a=ipx][data-v=${k}]`); }
    if (e.key === "Escape" && D().x) { stop(); D().x = ""; draw(); focus(`[data-a=ipx][data-v=${k}]`); }
  }, true);

  /* ---- 各屏 ---- */
  const NOTE = () => L("候补的人先别发短信，我自己打电话。", "Don't text people on the waiting list yet. I'll call them myself.", "キャンセル待ちの人に SMS は送らないで。自分で電話します。");
  const scene = (o = {}, { tab = 1, doc = 0, end = 0 } = {}) => { tb0(); fill(o); S.msgs = {}; const id = here(), tabs = ["home", id, ...(doc ? [DOC] : [])], side = tab && !phone(); at([[tabs, doc ? DOC : id]], { m: "m:signup", ...(side && !doc ? { side: SIDE } : {}) }); if (side && doc) D().tuck = 1; if (tab && phone() && !doc) goSub(id, "ip"); if (tab) up(); if (o.x) reach(o.x); if (end) requestAnimationFrame(() => requestAnimationFrame(() => { const b = $(".ip")?.closest(".sc"); if (b) b.scrollTop = b.scrollHeight; })); };
  const was = BATCHES.findIndex(x => x.b === "115-10"); if (was >= 0) BATCHES.splice(was, 1);
  batch("115-10", () => ({ n: L("能直接改的计划", "A plan you can edit", "直接編集できる計画"), s: [
    ["plan-play", L("写计划的时候", "While it plans", "計画の作成中"), L("输入 /plan 加一句话。只看代码，不改文件；写好以后一个按钮", "Type /plan and one sentence. It reads code and changes nothing. One button when it is ready", "/plan と 1 文を入力。コードを読むだけで変更はしません。完成するとボタンが 1 つ"), () => { scene({ k: "play", n: 0 }, { tab: 0 }); A.ipplay(); }],
    ["plan", L("一张计划", "The plan", "計画"), L("一行一步。要你定的就放在那一步下面，已按推荐选好，不动它也能执行", "One line a step. A question sits under the step it affects, with the recommended choice already picked", "1 行に 1 ステップ。確認事項は該当ステップの下にあり、推奨が選択済み。そのまま実行できます"), () => scene()],
    ["plan-code", L("点开一步", "Open a step", "ステップを開く"), L("完成条件、现在的代码、大致改成什么。现在的代码直接从文件里读", "When it is done, the code as it is, and roughly what it becomes. The current code is read from the file", "完了条件、現在のコード、変更案。現在のコードはファイルから直接読みます"), () => scene({ x: "b" })],
    ["plan-note", L("写批注", "Write a note", "コメントを書く"), L("写在哪一步就说的是哪一步。可以先改计划，也可以带着批注直接执行", "A note belongs to its step. Revise the plan first, or run it with the note", "書いたステップへのコメントになります。先に計画を直すことも、そのまま実行することもできます"), () => scene({ x: "c", note: { c: NOTE() } })],
    ["plan-edit", L("自己动手改", "Change it yourself", "自分で変更"), L("跳过、上移下移、改文字、添加步骤，都在原处，不用保存", "Skip, move, reword or add a step in place. Nothing to save", "スキップ、移動、文字の編集、追加をその場で。保存操作は不要です"), () => scene({ off: { d: true }, ord: ["a", "b", "c", "d", "e", "u1"], ti: { u1: L("手机上也试一遍", "Try it on a phone too", "スマートフォンでも試す") }, u: 1, pick: { c: "w" } }, { end: 1 })],
    ["plan-new", L("按批注改过", "Revised from notes", "コメントを反映"), L("改了哪几步、原来怎么写，都看得到；每条批注都有回复", "Which steps changed and what they said before. Every note gets a reply", "どのステップがどう変わったかが分かり、コメントには必ず返答が付きます"), () => scene({ k: "new", said: NOTE() })],
    ["plan-going", L("执行以后", "Once it runs", "実行後"), L("还是这一页，方框换成进度，和任务板是同一份。没开始的还能改", "The same page. Boxes become progress, the same as on the task board. What has not started can still change", "同じページのまま、チェック欄が進み具合に変わります。タスクボードと同じ内容で、未開始の分は変更できます"), () => scene({ k: "going", pick: { c: "w" }, at: { a: "ok", b: "run" } })],
    ["plan-ask", L("做到没定的那一步", "At the open question", "未定のステップで"), L("做完的不受影响，停在这一步问你，答完接着做", "What is done stays. It stops here to ask, then carries on", "完了分はそのまま。ここで止まって確認し、回答後に続けます"), () => scene({ set: "old", k: "going", at: { a: "ok", b: "you" } })],
    ["plan-check", L("结果没确认", "Outcome unknown", "結果が未確認"), L("不知道一条命令跑完没有时，不当成做完，也不自己重跑", "When a command may not have finished, it is neither counted as done nor run again by itself", "完了したか不明なコマンドは、完了扱いにも自動の再実行にもしません"), () => scene({ k: "going", pick: { c: "w" }, at: { a: "ok", b: "ok", c: "you" }, stuck: ["c", "unsure"] })],
    ["plan-failed", L("有一步没过", "A step failed", "ステップの失敗"), L("说清差在哪；接着修，或者跳过它往下做", "It says what is wrong. Keep fixing, or skip it and go on", "何が違うかを示します。直し続けるか、スキップして進みます"), () => scene({ k: "going", pick: { c: "w" }, at: { a: "ok", b: "ok", c: "ok", d: "ok", e: "no" }, stuck: ["e", "fail"] })],
    ["plan-stopped", L("中途停下", "Stopped midway", "途中で停止"), L("做完的留着，从剩下的接着做", "What is done is kept. Continue with the rest", "完了分は残り、続きから再開できます"), () => scene({ k: "going", stop: 1, pick: { c: "w" }, at: { a: "ok", b: "ok" } })],
    ["plan-doc", L("存为文档", "Save as a document", "文書として保存"), L("标题、定下来的事和步骤存进 Pages。打开文档时计划收起，回到对话又在右边", "The title, decisions and steps go to Pages. The plan steps aside while the document is open, and is back with the conversation", "タイトル、決定事項、ステップを Pages に保存。文書を開いている間は計画が閉じ、会話に戻ると右側に表示されます"), () => { scene({ doc: 1, pick: { c: "w" }, off: { d: true } }, { doc: 1 }); save(); draw(); }],
    ["plan-doc2", L("存过以后又改了", "Changed after saving", "保存後に変更"), L("不会覆盖你在文档里写的。要新的就再存一份", "What you wrote in the document is never overwritten. Save again for a new copy", "文書に書いた内容は上書きしません。新しい内容が必要なら、もう一度保存します"), () => { scene({ doc: 1, pick: { c: "w" } }); save(); D().off.d = true; D().doc = 2; draw(); }],
    ["plan-stale", L("代码后来变了", "The code has changed", "コードが変わった"), L("指出是哪一步，不拦着你执行", "It points to the step, and does not stop you", "該当ステップを示します。実行は止めません"), () => scene({ k: "stale", pick: { c: "w" } })],
    ["plan-away", L("在另一台电脑上", "On another computer", "別のパソコンで"), L("步骤和要定的事都能看；代码不离开原来那台，执行和修改也要回到那台", "Steps and questions can be read. The code stays on the first computer, and so do running and changing", "ステップと確認事項は読めます。コードは元のパソコンから出ず、実行と変更もそちらで行います"), () => scene({ k: "away", pick: { c: "w" } })],
    ["plan-fail", L("没写成", "Could not plan", "作成できず"), L("说清原因，确认没改文件", "It says why, and that no files changed", "理由と、ファイルを変更していないことを示します"), () => scene({ k: "fail" }, { tab: 0 })],
    ["modern", L("老代码，同一张页", "Old code, the same page", "古いコードも同じページ"), L("多一段「它现在做的事」。没有把握的就不推荐，也能先执行，做到那里再问", "One more section: what it does today. Where the AI is not sure it recommends nothing, and asks when it gets there", "「現在の動作」が加わります。確信がなければ推奨せず、そこまで進んだ時点で確認します"), () => scene({ set: "old" })],
    ["modern-diff", L("和旧的对不上", "It differs from the old one", "旧ページと不一致"), L("停在对不上的那一步，写清差在哪，由你定按哪边", "It stops at the step that differs, says what differs, and lets you choose", "一致しないステップで止まり、違いを示して、どちらに合わせるかを聞きます"), () => scene({ set: "old", k: "going", pick: { b: "k" }, at: { a: "ok", b: "you" }, stuck: ["b", "stop"] })]
  ] }));
})();
