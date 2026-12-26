/* 115-3 检查与 Hooks：设置 › Coding 里的一张清单，和对话里看得到的那几处。全部是模拟数据，命令和回执都是样例。 */
(() => {
  document.head.insertAdjacentHTML("beforeend", `<style id="hk115">
.hkpj{display:inline-flex;align-items:center;gap:7px;height:32px;padding:0 11px;border-radius:9px;box-shadow:inset 0 0 0 1px var(--line);font-size:13.5px;max-width:100%}.hkpj svg.i{width:14px;height:14px;color:var(--low);flex:none}.hkpj:hover{background:var(--hov)}
.hkl{margin:0 0 6px}.hki{border-top:1px solid var(--rule)}.hki:first-child{border-top:0}.hkr{display:flex;align-items:center;gap:12px;min-height:52px}
.hkb{flex:1;min-width:0;display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:2px 14px;text-align:left;min-height:44px;border-radius:8px}.hkb .hkn{display:flex;align-items:baseline;gap:10px;min-width:0}.hkn b{font-weight:560;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.hkn span{color:var(--low);font-size:13px;white-space:nowrap}.hkb:hover b{text-decoration:underline;text-decoration-color:var(--edge);text-underline-offset:4px}
.hkz{font-size:13px;color:var(--low);display:flex;align-items:center;gap:6px;white-space:nowrap;font-variant-numeric:tabular-nums}.hkz svg.i{width:13px;height:13px;stroke-width:2.4}.hkz.ok svg.i{color:var(--ok)}.hkz.bad{color:var(--bad)}.hki.off b{color:var(--low)}
.hkx{padding:2px 0 18px;display:grid;gap:12px;animation:hkin .2s var(--ease)}@keyframes hkin{from{opacity:0;transform:translateY(-4px)}}.still .hkx,.still .hkstep.hkstep{animation:none}
.hkc{display:block;font:13px/1.65 var(--mono);padding:9px 13px;border-radius:10px;background:var(--mist);white-space:pre-wrap;overflow-wrap:anywhere}.hkc.bad{color:var(--bad)}
.hkd{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:5px 18px;margin:0;font-size:13.5px;line-height:1.6}.hkd dt{color:var(--low)}.hkd dd{margin:0;overflow-wrap:anywhere}.hkd code{font:12.5px var(--mono)}
.hkf{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:12px 18px;align-items:start;font-size:14px}.hkf>label,.hkf>.lb{color:var(--low);font-size:13px;line-height:36px}.hkf .tx{height:36px;padding:0 12px;font-size:14px}.hkf .tx.mono{font:13px var(--mono)}.hkf .cs{display:flex;flex-wrap:wrap;gap:6px}.hkf .cs .bt{height:34px;font-weight:450}.hkf .cs .bt[aria-checked=true]{font-weight:600}.hkf .hknt{margin:6px 0 0;font-size:13px;color:var(--low);line-height:1.6}
.hkcard{display:grid;gap:14px;margin:4px 0 22px}.hkcard .q{margin:0}.hkcard>.low{margin:-8px 0 0;font-size:13.5px;line-height:1.6}.hkcard .df{margin:0}.hkit{display:grid;gap:6px;padding:12px 0;border-top:1px solid var(--rule)}.hkit:first-child{border-top:0;padding-top:0}.hkit:last-child{padding-bottom:0}.hkit .fx{min-height:24px}.hkit .fx .low{font-size:13px}.hkit .bt{height:28px}
.hkck{display:flex;align-items:center;gap:10px;width:100%;text-align:left;min-height:28px;border-radius:7px}.hkck i{width:18px;height:18px;border-radius:50%;box-shadow:inset 0 0 0 1.5px var(--edge);display:grid;place-items:center;flex:none;color:transparent}.hkck i svg.i{width:11px;height:11px;stroke-width:3}.hkck[aria-checked=true] i{background:var(--ink);box-shadow:none;color:var(--paper)}.hkck:disabled{cursor:default;color:var(--low)}
.hknote{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin:0 0 16px;font-size:14px;line-height:1.6}.hknote>span{flex:1 1 260px;min-width:0}.hknote>svg.i{color:var(--wait);flex:none}
.hkem{display:grid;gap:4px;justify-items:start;padding:10px 0 4px}.hkem svg.i{width:22px;height:22px;color:var(--low)}.hkem p{margin:4px 0 8px;line-height:1.65}
.hksg{display:flex;align-items:center;gap:12px;min-height:48px;border-top:1px solid var(--rule);width:100%}.hksg:first-child{border-top:0}.hksg code{font:13px var(--mono)}.hksg .low{font-size:13px}
.hkcap{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:0 0 4px;padding:8px 10px!important;font-size:13px!important}.hkcap .seg button{height:26px}.hkcap p{margin:0;flex:1 1 220px;color:var(--soft);line-height:1.55}
.st.hkno{color:var(--bad)}.st.hkno::before{border-color:color-mix(in srgb,var(--bad) 55%,var(--paper))}.st.hkno svg.i{position:absolute;width:8px;height:8px;stroke-width:3.4}.st.hkno{position:relative}
.hkstep:nth-last-child(-n+2){animation:hkin .26s var(--ease)}.stp .hkc{margin-top:8px}.stp .hkw{display:flex;align-items:center;gap:10px;min-height:24px;flex-wrap:wrap}.stp .hkw .bt{height:28px;margin:-2px 0}
.hkflow{display:grid;gap:10px}.phone .hkb{grid-template-columns:minmax(0,1fr);padding:8px 0}.phone .hkn{flex-wrap:wrap;gap:0 10px}.phone .hkf{grid-template-columns:minmax(0,1fr);gap:4px}.phone .hkf>label,.phone .hkf>.lb{line-height:24px;margin-top:8px}.phone .hki .bt,.phone .hkcard .bt{min-height:40px}.phone .hkcard{padding:16px}
@media (prefers-reduced-motion:reduce){.hkx,.hkstep.hkstep{animation:none}}
</style>`);

  const none = () => L("定样里不演示这一步", "Not part of this specimen", "この見本では省略しています");
  const WHEN = () => ({
    pre: [L("动手前", "Before a step", "実行の前"), L("能拦下这一步，并把理由告诉 AI。", "Can stop the step and tell the AI why.", "その操作を止め、理由を AI に伝えられます。")],
    post: [L("改完后", "After changes", "変更の後"), L("没过就把报错交回去，AI 接着修。", "If it fails, the error goes back and the AI keeps fixing.", "失敗するとエラーを戻し、AI が続けて直します。")],
    fail: [L("某一步没做成", "A step failed", "操作が失敗"), L("只跑命令，不影响 AI。", "Only runs the command. The AI is not affected.", "コマンドを実行するだけで、AI には影響しません。")],
    talk: [L("对话开始或结束", "Conversation starts or ends", "会話の開始・終了"), L("只跑命令，不影响 AI。", "Only runs the command. The AI is not affected.", "コマンドを実行するだけで、AI には影響しません。")],
    stop: [L("出错停下", "Stopped by an error", "エラーで停止"), L("只跑命令，不影响 AI。", "Only runs the command. The AI is not affected.", "コマンドを実行するだけで、AI には影響しません。")]
  });
  const EACH = () => ({ batch: L("整批一次", "once per batch", "まとめて1回"), each: L("每个文件一次", "once per file", "ファイルごとに1回") });
  const seed = () => [
    { k: "type", own: 1, on: 1, w: "post", e: "batch", n: L("类型检查", "Type check", "型チェック"), m: ".ts .tsx", c: "pnpm typecheck", r: ["ok", L("通过 · 10:42", "Passed · 10:42", "合格 · 10:42")], took: L("用了 6 秒", "took 6 seconds", "6 秒") },
    { k: "fmt", own: 1, on: 1, w: "post", e: "each", n: L("格式化", "Format", "整形"), m: ".ts .tsx .css", c: "pnpm exec biome format --write {file}", r: ["ok", L("改了 2 个文件 · 10:42", "Changed 2 files · 10:42", "2 ファイルを変更 · 10:42")], took: L("它改的文件不会再触发检查", "files it changes do not trigger another check", "この変更では再チェックしません") },
    { k: "lint", on: 1, w: "post", e: "each", n: L("报名页规范", "Signup page rules", "申込ページの規約"), m: ".tsx", c: "bash .molis/hooks/lint.sh", r: ["bad", L("没过 · 10:41", "Failed · 10:41", "不合格 · 10:41")], out: "signup.tsx:88  button has no accessible name", s: ["#!/usr/bin/env bash", "file=$(jq -r .tool_input.file_path)", "pnpm exec eslint \"$file\""] },
    { k: "guard", on: 1, w: "pre", n: L("不碰发布配置", "Leave release config alone", "公開設定は触らない"), m: L("改文件", "changing files", "ファイルの変更"), c: "bash .molis/hooks/guard.sh", r: ["", L("拦下 1 次 · 昨天", "Stopped 1 · yesterday", "1 件を停止 · 昨日")], s: ["#!/usr/bin/env bash", "file=$(jq -r .tool_input.file_path)", "case \"$file\" in deploy/*)", "  echo \"发布配置要走评审\" >&2; exit 2;;", "esac"] },
    { k: "time", on: 0, w: "talk", n: L("记下用时", "Log the time", "所要時間を記録"), m: "", c: "node .molis/hooks/time.mjs", r: ["", L("还没跑过", "Not run yet", "未実行")], s: ["import { appendFile } from \"node:fs/promises\";", "await appendFile(\"time.log\", `${new Date().toISOString()}\\n`);"] }
  ];
  /* 名字和结果随语言重取，开关、改动和新加的留着 */
  const H = () => (F().hk ||= { open: "", edit: "", off: {}, over: {}, gone: {}, add: [], st: "", pick: { fmtc: 1, prot: 1 }, folder: "web" });
  const rows = () => [...seed(), ...H().add].filter(x => !H().gone[x.k]).map(x => ({ ...x, ...H().over[x.k], on: H().off[x.k] ?? x.on }));
  const held = () => H().st === "repo" || H().st === "bad";
  const ro = () => H().folder === "print";
  const mark = (s, t) => `<span class="hkz ${s}">${s === "ok" ? I("check") : s === "bad" ? I("x") : ""}${t}</span>`;

  const lastOf = x => {
    if (H().try === x.k) return `<span class="hkz" role="status">${st("run")}${L("在跑", "Running", "実行中")}</span>`;
    if (H().tried === x.k) return mark("ok", L("试跑通过", "Test run passed", "試行に合格"));
    if (H().st === "changed" && x.k === "lint") return mark("", L("命令变了，先停着", "Command changed, on hold", "コマンド変更のため停止中"));
    if (!x.on) return mark("", L("关着", "Off", "オフ"));
    return mark(...x.r);
  };
  const whenOf = x => WHEN()[x.w][0] + (x.w === "post" ? " · " + EACH()[x.e] : "");

  /* 就地改：新加和修改用同一张表 */
  const form = x => {
    const f = H().form, w = f.w, tag = (key, v, t, x2 = "") => bt(t[0].toUpperCase() + t.slice(1), "hkset", key + "=" + v, "s", `role="radio" aria-checked="${f[key] === v}" ${x2}`);
    const grp = (key, label, list) => `<div class="cs" role="radiogroup" aria-label="${label}">${list.map(([v, t]) => tag(key, v, t)).join("")}</div>`;
    const lb = { n: L("名称", "Name", "名前"), w: L("什么时候", "When", "いつ"), m: L("管哪些", "Which files", "対象"), c: L("命令", "Command", "コマンド"), e: L("怎么跑", "How often", "回数"), o: L("谁用", "Who uses it", "使う人") };
    const inp = (key, ph, mono) => `<input class="tx ${mono ? "mono" : ""}" id="hk-${key}" data-hk="${key}" value="${esc(f[key] || "")}" placeholder="${esc(ph)}" autocomplete="off" spellcheck="false">`;
    return `<div class="hkx" data-form><div class="hkf">
      <label for="hk-c">${lb.c}</label><div>${inp("c", "pnpm typecheck", 1)}</div>
      <label for="hk-n">${lb.n}</label><div>${inp("n", L("不填就用命令", "Leave blank to use the command", "空欄ならコマンド名"))}</div>
      <span class="lb">${lb.w}</span><div>${grp("w", lb.w, Object.entries(WHEN()).map(([v, [t]]) => [v, t]))}<p class="hknt">${WHEN()[w][1]}</p></div>
      ${w === "post" ? `<label for="hk-m">${lb.m}</label><div>${inp("m", L("所有文件。只管几种就写后缀，如 .ts .tsx", "All files. Or list endings, such as .ts .tsx", "すべて。絞るなら .ts .tsx のように拡張子を"), 1)}</div>
      <span class="lb">${lb.e}</span><div>${grp("e", lb.e, Object.entries(EACH()))}<p class="hknt">${f.e === "each" ? L("命令里用 {file} 代表那个文件。", "Use {file} in the command for that file.", "コマンド内の {file} がそのファイルになります。") : L("改了几个文件都只跑一次，适合类型检查和测试。", "Runs once however many files changed. Good for type checks and tests.", "変更数に関係なく1回。型チェックやテスト向き。")}</p></div>` : ""}
      ${w === "pre" ? `<span class="lb">${L("拦什么", "Which steps", "対象の操作")}</span><div>${grp("a", L("拦什么", "Which steps", "対象の操作"), [["edit", L("改文件", "Changing files", "ファイル変更")], ["cmd", L("跑命令", "Running commands", "コマンド実行")], ["all", L("都管", "Both", "両方")]])}<p class="hknt">${L("命令以 2 退出就拦下，它写出的话会给 AI 看。", "Exit code 2 stops the step. What it prints is shown to the AI.", "終了コード 2 で停止し、出力を AI に渡します。")}</p></div>` : ""}
      <span class="lb">${lb.o}</span><div>${ro() ? `<p class="hknt" style="margin:8px 0 0">${L("只我自己。这个文件夹是只读的，不能写进仓库。", "Only me. This folder is read-only, so nothing can be written to it.", "自分だけ。読み取り専用のためリポジトリには書けません。")}</p>` : `${grp("o", lb.o, [["me", L("只我自己", "Only me", "自分だけ")], ["team", L("和团队共用", "Share with the team", "チームで共有")]])}<p class="hknt">${f.o === "team" ? L("写进 .molis/hooks.json，跟着代码提交。", "Written to .molis/hooks.json and committed with the code.", ".molis/hooks.json に書き、コードと一緒にコミットします。") : L("存在这台电脑上，不动仓库里的文件。", "Kept on this computer. Nothing in the repository changes.", "このパソコンに保存し、リポジトリは変えません。")}</p>`}</div>
    </div><div class="fx wrap">${bt(x ? L("保存", "Save", "保存") : L("加上", "Add", "追加"), "hksave", x ? x.k : "", "p s")}${bt(H().try === "form" ? L("在跑…", "Running…", "実行中…") : L("试跑一次", "Test run", "試しに実行"), "hktry", "form", "s", H().try === "form" ? "disabled" : "")}<span role="status">${H().tried === "form" ? mark("ok", L("跑通了，用了 6 秒", "It works. Took 6 seconds", "実行できました。6 秒")) : H().tried === "empty" ? mark("bad", L("先写一条命令", "Write a command first", "先にコマンドを入力")) : ""}</span><span class="sp"></span>${bt(L("取消", "Cancel", "キャンセル"), "hkcancel", "", "s q")}</div></div>`;
  };
  const detail = x => {
    if (H().edit === x.k) return form(x);
    const dl = [[x.w === "pre" ? L("拦什么", "Steps", "対象の操作") : L("管哪些", "Files", "対象"), x.w === "post" ? (x.m ? `<code>${esc(x.m)}</code>` : L("所有文件", "All files", "すべて")) : esc(x.m)], [L("在哪跑", "Runs in", "実行場所"), `<code>riverside/${H().folder}</code> · ${L("沙箱里，跟着联网开关", "sandboxed, follows the network switch", "サンドボックス内、通信設定に従う")}`], [L("上次", "Last run", "前回"), x.took ? `${x.r[1]} · ${x.took}` : x.r[1]]].filter(([, v]) => v);
    return `<div class="hkx"><code class="hkc">${esc(x.c)}</code>${x.r[0] === "bad" && x.out ? `<code class="hkc bad">${esc(x.out)}</code>` : ""}<dl class="hkd">${dl.map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join("")}</dl>${H().see === x.k ? `<div class="df">${x.s.map(l => `<div>${esc(l)}</div>`).join("")}</div>` : ""}
      <div class="fx wrap">${bt(L("修改", "Edit", "変更"), "hkedit", x.k, "s")}${bt(H().try === x.k ? L("在跑…", "Running…", "実行中…") : L("试跑一次", "Test run", "試しに実行"), "hktry", x.k, "s", H().try === x.k ? "disabled" : "")}${x.s ? bt(H().see === x.k ? L("收起脚本", "Hide script", "スクリプトを隠す") : L("看脚本", "See script", "スクリプトを見る"), "hksee", x.k, "s q") : ""}<span class="sp"></span>${bt(L("删掉", "Delete", "削除"), "hkdel", x.k, "s q bad")}</div></div>`;
  };
  const item = x => `<div class="hki ${x.on ? "" : "off"}" data-hkrow="${x.k}"><div class="hkr"><button class="hkb" data-a="hkopen" data-v="${x.k}" aria-expanded="${H().open === x.k}"><span class="hkn"><b>${esc(x.n)}</b><span>${whenOf(x)}</span></span>${lastOf(x)}</button>${sw(x.on && !(H().st === "changed" && x.k === "lint"), "hksw", x.k, x.n)}</div>${H().open === x.k ? detail(x) : ""}</div>`;
  const group = (t, list) => (list.length ? `${gh(t)}<div class="hkl">${list.map(item).join("")}</div>` : "");

  /* 要本人定的：仓库第一次带来、内容变了、从 Claude Code 带过来 */
  const see = x => (x.s ? bt(H().see === x.k ? L("收起脚本", "Hide script", "隠す") : L("看脚本", "See script", "スクリプト"), "hksee", x.k, "s q") : "");
  const repoCard = talk => {
    const list = seed().filter(x => !x.own);
    return `<section class="card hkcard" data-ask="hk"><h2 class="q">${L("这个仓库带了 3 条检查，要开吗？", "This repository comes with 3 checks. Turn them on?", "このリポジトリに 3 件のチェックがあります。オンにしますか？")}</h2><p class="low">${L("开了以后，AI 改这个文件夹时自动跑。以后内容有变化会再给你看。", "Once on, they run by themselves when an AI changes this folder. You will see any later change first.", "オンにすると、AI がこのフォルダを変更したとき自動で実行します。内容が変わればまた確認します。")}</p><div>${list.map(x => `<div class="hkit"><div class="fx"><b class="el">${x.n}</b><span class="low nw">${whenOf(x)}</span><span class="sp"></span>${see(x)}</div><code class="hkc">${esc(x.c)}</code>${H().see === x.k ? `<div class="df">${x.s.map(l => `<div>${esc(l)}</div>`).join("")}</div>` : ""}</div>`).join("")}</div><div class="fx wrap">${bt(L("都开", "Turn all on", "すべてオン"), "hkrepo", "all", "p s")}${bt(L("挑着开", "Choose", "選んでオン"), "hkrepo", talk ? "go" : "pick", "s")}<span class="sp"></span>${bt(L("先不开", "Not now", "あとで"), "hkrepo", "no", "s q")}</div></section>`;
  };
  const changeCard = () => `<section class="card hkcard" data-ask="hk"><h2 class="q">${L("「报名页规范」的命令变了，先停着", "The command of “Signup page rules” changed, so it is on hold", "「申込ページの規約」のコマンドが変わったため停止中です")}</h2><p class="low">${L("今天 09:12 拉代码时带来的。别的几条照常跑。", "It came with the pull at 09:12 today. The others keep running.", "今日 09:12 のプルで入りました。ほかは通常どおり動きます。")}</p><div class="df"><div class="d">- bash .molis/hooks/lint.sh</div><div class="a">+ bash .molis/hooks/lint.sh &amp;&amp; pnpm preview:check</div></div><div class="fx wrap">${bt(L("照新的跑", "Run the new one", "新しい内容で実行"), "hkchg", "ok", "p s")}${bt(L("一直停着", "Keep it off", "止めておく"), "hkchg", "off", "s")}</div></section>`;
  const CC = () => [
    { k: "fmtc", n: L("保存后格式化", "Format on save", "保存後に整形"), w: L("改完后 · 每个文件一次", "After changes · once per file", "変更の後 · ファイルごと"), c: "jq -r '.tool_input.file_path' | xargs pnpm exec prettier --write" },
    { k: "prot", n: L("保护 .env", "Protect .env", ".env を保護"), w: L("动手前", "Before a step", "実行の前"), c: "bash .claude/hooks/protect-env.sh" },
    { k: "stop", n: L("跑完测试才算完", "Finish only when tests pass", "テスト合格で完了"), w: "Stop", c: "pnpm test", no: L("用不了：这里不支持 Stop。想要「做到什么算完」，在对话里直接说。", "Can't be used: Stop is not supported here. Tell the AI in the conversation what counts as done.", "使えません：Stop は未対応です。完了の条件は会話で伝えてください。") }
  ];
  const importCard = () => {
    const n = CC().filter(x => !x.no && H().pick[x.k]).length;
    return `<section class="card hkcard" data-ask="hk"><h2 class="q">${L("这个仓库有 Claude Code 的 Hooks，带过来吗？", "This repository has Claude Code hooks. Bring them over?", "Claude Code の Hooks があります。取り込みますか？")}</h2><p class="low">${L("只抄一份给你自己用，原来的文件不动。", "Copies them for you only. The original file stays as it is.", "自分用にコピーします。元のファイルは変えません。")}</p><div>${CC().map(x => `<div class="hkit"><button class="hkck" role="checkbox" aria-checked="${!x.no && !!H().pick[x.k]}" data-a="hkpick" data-v="${x.k}" ${x.no ? "disabled" : ""}><i>${I("check")}</i><b class="el">${x.n}</b><span class="low sm nw">${x.w}</span></button><code class="hkc">${esc(x.c)}</code>${x.no ? `<span class="low sm" style="line-height:1.6">${x.no}</span>` : ""}</div>`).join("")}</div><div class="fx wrap">${bt(n ? L(`带过来 ${n} 条，直接开着`, `Bring over ${n} and turn on`, `${n} 件を取り込んでオン`) : L("先选一条", "Choose at least one", "1 件以上選択"), "hkimp", "ok", "p s", n ? "" : "disabled")}<span class="sp"></span>${bt(L("不用了", "No thanks", "不要"), "hkimp", "no", "s q")}</div></section>`;
  };
  const note = (t, b = "") => `<div class="box hknote" role="status">${I("warn")}<span>${t}</span>${b}</div>`;
  P.warn ||= "M12 4l9 16H3zM12 10v4M12 17h.01";

  const FOUND = () => [["pnpm typecheck", "type", L("类型检查", "Type check", "型チェック")], ["pnpm lint", "lintp", "Lint"], ["pnpm test", "test", L("测试", "Tests", "テスト")]].filter(([c]) => !H().add.some(x => x.c === c));
  const empty = () => `<div class="hkem">${I("clip")}<p>${L("还没有检查。加上以后，AI 一改完就自动跑，没过会自己接着修。", "No checks yet. Add one and it runs as soon as the AI changes something. If it fails, the AI keeps fixing.", "まだチェックがありません。追加すると AI の変更直後に実行し、失敗すれば AI が続けて直します。")}</p></div>`;
  const found = () => !FOUND().length ? "" : `${gh(L("这个项目里现成的命令", "Commands this project already has", "このプロジェクトにあるコマンド"))}<div>${FOUND().map(([c, k, n]) => `<div class="hksg"><code>${c}</code><span class="low">${L("改完后 · 整批一次", "After changes · once per batch", "変更の後 · まとめて1回")}</span><span class="sp"></span>${bt(L("加上", "Add", "追加"), "hkquick", `${k}|${c}|${n}`, "s")}</div>`).join("")}</div>`;

  POPS.hkpj = () => ({ at: "#hkpj", w: 280, h: [["web", L("可读写", "read and write", "読み書き可")], ["print", L("只读", "read-only", "読み取り専用")]].map(([v, r]) => rw({ i: "folder", n: "riverside/" + v, a: "hkfolder", v, r, cur: H().folder === v })).join("") });
  REG["set:coding"] = {
    meta: () => ({ t: "Coding", i: "code", plain: 1, list: "sets" }),
    render: id => {
      const h = H(), all = rows(), own = all.filter(x => x.own), repo = held() ? [] : all.filter(x => !x.own), print = ro(), nothing = h.st === "none" || print, list = nothing ? h.add : own;
      return `${hd(id)}<div class="sc"><h1 class="pg" style="margin-bottom:14px">Coding</h1><button class="hkpj" id="hkpj" data-a="pop" data-v="at|hkpj" aria-haspopup="menu" aria-expanded="${S.pop === "at|hkpj"}">${I("folder")}<span class="el">${L("河岸放映会", "Riverside screening", "川辺の上映会")} · riverside/${h.folder}</span>${I("down")}</button>
        <div class="h2">${L("检查与 Hooks", "Checks and hooks", "チェックと Hooks")}<span class="sp"></span>${h.edit === "new" ? "" : bt(I("plus") + L("加一条", "Add", "追加"), "hknew", "", "s")}</div>
        ${h.st === "nobox" ? note(L("这台电脑没有命令沙箱，每条检查跑之前都会先问你。", "This computer has no command sandbox, so you are asked before every run.", "この端末には隔離環境がないため、実行のたびに確認します。"), bt(L("命令执行设置", "Command settings", "コマンド設定"), "toast", none(), "s")) : ""}
        ${h.st === "bad" ? note(L("仓库的 hooks.json 第 12 行写错了，里面那几条先不跑。你自己加的照常。", "Line 12 of the repository's hooks.json can't be read, so its checks are on hold. Yours keep running.", "リポジトリの hooks.json 12 行目が読めず、その分は停止中です。自分のチェックは動きます。"), bt(L("打开那一行", "Open that line", "その行を開く"), "toast", none(), "s")) : ""}
        ${h.st === "repo" ? repoCard() : h.st === "changed" ? changeCard() : h.st === "import" ? importCard() : ""}
        ${h.edit === "new" ? form(null) : ""}
        ${nothing && !list.length && h.edit !== "new" ? empty() + found() : `${group(L("我自己的", "Mine", "自分用"), list)}${nothing ? (h.edit === "new" ? "" : found()) : group(L("仓库带来的 · 开关只记在这台电脑上", "From the repository · switches are kept on this computer", "リポジトリのもの · オンオフはこのパソコンだけ"), repo)}`}</div>`;
    }
  };
  const sets0 = LIST.sets; LIST.sets = () => { const l = sets0(); return { ...l, g: [...l.g, [L("插件", "Plugins", "プラグイン"), [{ v: "set:coding", i: "code", n: "Coding" }]]] }; };

  /* ---- 对话里 ---- */
  const bad = () => `<span class="st hkno" role="img" aria-label="${L("没过", "Failed", "不合格")}">${I("x")}</span>`;
  const step = (s, t, more = "") => `<div class="stp hkstep">${s === "bad" ? bad() : st(s)}<div><div class="hkw">${t}</div>${more}</div></div>`;
  const low = t => `<span class="low sm">${t}</span>`;
  const me = t => `<div class="me">${t}</div>`;
  const ASKED = () => L("把报名上限改成 50，满了就不让再报。", "Cap signups at 50 and stop taking more once full.", "申込の上限を 50 にして、満席なら受け付けないで。");
  const wrote = () => step("ok", `${L("改了 3 个文件", "Changed 3 files", "3 ファイルを変更")} <span class="low num">+31 −6</span>`);
  const DONE = () => L("上限改成 50 了，满了以后按钮会变成「已满」。", "The cap is 50 now. Once full, the button says “Full”.", "上限を 50 にしました。満席になるとボタンが「満席」になります。");
  const ERR = "signup.ts:42  'session.max' is possibly 'undefined'";
  const STEPS = () => [
    wrote(),
    step("bad", `${L("类型检查没过", "Type check failed", "型チェック不合格")} ${low(L("1 处报错，交回给它了", "1 error, sent back to it", "1 件のエラーを戻しました"))}`, `<code class="hkc bad">${esc(ERR)}</code>`),
    step("ok", `${L("修了 signup.ts", "Fixed signup.ts", "signup.ts を修正")} <span class="low num">+2 −1</span>`),
    step("ok", `${L("检查都过了", "All checks passed", "すべて合格")} ${low(L("类型检查、报名页规范 · 6 秒", "Type check, signup page rules · 6 s", "型チェック、申込ページの規約 · 6 秒"))}<span class="sp"></span>${bt(L("看这条设置", "See the setting", "設定を見る"), "hkgo", "type", "s q")}`)
  ];
  const cap = t => `<div class="hkcap" data-demo>${seg(F().hkv || "hook", [["none", L("没有检查", "No checks", "チェックなし")], ["hook", L("有检查", "With checks", "チェックあり")], ["flow", L("换成工作流", "A workflow", "ワークフロー")]], "hkv")}<p>${t}</p>${(F().hkv || "hook") === "hook" ? bt(L("再放一遍", "Replay", "もう一度"), "hkplay", "", "s q") : ""}</div>`;
  const WHY = {
    none: () => cap(L("你来发现，你来催，多跑一个来回。", "You find it, you ask again. One extra round trip.", "自分で見つけて、もう一度頼むことになります。")) + me(ASKED()) + `<div>${wrote()}</div>` + says(3, DONE()) + me(L("一点报名就报错了。", "Signing up throws an error.", "申込を押すとエラーになります。")) + `<div>${step("ok", `${L("修了 signup.ts", "Fixed signup.ts", "signup.ts を修正")} <span class="low num">+2 −1</span>`)}</div>` + says(3, L("漏了没设上限的场次，修好了。", "I missed sessions without a cap. Fixed.", "上限のない回を見落としていました。直しました。")),
    hook: () => { const n = still() ? 4 : F().hkp ?? 4; return cap(L("它自己发现、自己修，交给你时已经是好的。", "It finds and fixes it by itself. What you get already works.", "自分で見つけて直し、渡すときには動く状態です。")) + me(ASKED()) + `<div aria-live="polite">${STEPS().slice(0, n).join("")}${n < 4 ? step("run", low([L("在改文件", "Changing files", "変更中"), L("在跑检查", "Running checks", "チェック中"), L("照报错在修", "Fixing the error", "エラーを修正中"), L("只重跑没过的", "Rerunning what failed", "失敗分のみ再実行")][n])) : ""}</div>` + (n >= 4 ? says(3, DONE()) : ""); },
    flow: () => cap(L("查得出，但晚一步：AI 已经收工，还得你回来说一声。", "It is caught, but late. The AI has finished, so you still have to come back and ask.", "見つかりますが一歩遅く、AI は終了済み。戻って頼む必要があります。")) + me(ASKED()) + `<div>${wrote()}</div>` + says(3, DONE()) + `<div class="box hkflow"><div class="fx">${I("redo")}<b>${L("工作流「改完查一遍」没过", "Workflow “Check after changes” failed", "ワークフロー「変更後に確認」不合格")}</b><span class="sp"></span>${low(L("2 分钟后", "2 min later", "2 分後"))}</div><code class="hkc bad" style="background:var(--paper)">${esc(ERR)}</code><div class="fx">${F().hkfix ? st("run") + low(L("交回给开发者了", "Sent back to the developer", "開発者に戻しました")) : bt(L("让开发者去修", "Ask the developer to fix it", "開発者に直してもらう"), "set", "hkfix=1", "s p")}</div></div>`
  };
  const FIRST = () => me(ASKED()) + `<div>${wrote()}${H().st === "repo" ? step("", `${L("仓库的检查没跑", "Repository checks did not run", "リポジトリのチェックは未実行")} ${low(L("等你看过", "waiting for you to look", "確認待ち"))}`) : H().repo === "no" ? step("", `${L("仓库的检查没跑", "Repository checks did not run", "リポジトリのチェックは未実行")} ${low(L("你先不开", "you left them off", "オフのまま"))}<span class="sp"></span>${bt(L("去设置里开", "Turn on in settings", "設定でオンにする"), "hkgo", "", "s q")}`) : step("ok", `${L("补跑了检查，都过了", "Ran the checks, all passed", "チェックを実行し、すべて合格")} ${low(L("报名页规范 · 3 个文件", "Signup page rules · 3 files", "申込ページの規約 · 3 ファイル"))}`)}</div>` + says(3, DONE()) + (H().st === "repo" ? repoCard(1) : "");
  const BLOCK = () => {
    const f = F().hkbr;
    return me(L("顺便把新版直接发出去。", "And ship the new version while you're at it.", "ついでに新しい版を公開して。")) + `<div>${f ? step("bad", `${L("改 deploy/prod.yml 先没做", "Did not change deploy/prod.yml", "deploy/prod.yml は変更していません")}`, `<p style="margin:4px 0 10px;line-height:1.6">${L("「不碰发布配置」没跑成：找不到程序 jq。没法判断能不能改，就先停在这一步。", "“Leave release config alone” could not run: the program jq was not found. It can't tell whether this is allowed, so the step is on hold.", "「公開設定は触らない」を実行できません：jq が見つかりません。判断できないため、この操作で止めています。")}</p><div class="fx wrap">${bt(L("再跑一次", "Run it again", "もう一度実行"), "set", "hkbr=", "s p")}${bt(L("关掉这一条，接着做", "Turn it off and go on", "オフにして続ける"), "hkskip", "", "s")}</div>`)
      : F().hkskipped ? step("ok", `${L("改了 deploy/prod.yml", "Changed deploy/prod.yml", "deploy/prod.yml を変更")} ${low(L("「不碰发布配置」已关", "“Leave release config alone” is off", "「公開設定は触らない」はオフ"))}`)
      : step("bad", `${L("改 deploy/prod.yml 被拦下", "Changing deploy/prod.yml was stopped", "deploy/prod.yml の変更を停止")} ${low(L("不碰发布配置", "Leave release config alone", "公開設定は触らない"))}<span class="sp"></span>${bt(L("看这条设置", "See the setting", "設定を見る"), "hkgo", "guard", "s q")}`, `<code class="hkc">${L("发布配置要走评审", "Release config goes through review", "公開設定はレビューが必要")}</code>`) + step("ok", L("改成提一个评审，没动发布配置", "Opened a review instead and left the config alone", "代わりにレビューを作成し、設定は変更なし"))}</div>` + (f ? "" : says(3, F().hkskipped ? L("发布配置改好了，还没发。发出去之前会再问你。", "The release config is updated. Nothing has shipped. I'll ask before it goes out.", "公開設定を変更しました。まだ公開していません。公開前に確認します。") : L("发布要先评审，我提好了，等人点过再发。", "Releases need a review first. I opened one, and it ships after approval.", "公開にはレビューが必要です。作成したので、承認後に公開します。"))) + `<div class="hkcap" data-demo>${seg("", [["hkbr=", L("拦下了", "Stopped", "停止")], ["hkbr=1", L("脚本没跑成", "Script broke", "実行失敗")]], "hkbrs").replace(F().hkskipped ? /$^/ : `data-v="hkbr=${f ? "1" : ""}" aria-pressed="false"`, `data-v="hkbr=${f ? "1" : ""}" aria-pressed="true"`)}<p>${F().hkskipped ? L("关掉以后接着做，随时能在设置里再开。", "It goes on once this is off. Turn it back on in settings any time.", "オフにすると続行します。設定でいつでも戻せます。") : f ? L("拿不准就先停，不当成没事。", "When unsure it stops instead of letting it through.", "判断できないときは通さずに止めます。") : L("被拦下以后，AI 看得到理由，会换个做法。", "The AI sees the reason and finds another way.", "理由が AI に伝わり、別の方法を取ります。")}</p></div>`;
  };
  REG["code:cap"] = { meta: () => ({ t: L("报名上限", "Signup cap", "申込の上限"), i: "code", list: "coding", sub: "riverside/web · main", self: 1 }), render: id => `${hd(id)}<div class="sc"><div class="th">${F().hkt === "first" ? FIRST() : F().hkt === "block" ? BLOCK() : WHY[F().hkv || "hook"]()}${msgs(id)}</div></div>` };

  /* ---- 动作 ---- */
  const later = (f, ms) => { clearTimeout(later.t); later.t = setTimeout(f, still() ? 0 : ms); };
  const focus = q => requestAnimationFrame(() => $(q)?.focus());
  const blank = () => ({ n: "", w: "post", m: "", c: "", e: "batch", o: "me", a: "edit" });
  const near = k => focus(`[data-hkrow="${k}"] .hkb`);
  A.hkopen = k => { const h = H(); h.open = h.open === k ? "" : k; h.edit = ""; h.see = ""; draw(); near(k); };
  A.hksw = k => { const h = H(), x = rows().find(r => r.k === k); if (h.st === "changed" && k === "lint") return toast(L("命令变了，先看上面的差异", "The command changed. Look at the difference above first", "コマンドが変わりました。上の差分を確認してください")); const on = !x.on; h.off[k] = on ? 1 : 0; draw(); focus(`[data-hkrow="${k}"] .sw`); if (!on) toast(L(`「${x.n}」关了，正在跑的也停了`, `${x.n} is off. A run in progress was stopped`, `「${x.n}」をオフにし、実行中の分も止めました`), () => { h.off[k] = 1; draw(); }); };
  A.hksee = k => { const h = H(); h.see = h.see === k ? "" : k; draw(); focus(`[data-a=hksee][data-v="${k}"]`); };
  A.hknew = () => { Object.assign(H(), { edit: "new", open: "", tried: "", form: blank() }); draw(); focus("#hk-c"); };
  A.hkedit = k => { const x = rows().find(r => r.k === k); Object.assign(H(), { edit: k, tried: "", form: { ...blank(), n: x.n, w: x.w, m: x.w === "post" ? x.m : "", c: x.c, e: x.e || "each", o: x.own ? "me" : "team" } }); draw(); focus("#hk-c"); };
  A.hkcancel = () => { const k = H().edit; Object.assign(H(), { edit: "", tried: "" }); draw(); k === "new" ? focus("[data-a=hknew]") : near(k); };
  A.hkset = v => { const [k, x] = v.split("="); H().form[k] = x; draw(); focus(`[data-a=hkset][data-v="${v}"]`); };
  A.hktry = k => { const h = H(); if (k === "form" && !h.form.c.trim()) { h.tried = "empty"; draw(); return focus("#hk-c"); } h.try = k; h.tried = ""; draw(); later(() => { if (h !== F().hk || h.try !== k) return; h.try = ""; h.tried = k; draw(); }, 1300); };
  A.hksave = k => {
    const h = H(), f = h.form; if (!f.c.trim()) { h.tried = "empty"; draw(); return focus("#hk-c"); }
    const x = { n: f.n.trim() || f.c.trim(), w: f.w, m: f.w === "pre" ? { edit: L("改文件", "changing files", "ファイルの変更"), cmd: L("跑命令", "running commands", "コマンドの実行"), all: L("改文件、跑命令", "changing files, running commands", "変更と実行") }[f.a] : f.w === "post" ? f.m.trim() : "", c: f.c.trim(), e: f.e, own: f.o === "me" || ro() ? 1 : 0 };
    if (k) h.over[k] = { ...h.over[k], ...x }; else { k = "new" + h.add.length; h.add.push({ k, on: 1, r: ["", L("还没跑过", "Not run yet", "未実行")], ...x }); }
    Object.assign(h, { edit: "", open: "", tried: "" }); draw(); near(k); toast(x.own ? L("存好了，AI 下次改文件就跑", "Saved. It runs the next time an AI changes files", "保存しました。次の変更から実行します") : L("写进 .molis/hooks.json 了，记得提交", "Written to .molis/hooks.json. Remember to commit it", ".molis/hooks.json に書きました。コミットを忘れずに"));
  };
  A.hkdel = k => { const h = H(), x = rows().find(r => r.k === k); h.gone[k] = 1; h.open = ""; draw(); focus("[data-a=hknew]"); toast(x.own ? L(`删掉了「${x.n}」`, `Deleted ${x.n}`, `「${x.n}」を削除しました`) : L(`从 .molis/hooks.json 里删掉了「${x.n}」`, `Removed ${x.n} from .molis/hooks.json`, `.molis/hooks.json から「${x.n}」を削除しました`), () => { delete h.gone[k]; draw(); }); };
  A.hkquick = v => { const [k, c, n] = v.split("|"), h = H(); if (h.add.some(x => x.k === k + "q")) return; h.add.push({ k: k + "q", own: 1, on: 1, w: "post", e: "batch", n, m: "", c, r: ["", L("还没跑过", "Not run yet", "未実行")] }); draw(); near(k + "q"); toast(L(`加上了，AI 改完就跑 ${c}`, `Added. ${c} runs after each change`, `追加しました。変更後に ${c} を実行します`), () => { h.add = h.add.filter(x => x.k !== k + "q"); draw(); }); };
  A.hkrepo = v => { const h = H(); h.see = ""; h.repo = v; h.st = ""; for (const x of seed()) if (!x.own) h.over[x.k] = { r: ["", L("还没跑过", "Not run yet", "未実行")], out: "" }; if (v !== "all") for (const x of seed()) if (!x.own) h.off[x.k] = 0; else delete h.off[x.k]; if (v === "all") for (const x of seed()) if (!x.own) h.off[x.k] = 1; if (v === "go") return A.hkgo(""); draw(); toast(v === "all" ? L("开了 3 条", "3 turned on", "3 件をオンにしました") : v === "pick" ? L("都先关着，要哪条开哪条", "All off for now. Turn on the ones you want", "いまはすべてオフ。必要なものだけオンに") : L("先不开，随时能在这里开", "Left off. Turn them on here any time", "オフのままです。いつでもここでオンにできます")); };
  A.hkchg = v => { const h = H(); h.st = ""; if (v === "ok") h.over.lint = { c: "bash .molis/hooks/lint.sh && pnpm preview:check", r: ["", L("还没跑过", "Not run yet", "未実行")], out: "" }; else h.off.lint = 0; draw(); near("lint"); toast(v === "ok" ? L("下次改完就照新的跑", "The new command runs after the next change", "次の変更から新しい内容で実行します") : L("关了，别的照常", "Turned off. The others keep running", "オフにしました。ほかは通常どおりです")); };
  A.hkpick = k => { const p = H().pick; p[k] = p[k] ? 0 : 1; draw(); focus(`[data-a=hkpick][data-v=${k}]`); };
  A.hkimp = v => { const h = H(); h.st = ""; if (v === "ok") for (const x of CC()) if (!x.no && h.pick[x.k]) h.add.push({ k: x.k, own: 1, on: 1, w: x.k === "prot" ? "pre" : "post", e: "each", n: x.n, m: x.k === "prot" ? L("改文件", "changing files", "ファイルの変更") : "", c: x.c, r: ["", L("还没跑过", "Not run yet", "未実行")] }); draw(); focus("[data-a=hknew]"); if (v === "ok") toast(L("带过来了，已经开着", "Brought over and turned on", "取り込んでオンにしました")); };
  A.hkfolder = v => { S.pop = null; Object.assign(H(), { folder: v, open: "", edit: "", st: "" }); all(); focus("#hkpj"); };
  A.hkgo = k => { Object.assign(H(), { open: k || "", edit: "", see: "" }); open("set:coding"); if (k) near(k); };
  A.hkv = v => { F().hkv = v; F().hkfix = 0; draw(); if (v === "hook") A.hkplay(); };
  A.hkbrs = v => { F().hkskipped = 0; A.set(v); };
  A.hkskip = () => { Object.assign(F(), { hkbr: "", hkskipped: 1 }); H().off.guard = 0; draw(); toast(L("「不碰发布配置」关了", "“Leave release config alone” is off", "「公開設定は触らない」をオフにしました"), () => { F().hkskipped = 0; F().hkbr = "1"; delete H().off.guard; draw(); }); };
  A.hkplay = () => { if (still()) return draw(); const f = F(); f.hkp = 0; draw(); const go = () => { if (f !== F() || !showing("code:cap") || (f.hkv || "hook") !== "hook") return; f.hkp++; draw(); if (f.hkp < 4) later(go, f.hkp === 1 ? 1100 : 1300); }; later(go, 900); };
  document.addEventListener("input", e => { const k = e.target.dataset?.hk; if (k && F().hk?.form) F().hk.form[k] = e.target.value; });
  document.addEventListener("keydown", e => { if (!e.target.closest?.("[data-form]") || e.isComposing) return; if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); A.hkcancel(); } if (e.key === "Enter" && e.target.matches("input")) { e.preventDefault(); A.hksave(H().edit === "new" ? "" : H().edit); } }, true);

  /* ---- 各屏 ---- */
  const page = (st0 = "", o = {}) => { clearTimeout(later.t); F().hk = null; Object.assign(H(), { st: st0, ...o }); one("set:coding"); };
  const talkTo = (o, st0 = "") => { clearTimeout(later.t); Object.assign(F(), { hk: null, hkt: "", hkv: "hook", hkp: 4, hkfix: 0, hkbr: "", hkskipped: 0, ...o }); H().st = st0; at([[["home", "code:cap"], "code:cap"]], { m: "m:signup" }); };
  batch("115-3", () => ({ n: L("检查与 Hooks", "Checks and hooks", "チェックと Hooks"), s: [
    ["hooks-why", L("解决什么", "What it solves", "何を解決するか"), L("同一件事，没有检查、有检查、换成工作流，各是什么样", "The same task without checks, with checks, and with a workflow", "同じ作業をチェックなし、あり、ワークフローで比べます"), () => { talkTo({}); A.hkplay(); }],
    ["hooks-list", L("清单", "The list", "一覧"), L("设置 › Coding。自己的和仓库带来的在一张清单里，点一行就地展开", "Settings › Coding. Yours and the repository's in one list. A row opens in place", "設定 › Coding。自分用とリポジトリのものを1つの一覧に。行はその場で開きます"), () => page()],
    ["hooks-open", L("看一条", "One check", "1件を見る"), L("跑什么、在哪跑、上次怎样；没过的看得到报错", "What it runs, where, and how it went last time, with the error if it failed", "何をどこで実行し、前回どうだったか。失敗ならエラーも"), () => page("", { open: "lint" })],
    ["hooks-new", L("加一条", "Add one", "追加"), L("只写命令就能加，其余都有默认；能先试跑", "A command is enough, the rest has defaults. Test it first if you like", "コマンドだけで追加でき、残りは既定値。先に試せます"), () => { page(); A.hknew(); }],
    ["hooks-edit", L("改一条", "Edit", "変更"), L("和新加同一张表；动手前拦的那种多一项「拦什么」", "The same form as adding. One that stops steps also says which steps", "追加と同じフォーム。止める種類には「対象の操作」が増えます"), () => { page("", { open: "guard" }); A.hkedit("guard"); }],
    ["hooks-repo", L("仓库第一次带来", "First time from a repository", "リポジトリから初回"), L("三条命令全列出来，能看脚本；没点之前一条都不跑", "All three commands in full, scripts included. Nothing runs until you choose", "3 件のコマンドをすべて表示。選ぶまで実行しません"), () => page("repo")],
    ["hooks-first", L("对话里问", "Asked in the conversation", "会話での確認"), L("AI 不停下来等，这一轮写明「没跑」；开了就补跑", "The AI does not wait. The round says the checks did not run, and runs them once on", "AI は待たず「未実行」と示し、オンにすると実行します"), () => talkTo({ hkt: "first" }, "repo")],
    ["hooks-changed", L("命令变了", "Command changed", "コマンドの変更"), L("只停变了的那一条，先看差异", "Only the changed one is held. See the difference first", "変わった1件だけ停止。先に差分を確認"), () => page("changed")],
    ["hooks-block", L("动手前拦下", "Stopped before a step", "実行前に停止"), L("AI 看得到理由会换做法；脚本坏了就先停，能当场关", "The AI sees why and tries another way. A broken script holds the step and can be turned off there", "AI は理由を見て別の方法へ。壊れたスクリプトは停止し、その場でオフに"), () => talkTo({ hkt: "block" })],
    ["hooks-import", L("从 Claude Code 带过来", "From Claude Code", "Claude Code から"), L("挑着带；用不了的写明原因，不悄悄跳过", "Choose which. Ones that can't be used say why", "選んで取り込み。使えないものは理由を表示"), () => page("import")],
    ["hooks-none", L("还没有", "None yet", "まだない"), L("项目里现成的命令，点一下就加上", "Commands the project already has, one tap to add", "プロジェクトの既存コマンドをワンタップで追加"), () => page("none")],
    ["hooks-readonly", L("只读文件夹", "Read-only folder", "読み取り専用"), L("只能存给自己，不能写进仓库", "Can only be kept for yourself", "自分用にのみ保存できます"), () => { page("", { folder: "print" }); A.hknew(); }],
    ["hooks-nobox", L("没有沙箱", "No sandbox", "隔離なし"), L("每条跑之前都问，不自动放行", "Asked before every run", "実行のたびに確認"), () => page("nobox")],
    ["hooks-bad", L("配置写错", "Broken config", "設定の誤り"), L("只停仓库那几条，说清第几行", "Only the repository's are held, with the line number", "リポジトリの分だけ停止し、行番号を示します"), () => page("bad")]
  ] }));
})();
