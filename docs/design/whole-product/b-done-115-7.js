/* 115-7 做完了什么，一眼看清。一轮做完，答复下面只剩一行字；没过的才亮起来，只有一个动作；点任务板上的一步，在对话里看它真的做了什么，当场验收。全部是模拟数据。
   没有窗口，没有底色块，也没有一行一个按钮：靠字的轻重、对齐和留白分主次。 */
(() => {
  document.head.insertAdjacentHTML("beforeend", `<style id="dn115">
@keyframes dnup{from{opacity:0;transform:translateY(6px)}}@keyframes dnch{from{opacity:0}}@keyframes dnsw{from{opacity:0;transform:translateY(7px)}}
.dnt{gap:18px}
/* 过程：始终只有一行，正在做时换字不换行 */
.dnp{margin-left:28px;font-size:13px;color:var(--low)}.dnp>button{display:flex;align-items:center;gap:8px;min-height:28px;max-width:100%;text-align:left}.dnp>button:hover{color:var(--ink)}.dnp button svg.i{width:12px;height:12px;margin:0 2px;flex:none;transition:transform .2s var(--ease)}.dnp [aria-expanded=true] svg.i{transform:rotate(90deg)}
.dnp .t{opacity:.72;font-variant-numeric:tabular-nums}.dnp.live{color:var(--ink);display:flex;align-items:center;gap:8px;min-height:28px}.dnp.live .st{margin:0;flex:none}.dnp.live .w{animation:dnsw .26s var(--ease)}
.dnl{margin:4px 0 2px 7px;padding-left:16px;border-left:1px solid var(--rule)}.dnl>div{min-height:27px;padding:2.500px 0;line-height:1.7}.dnl>div.k{color:var(--ink)}.dnl .v{margin-left:10px;opacity:.72}.dnp.live .w .low{margin-left:10px}.dnl q{display:block;quotes:none;color:var(--low);margin:2px 0 8px;max-width:58ch}.dnl .ask{color:var(--low);text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:3px;margin-left:8px}.dnl .ask:hover{color:var(--ink)}
/* 答复：这一屏最重的字 */
.dna{font-size:15px;line-height:1.85;letter-spacing:0;max-width:60ch;text-wrap:pretty}.dna i{font-style:normal;animation:dnch .34s linear both;animation-delay:calc(var(--n)*16ms)}
/* 结果：一行灰字，能点的词指到才有线 */
.dnr{display:flex;flex-wrap:wrap;gap:2px 22px;margin:12px 0 0;font-size:13px;color:var(--low);line-height:28px}.dnr.in{animation:dnch .5s linear both;animation-delay:var(--w,0ms)}.dnr button{display:inline-flex;gap:7px;align-items:baseline}.dnr button:hover,.dnr button[aria-expanded=true]{color:var(--ink)}.dnr button span{text-decoration:underline;text-decoration-color:transparent;text-underline-offset:4px;transition:text-decoration-color .16s}.dnr button:hover span,.dnr button[aria-expanded=true] span{text-decoration-color:var(--line)}
/* 展开的清单：名字、说明、数字各在一列 */
.dng{display:grid;grid-template-columns:minmax(0,1fr) auto;font-size:13.5px;line-height:22px}.dng>button,.dng>div.row{grid-column:1/-1;display:grid;grid-template-columns:subgrid;align-items:baseline;text-align:left;padding:5px 0;gap:0 24px}.dng .f{min-width:0;overflow-wrap:anywhere}.dng .f small{font-size:13px;color:var(--low);margin-left:10px}.dng .v{color:var(--low);font-size:13px;font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}.dng .v.bad{color:var(--bad)}.dng>button .f b{font-weight:400;text-decoration:underline;text-decoration-color:transparent;text-underline-offset:4px;transition:text-decoration-color .16s}.dng>button:hover .f b,.dng>button[aria-expanded=true] .f b{text-decoration-color:var(--line)}
.dng .cmd b{font-family:var(--mono);font-size:12.5px}.dnx{grid-column:1/-1;margin:4px 0 14px;animation:dnup .22s var(--ease)}.dnx .df{border-radius:10px}.dnx pre{margin:0;font:12.5px/1.8 var(--mono);color:var(--soft);white-space:pre-wrap;overflow-wrap:anywhere;padding:2px 0 2px 16px;border-left:1px solid var(--line)}
.dno{margin-top:6px;animation:dnup .24s var(--ease)}
/* 没过的：一件两行，先说出了什么事，再说从哪看出来的 */
.dnb{margin:22px 0 0;display:grid;gap:14px}.dnb .it{display:grid;grid-template-columns:7px minmax(0,1fr);gap:0 13px;text-align:left;width:100%}.dnb .it::before{content:"";width:7px;height:7px;border-radius:50%;background:var(--bad);margin-top:9px}.dnb .it b{font-weight:560;font-size:15px;line-height:25px}.dnb .it small{grid-column:2;font-size:13px;line-height:21px;color:var(--low)}.dnb .it:is(button):hover b{text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:4px}
.dnb .dnx{margin:-6px 0 0 20px}
.dnf{display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin:20px 0 0 20px;min-height:28px}.dnf .low{font-size:13px;line-height:1.6}
/* 一步的记录：标题、做成什么样，然后三栏对齐 */
.dns{padding-top:10px}.dns h2{font-size:25px;line-height:1.35;font-weight:640;letter-spacing:-.012em;margin:0;text-wrap:balance}.dns .ac{font-size:15px;line-height:1.7;color:var(--low);margin:8px 0 0;max-width:56ch}.dns .warn{display:flex;gap:12px;align-items:baseline;font-size:15px;line-height:1.7;margin:20px 0 0}.dns .warn::before{content:"";width:7px;height:7px;border-radius:50%;background:var(--bad);flex:none;transform:translateY(-1px)}
.dnw{display:grid;grid-template-columns:52px minmax(0,1fr);gap:30px 20px;margin:38px 0 0}.dnw>.k{font-size:13px;line-height:22px;color:var(--low);padding-top:5px}.dnw>.c{min-width:0}.dnw .sy{font-size:15px;line-height:1.75;padding-top:1px;max-width:54ch;margin:0}.dnw .sy.low{color:var(--low)}
.dnv{display:flex;align-items:center;gap:10px;min-height:32px}.dnv .lk{color:var(--low);font-size:13.5px;padding:0 8px;min-height:28px}.dnv .lk:hover{color:var(--ink)}.dnv .who-t{color:var(--low);font-size:13.5px}.dnv input{flex:1;min-width:0;border:0;outline:0;background:none;font:inherit;font-size:15px;line-height:30px;padding:0;border-bottom:1px solid var(--line);border-radius:0}.dnv input:focus{border-bottom-color:var(--ink)}.dnv .h{font-size:13px;color:var(--low);flex:none}
.dns>*,.dnw>*{animation:dnup .36s var(--ease) both}.dns>:nth-child(2){animation-delay:60ms}.dns>:nth-child(3){animation-delay:110ms}.dnw>:nth-child(-n+2){animation-delay:150ms}.dnw>:nth-child(n+3):nth-child(-n+4){animation-delay:210ms}.dnw>:nth-child(n+5){animation-delay:270ms}.dns.seen,.dns.seen *{animation:none}
.dncap{margin-bottom:4px}
.phone .dnp{margin-left:0}.phone .dnp>button,.phone .dnr button,.phone .dng>button{min-height:44px;align-items:center}.phone .dnr{margin-top:6px}.phone .dns h2{font-size:22px}.phone .dnw{grid-template-columns:minmax(0,1fr);gap:0}.phone .dnw>.k{padding:22px 0 2px}.phone .dng .f small{display:block;margin:0}.phone :is(.dnv,.dnf) :is(.lk,.bt){position:relative}.phone :is(.dnv,.dnf) :is(.lk,.bt)::after{content:"";position:absolute;inset:-8px 0}.phone .dnv .h{display:none}.phone .dnf{margin-left:0}
.still :is(.dnp,.dna,.dnr,.dno,.dnx,.dns,.dnw) *,.still :is(.dnr,.dno,.dnx){animation:none!important}@media(prefers-reduced-motion:reduce){.dna i,.dnr,.dno,.dnx,.dns>*,.dnw>*{animation:none!important}}
@media(hover:none){.dnr button span,.dng>button .f b{text-decoration-color:var(--line)}}
</style>`);

  const ID = "code:dn", D = () => F().dn, on = () => !!F().dn;
  const later = (f, ms) => { const d = D(); setTimeout(() => { if (D() === d && showing(ID)) f(d); }, still() ? 0 : ms); };
  const focus = q => requestAnimationFrame(() => $(q)?.focus({ preventScroll: true }));
  const chev = "M9 6l6 6-6 6";
  P.dnr ||= chev;

  /* ---- 内容 ---- */
  const ASKED = () => L("报名上限改成 50，满了就不让再报，再补上测试。", "Cap signups at 50, stop taking more once full, and add tests.", "申込の上限を 50 にして、満席なら受け付けないで。テストも足して。");
  const FILES = () => [
    { k: "session", n: "src/session.ts", v: "+4 −1", d: [["d", "- export const MAX = 30;"], ["a", "+ export const MAX = 50;"], ["a", "+ export const isFull = (taken: number) => taken >= MAX;"]] },
    { k: "signup", n: "src/signup.ts", v: "+12 −5", d: [["d", "- if (!session) return;"], ["a", "+ if (!session || isFull(session.taken)) {"], ["a", L('+   return refuse("已满");', '+   return refuse("Full");', '+   return refuse("満席");')], ["a", "+ }"]] },
    { k: "test", n: "tests/signup.test.ts", by: 1, v: "+15", d: [["a", L('+ test("满员以后不能再报", async () => {', '+ test("no signup once full", async () => {', '+ test("満席なら申し込めない", async () => {')], ["a", "+   await fill(50);"], ["a", L('+   expect(button()).toBe("已满");', '+   expect(button()).toBe("Full");', '+   expect(button()).toBe("満席");')], ["a", "+ });"]] }
  ];
  const ERR = () => L("满员以后不能再报\n按钮应该写「已满」，现在还是「报名」\ntests/signup.test.ts:31", "no signup once full\nexpected the button to say “Full”, it still says “Sign up”\ntests/signup.test.ts:31", "満席なら申し込めない\nボタンは「満席」のはずが「申し込む」のまま\ntests/signup.test.ts:31");
  const TYPE = () => L("src/signup.ts:42\nsession.max 可能没有值", "src/signup.ts:42\nsession.max is possibly undefined", "src/signup.ts:42\nsession.max は未定義の可能性があります");
  const SEAT = () => L("退订以后能再报\n名额应该是 1，现在还是 0\ntests/signup.test.ts:48", "signup opens again after a cancellation\nexpected 1 seat, still 0\ntests/signup.test.ts:48", "キャンセル後に申し込める\n空席は 1 のはずが 0 のまま\ntests/signup.test.ts:48");
  const OUT = () => L("✓ 满员以后不能再报\n✓ 有人退订就能再报\n✓ 同时抢最后一位只进一个", "✓ no signup once full\n✓ signup opens again after a cancellation\n✓ only one of two gets the last seat", "✓ 満席なら申し込めない\n✓ キャンセルが出たら再び申し込める\n✓ 最後の 1 席は 1 人だけ");

  /* ---- 零件 ---- */
  const diff = f => `<div class="dnx"><div class="df">${f.d.map(([c, t]) => `<div class="${c}">${esc(t)}</div>`).join("")}</div></div>`;
  const out = t => `<div class="dnx"><pre>${t}</pre></div>`;
  const row = (k, name, v, { by, bad, cmd, more } = {}) => { const open = D().x === k; return `<button data-a="dnx" data-v="${k}" aria-expanded="${open}"><span class="f ${cmd ? "cmd" : ""}"><b>${esc(name)}</b>${by ? `<small>${by}</small>` : ""}</span><span class="v ${bad ? "bad" : ""}">${v}</span></button>${open ? more : ""}`; };
  const byKid = () => L("子任务写的", "by a sub-task", "サブタスクが作成"), ranKid = () => L("子任务跑的", "run by a sub-task", "サブタスクが実行");
  const PASS = () => L("通过", "Passed", "合格"), TESTS = "pnpm test signup";
  const files = (list = FILES()) => `<div class="dng">${list.map(f => row(f.k, f.n, f.v, { by: f.by ? byKid() : "", more: diff(f) })).join("")}</div>`;
  const runs = list => `<div class="dng">${list.map(([k, n, v, o]) => row(k, n, v, { cmd: 1, ...o })).join("")}</div>`;
  const GOOD = () => [["t", TESTS, PASS(), { by: ranKid(), more: out(OUT()) }], ["y", "pnpm typecheck", PASS(), { by: L("你设的检查", "your check", "設定したチェック"), more: out(L("没有输出", "No output", "出力なし")) }]];
  const BAD = () => [["t", TESTS, L("没过", "Failed", "不合格"), { by: ranKid(), bad: 1, more: out(SEAT()) }]];

  /* 过程：做的时候一行里换字；做完收成一行，点开从头看 */
  const LIVE = () => { const read = f => L(`在看 ${f}`, `Reading ${f}`, `${f} を確認中`), edit = f => L(`在改 ${f}`, `Changing ${f}`, `${f} を変更中`), run = c => L(`在跑 ${c}`, `Running ${c}`, `${c} を実行中`), amiss = `<span class="low">${L("1 条没过", "1 failed", "1 件不合格")}</span>`; return [read("signup.ts"), edit("session.ts"), L("子任务在补测试", "A sub-task is adding tests", "サブタスクがテストを追加中"), run(TESTS), `${edit("signup.ts")}${amiss}`, run(TESTS)]; };
  const process = () => {
    const d = D(), open = d.p, fixed = d.k !== "open";
    const ran = (c, v) => `${c} <span class="v">${v}</span>`, no = L("没过", "failed", "不合格"), steps = [L("看了 2 个文件", "Read 2 files", "2 ファイルを確認"), L("改了 session.ts、signup.ts", "Changed session.ts and signup.ts", "session.ts と signup.ts を変更"), L("子任务：补测试", "Sub-task: add tests", "サブタスク：テストの追加"), ran(TESTS, no)];
    const back = `<div class="k">${L("它以为做完了，平台提醒还有一条没过", "It thought it was done. The platform pointed out one still failing", "完了と判断したが、不合格が 1 件残っていると通知")}<button class="ask" data-a="dnq" aria-expanded="${!!d.q}">${d.q ? L("收起", "Hide", "閉じる") : L("它当时怎么说", "What it said then", "そのときの回答")}</button>${d.q ? `<q>${L("上限改成 50 了，满员以后按钮会变成「已满」，测试也补好了。", "The cap is 50 now, the button turns to “Full”, and the tests are in.", "上限を 50 にし、満席でボタンが「満席」になります。テストも追加しました。")}</q>` : ""}</div>`;
    const list = [...steps.map(s => `<div>${s}</div>`), back, ...(fixed ? [`<div>${L("改了 signup.ts", "Changed signup.ts", "signup.ts を変更")}</div>`, `<div>${ran(TESTS, L("通过", "passed", "合格"))}</div>`] : [`<div>${L("改了 signup.ts", "Changed signup.ts", "signup.ts を変更")}</div>`, `<div>${ran(TESTS, no)}</div>`])].join("");
    return `<div class="dnp"><button data-a="dnp" aria-expanded="${!!open}">${I("dnr")}<span class="el">${L("改了 3 个文件，跑了 4 条命令", "Changed 3 files, ran 4 commands", "3 ファイルを変更、コマンド 4 件を実行")}</span><span class="t">${L("4 分钟", "4 min", "4 分")}</span></button>${open ? `<div class="dnl dno">${list}</div>` : ""}</div>`;
  };
  const process2 = () => `<div class="dnp"><button data-a="toast" data-v="${L("定样里不演示这一步", "Not part of this specimen", "この見本では省略しています")}" aria-expanded="false">${I("dnr")}<span class="el">${L("改了 1 个文件，跑了 2 条命令", "Changed 1 file, ran 2 commands", "1 ファイルを変更、コマンド 2 件を実行")}</span><span class="t">${L("1 分钟", "1 min", "1 分")}</span></button></div>`;
  const going = t => `<div class="dnp live" role="status"><span class="st run"></span><span class="w">${t}</span></div>`;
  const words = (t, fresh) => { if (!fresh || still()) return t; let n = 0; return t.replace(/<[^>]+>|[^<\s]{1,2}|\s+/g, x => x[0] === "<" || !x.trim() ? x : `<i style="--n:${n++}">${x}</i>`); };
  const answer = (t, fresh) => `<div class="an">${who(3)}<span class="b">${WHOS()[3][0]}</span><div class="ans"><div class="dna">${words(t, fresh)}</div>`, END = `</div></div>`;
  /* 都好了：一行字。哪个词想看就点哪个 */
  const fine = (fresh, one) => {
    const d = D(), w = (k, t, s) => `<button data-a="dno" data-v="${k}" aria-expanded="${d.o === k}"><span>${t}</span>${s}</button>`;
    return `<div class="dnr ${fresh ? "in" : ""}" style="--w:${fresh ? 900 : 0}ms">${w("f", one ? "signup.ts" : L("3 个文件", "3 files", "3 ファイル"), one ? "+9 −3" : "+31 −6")}${w("r", L("2 项检查", "2 checks", "チェック 2 件"), L("都通过", "passed", "合格"))}</div>${d.o ? `<div class="dno">${d.o === "f" ? files(one ? [{ ...FILES()[1], v: "+9 −3" }] : undefined) : runs(GOOD())}</div>` : ""}`;
  };
  const SAID = () => L("上限是 50 了。报满以后按钮变成「已满」，点不动，后台也会拦下第 51 个人。有人退订，名额会自己放出来。", "The cap is 50 now. Once full, the button says “Full” and does nothing, and the server turns away person 51. If someone cancels, the seat opens up again.", "上限は 50 になりました。満席になるとボタンは「満席」となり押せません。51 人目はサーバー側でも断ります。キャンセルが出れば席は自動で空きます。");

  /* ---- 对话 ---- */
  const TALK = () => {
    const d = D(), me = `<div class="me">${ASKED()}</div>`;
    if (d.k === "play" && d.n < LIVE().length) return me + going(LIVE()[d.n]);
    if (d.k !== "open") return me + process() + answer(SAID(), d.k === "play" && d.fresh) + fine(d.k === "play" && d.fresh) + END;
    const items = [["t", L(`${TESTS} 没过`, `${TESTS} failed`, `${TESTS} が不合格`), L("子任务跑的", "Run by a sub-task", "サブタスクが実行"), ERR()], ["y", L("signup.ts 有 1 处代码错误", "1 code error in signup.ts", "signup.ts にコードエラー 1 件"), L("42 行 · session.max 可能没有值", "Line 42 · session.max is possibly undefined", "42 行目 · session.max は未定義の可能性があります"), TYPE()]];
    const first = L("上限是 50 了，后台会拦下第 51 个人。还有一处没弄好：满员以后，按钮要刷新才变成「已满」。我没找到原因。", "The cap is 50 now, and the server turns away person 51. One thing is still not right: once full, the button only changes to “Full” after a reload. I have not found out why.", "上限は 50 になり、51 人目はサーバー側で断ります。まだ 1 つ直っていません。満席になっても、再読み込みしないとボタンが「満席」に変わりません。原因は分かっていません。");
    if (!d.fix) return me + process() + answer(first, false)
      + `<div class="dnb">${items.map(([k, t, s, x]) => `<button class="it" data-a="dnx" data-v="${k}" aria-expanded="${d.x === k}"><b>${t}</b><small>${s}</small></button>${d.x === k ? out(x) : ""}`).join("")}</div>`
      + `<div class="dnf">${bt(L("让它接着修", "Have it fix these", "続けて直してもらう"), "dnfix", "", "s")}<span class="low">${L("pnpm lint 改之前就没过", "pnpm lint was already failing before this", "pnpm lint は変更前から不合格")}</span></div>${END}`;
    /* 接着修是新的一轮：上一轮留在原处，没过的收成一行灰字 */
    const past = me + process() + answer(first, false) + `<div class="dnr"><span>${L("2 处没过，下面接着修", "2 left, picked up below", "2 件が未解決、続きは下に")}</span></div>${END}`;
    const ask = `<div class="me">${L(`${TESTS} 没过，signup.ts 有 1 处代码错误，接着修。`, `${TESTS} failed and signup.ts has 1 code error. Keep fixing.`, `${TESTS} が不合格、signup.ts にコードエラー 1 件。続けて直して。`)}</div>`;
    return past + ask + (d.fix < 3 ? going([LIVE()[4].split("<")[0], LIVE()[3]][d.fix - 1]) : process2() + answer(L("都好了。按钮原来读的是打开页面时的人数，现在每次有人报名都重新算，满了立刻变。没写上限的旧场次按不限名额算。", "All fixed. The button was reading the count from when the page opened. Now it counts again with every signup and changes at once. Older sessions without a cap count as unlimited.", "すべて直りました。ボタンはページを開いた時点の人数を見ていました。今は申込のたびに数え直し、満席になるとすぐ変わります。上限のない古い回は無制限として扱います。"), d.fresh) + fine(d.fresh, 1) + END);
  };

  /* ---- 一步的记录 ---- */
  const verdict = id => {
    const v = (D().v ||= {})[id];
    if (v?.s === "ok") return `<div class="dnv"><span class="st ok">${I("check")}</span><span class="who-t">${L("你验收了", "You accepted this", "承認しました")}</span><button class="lk" data-a="dnv" data-v="${id}|">${L("收回", "Take back", "取り消す")}</button></div>`;
    if (v?.s === "sent") return `<div><p class="sy">${esc(v.t)}</p><div class="dnv"><span class="st run"></span><span class="who-t">${L("在改", "Working on it", "修正中")}</span></div></div>`;
    if (v?.s === "no") return `<div class="dnv"><input id="dn-why" data-dnwhy="${id}" autocomplete="off" aria-label="${L("哪里不对", "What is wrong", "どこが違うか")}" placeholder="${L("哪里不对，写一句", "Say what is wrong", "どこが違うか、ひとことで")}"><span class="h">${L("回车交给它", "Enter to send", "Enter で送る")}</span></div>`;
    const bad = id === "dn3";
    return `<div class="dnv">${bad ? bt(L("让它接着修", "Have it fix this", "続けて直してもらう"), "dnv", `${id}|sent`, "s") : bt(L("验收", "Accept", "承認"), "dnv", `${id}|ok`, "s")}${bad ? `<button class="lk" data-a="dnv" data-v="${id}|ok">${L("仍然验收", "Accept anyway", "このまま承認")}</button>` : `<button class="lk" data-a="dnv" data-v="${id}|no">${L("还要改", "Needs changes", "直してほしい")}</button>`}</div>`;
  };
  const record = (id, { t, ac, warn, did, ran, said }) => {
    const seen = D().seen === id; D().seen = id;
    const nothing = !did && !ran, line = (k, c) => `<div class="k">${k}</div><div class="c">${c}</div>`;
    return `<div class="dns ${seen ? "seen" : ""}"><h2>${t}</h2><p class="ac">${ac}</p>${warn ? `<p class="warn">${warn}</p>` : ""}<div class="dnw">${nothing ? line(L("做了", "Did", "実行"), `<p class="sy low">${L("没有改文件，也没有跑命令。", "No files changed and no commands run.", "ファイルの変更も、コマンドの実行もありません。")}</p>`) : ""}${did ? line(L("改了", "Changed", "変更"), did) : ""}${ran ? line(L("跑了", "Ran", "実行"), ran) : ""}${line(L("它说", "It says", "回答"), `<p class="sy">${said}</p>`)}${line(L("你", "You", "あなた"), verdict(id))}</div></div>`;
  };
  const REC7 = {
    dn1: () => ({ t: L("核对报名页的说法", "Check the wording on the signup page", "申込ページの文言を確認"), ac: L("按钮、提示和确认短信里说的是一回事", "The button, the message and the text all say the same", "ボタン、表示、確認 SMS の内容が一致"), said: L("按钮和提示一致，短信里没提到上限，不用改。", "The button and the message agree, and the text does not mention a cap. Nothing to change.", "ボタンと表示は一致。SMS は上限に触れていないので変更不要です。") }),
    dn2: () => ({ t: L("满员以后不让再报", "No signup once full", "満席なら受け付けない"), ac: L("第 51 个人报名会被拦下，按钮显示「已满」", "Person 51 is turned away, and the button says “Full”", "51 人目は断られ、ボタンは「満席」になる"), did: files(), ran: runs(GOOD()), said: L("上限改成 50，满员时按钮变成「已满」，后台也会拦下。", "The cap is 50. Once full the button says “Full”, and the server turns people away too.", "上限を 50 にし、満席でボタンが「満席」になります。サーバー側でも断ります。") }),
    dn3: () => ({ t: L("有人退订，名额放出来", "Reopen the seat after a cancellation", "キャンセルが出たら席を空ける"), ac: L("退订以后，下一个人马上能报", "The next person can sign up right after a cancellation", "キャンセル直後に次の人が申し込める"), warn: L(`它说做完了，但 ${TESTS} 没过。`, `It says this is done, but ${TESTS} failed.`, `完了と報告していますが、${TESTS} は不合格です。`), did: files(FILES().slice(1, 2)), ran: runs(BAD()), said: L("退订以后名额会自动放出来。", "The seat opens up by itself after a cancellation.", "キャンセル後、席は自動で空きます。") })
  };
  for (const id of Object.keys(REC7)) RECS[id] = () => record(id, REC7[id]());
  TB[ID] = () => ({ items: [T("dn1", "ok", 3, REC7.dn1().t), T("dn2", "ok", 3, REC7.dn2().t), T("dn3", "ok", 3, REC7.dn3().t)] });

  REG[ID] = {
    meta: () => ({ t: L("报名上限", "Signup cap", "申込の上限"), i: "code", list: "coding", sub: "riverside/web · main", self: 1 }),
    render: id => SUB(id, `${hd(id, TBB())}<div class="sc"><div class="th dnt">${on() ? TALK() : ""}${msgs(id)}</div></div>`)
  };

  /* ---- 动作 ---- */
  A.dnp = () => { D().p = !D().p; draw(); focus("[data-a=dnp]"); };
  A.dnq = () => { D().q = !D().q; draw(); focus("[data-a=dnq]"); };
  A.dno = k => { const d = D(); d.o = d.o === k ? "" : k; d.x = ""; d.fresh = 0; draw(); focus(`[data-a=dno][data-v=${k}]`); };
  A.dnx = k => { const d = D(); d.x = d.x === k ? "" : k; d.fresh = 0; draw(); focus(`[data-a=dnx][data-v=${k}]`); };
  A.dnv = v => { const [id, s] = v.split("|"), d = D(); d.v[id] = s ? { s, t: s === "sent" ? L(`${TESTS} 没过，接着修。`, `${TESTS} failed. Keep fixing.`, `${TESTS} が不合格。続けて直して。`) : "" } : null; draw(); if (s === "no") focus("#dn-why"); else if (!s || s === "ok") focus(`[data-a=dnv]`); };
  A.dnfix = () => { const d = D(), down = () => { const b = $(`#main .paper[data-id="${ID}"] .sc`); if (b) b.scrollTo({ top: b.scrollHeight, behavior: still() ? "auto" : "smooth" }); }; d.fix = 1; d.x = ""; d.fresh = 0; draw(); down(); later(() => { d.fix = 2; draw(); }, 1900); later(() => { d.fix = 3; d.fresh = 1; draw(); down(); later(() => { d.fresh = 0; }, 2600); }, 3600); };
  A.dnplay = () => { const d = D(); Object.assign(d, { k: "play", n: still() ? 9 : 0, fresh: 0, o: "", p: 0 }); draw(); const go = () => { if (d.k !== "play") return; d.n++; d.fresh = d.n >= LIVE().length ? 1 : 0; draw(); if (!d.fresh) return later(go, d.n === 3 ? 1900 : 1500); later(() => { d.fresh = 0; }, 2800); }; if (!still()) later(go, 1400); };
  document.addEventListener("keydown", e => {
    const id = e.target.dataset?.dnwhy; if (!id || e.isComposing) return;
    if (e.key === "Enter" && e.target.value.trim()) { e.preventDefault(); D().v[id] = { s: "sent", t: e.target.value.trim() }; draw(); }
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); D().v[id] = null; draw(); focus("[data-a=dnv]"); }
  }, true);

  /* ---- 各屏 ---- */
  const scene = (o = {}, { rec = "", side = "" } = {}) => { tb0(); F().dn = { k: "done", n: 9, fresh: 0, p: 0, q: 0, o: "", x: "", fix: 0, v: {}, seen: "", ...o }; S.msgs = {}; at([[["home", ID], ID]], { m: "m:signup", ...(side && kind() !== "phone" ? { side } : {}) }); if (rec) goSub(ID, rec); };
  batch("115-7", () => ({ n: L("做完了什么", "What was done", "何をしたか"), s: [
    ["done-play", L("做的时候", "While it works", "作業中"), L("只有一行字在换；写完，答复清楚起来，结果最后到", "One line changes its words. Then the answer comes clear, and the result last", "1 行の文字だけが変わり、回答が現れ、最後に結果が出ます"), () => { scene({ k: "play", n: 0 }); A.dnplay(); }],
    ["done-round", L("都做好了", "All good", "すべて完了"), L("答复下面只有一行灰字，想看哪个词就点哪个", "One grey line under the answer. Click the word you want to look into", "回答の下は灰色の 1 行だけ。見たい言葉を押します"), () => scene()],
    ["done-files", L("点开一个词", "Open a word", "言葉を開く"), L("改了哪些文件，一行一个；再点看改动", "The files, one a line. Click again to see the change", "変更したファイルを 1 行ずつ。もう一度押すと差分"), () => scene({ o: "f", x: "signup" })],
    ["done-process", L("看过程", "Look back", "経過を見る"), L("它以为做完了、被提醒的那一下，也只在这里", "The moment it thought it was done and was reminded is only here", "完了と思って通知を受けた場面も、ここだけに"), () => scene({ p: 1, q: 1 })],
    ["done-open", L("还有没过的", "Something is left", "未解決あり"), L("只有出问题的亮起来；一个按钮，按下去当场修完", "Only what is wrong stands out. One button, and it is fixed right here", "問題だけが目立ちます。ボタンは 1 つ。その場で直します"), () => scene({ k: "open" })],
    ["done-step", L("看一步", "One step", "1 つの手順"), L("点右边任意一步：改了什么、跑了什么、它怎么说，当场验收", "Click any step on the right: what changed, what ran, what it says. Accept it there", "右の手順を押すと、変更、実行、回答を見て、その場で承認"), () => scene({}, { rec: "dn2", side: "board" })],
    ["done-step-bad", L("说做完，其实没过", "Says done, still failing", "完了報告だが不合格"), L("先说这件事，再列记录", "That comes first, then the record", "まずそのことを伝え、次に記録"), () => scene({ x: "t" }, { rec: "dn3", side: "board" })],
    ["done-step-none", L("没有记录", "No record", "記録なし"), L("没改文件也没跑命令，就照实说", "No files changed, nothing run, and it says so", "変更も実行もなければ、そのまま伝えます"), () => scene({}, { rec: "dn1", side: "board" })]
  ] }));
})();
