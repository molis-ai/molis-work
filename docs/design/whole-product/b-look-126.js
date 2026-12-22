/* 126-1 外观与语言：从 12-14 的初版接着细化（改了什么、为什么，写在 README「126-1 怎么做」）。
   四套内置加你自己的；六个颜色边改边看，存了才算数；只提醒、不拦；导入导出只收配色文件；跟助理说给三种；
   恢复默认那一行总用默认的样子画。全部是模拟数据。 */
Object.assign(P, { imp: "M12 4v11M7 10l5 5 5-5M5 20h14", exp: "M12 15V4M7 9l5-5 5 5M5 20h14", warn: "M12 4.5l8.500 15h-17zM12 10v4.500M12 17h.01" });

/* ---- 颜色算术：对比度、色相都是纯数学，不开浏览器，不问模型 ---- */
const hx = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const toHex = a => "#" + a.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
const mixc = (a, b, t) => { const y = hx(b); return toHex(hx(a).map((v, i) => v + (y[i] - v) * t)); };
const lum = h => { const c = hx(h).map(v => v / 255).map(v => (v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)); return .2126 * c[0] + .7152 * c[1] + .0722 * c[2]; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
const hueOf = h => { const [r, g, b] = hx(h).map(v => v / 255), mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn; if (!d) return [0, 0]; const H = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; return [H * 60, d / (1 - Math.abs(mx + mn - 1))]; };
const isHex = v => /^#[0-9a-f]{6}$/i.test(v);

/* ---- 六个颜色。其余的颜色（次要文字、分隔线、浅底）都从底色和文字推出来 ---- */
const PAL6 = ["paper", "ink", "accent", "wait", "ok", "bad"];
const KEYS = () => [["paper", L("底色", "Background", "背景")], ["ink", L("文字", "Text", "文字")], ["accent", L("强调", "Accent", "アクセント")], ["wait", L("等你", "Needs you", "あなた待ち")], ["ok", L("办完", "Done", "完了")], ["bad", L("出错", "Problem", "問題")]];
const BASE = {
  "": { light: { paper: "#ffffff", ink: "#121316", accent: "#3358d4", wait: "#97550b", ok: "#308267", bad: "#bf4147" }, dark: { paper: "#1a1b20", ink: "#f1f2f5", accent: "#93a9ff", wait: "#f2b76b", ok: "#7aceab", bad: "#fa9294" } },
  soft: { light: { paper: "#fbfcfe", ink: "#15202b", accent: "#2c65a8" }, dark: { paper: "#192029", ink: "#ecf1f6" } },
  folio: { light: { paper: "#fafbf6", ink: "#263d35", accent: "#3d7058" }, dark: { paper: "#202a24", ink: "#edf1df" } },
  warm: { light: { paper: "#fffdf8", ink: "#1e1b18", accent: "#286678" }, dark: { paper: "#201d19", ink: "#f2ede6", accent: "#7cb9c8" } }
};
const palOf = (v, m = S.mode) => ({ ...BASE[""][m], ...(BASE[v]?.[m] || {}) });
const BUILT = () => [["", L("极净原生", "Pure Studio", "Pure Studio")], ["soft", L("净透云光", "Soft Workbench", "Soft Workbench")], ["folio", "Folio"], ["warm", L("温润纸案", "Warm Atelier", "Warm Atelier")]];
/* 浅色改了哪一个，深色里对应的那一个跟着算；深色里单独改过的就不再跟 */
const DMAP = { paper: "ink", ink: "paper", accent: "accent", wait: "wait", ok: "ok", bad: "bad" };
const darkOf = l => ({ paper: mixc("#141518", l.ink, .4), ink: mixc("#f2f2f4", l.paper, .6), accent: mixc(l.accent, "#ffffff", .45), wait: mixc(l.wait, "#ffd9a0", .55), ok: mixc(l.ok, "#ffffff", .4), bad: mixc(l.bad, "#ffffff", .4) });

/* ---- 模拟数据 ---- */
const W3 = { light: { wait: "#97550b", ok: "#2f7a55", bad: "#b5403f" }, dark: { wait: "#f0b46a", ok: "#79c99b", bad: "#f2908f" } };
const two = (l, d) => ({ light: { ...W3.light, ...l }, dark: { ...W3.dark, ...d } });
const SALT = () => ({ id: "m1", n: L("海盐", "Sea Salt", "海塩"), from: "soft", dk: [], ...two({ paper: "#f7fafa", ink: "#14272b", accent: "#1f6f7a" }, { paper: "#152022", ink: "#e8f1f1", accent: "#7cc6cf" }) });
const DUSK = () => ({ n: L("晚霞", "Dusk", "夕焼け"), f: L("晚霞.json", "dusk.json", "夕焼け.json"), ...two({ paper: "#fdf8f6", ink: "#2a1d24", accent: "#6b4fa3" }, { paper: "#1f1820", ink: "#f3eaf0", accent: "#b9a4ec" }) });
const FOG = () => ({ id: "m9", n: L("雾", "Fog", "霧"), from: "", dk: [], light: { paper: "#eeece8", ink: "#b9b4aa", accent: "#c3bfdc", wait: "#e2c49a", ok: "#b7d3c3", bad: "#e8baba" }, dark: { paper: "#2b2b2e", ink: "#4a4a50", accent: "#4f4d63", wait: "#5d5140", ok: "#40524a", bad: "#5b4444" } });
const OPTS = () => [
  [["t1", L("烛光", "Candlelight", "ろうそく"), two({ paper: "#fffaf2", ink: "#2b2119", accent: "#3a5ea8" }, { paper: "#211a14", ink: "#f3e9dc", accent: "#8fa8e8" })], ["t2", L("陶土", "Clay", "陶土"), two({ paper: "#fbf4ef", ink: "#2a1f1c", accent: "#2f6b6f" }, { paper: "#231917", ink: "#f4e8e3", accent: "#7cc3c4" })], ["t3", L("麦色", "Wheat", "小麦"), two({ paper: "#fdf9ec", ink: "#26231a", accent: "#4a5f9e" }, { paper: "#201e15", ink: "#f2eeda", accent: "#9fb0e6" })]],
  [["t4", L("亚麻", "Linen", "亜麻"), two({ paper: "#f9f6ef", ink: "#29261f", accent: "#3f5f8f" }, { paper: "#1e1c18", ink: "#efe9dd", accent: "#95ade0" })], ["t5", L("杏仁", "Almond", "アーモンド"), two({ paper: "#fcf6ee", ink: "#2d2219", accent: "#2e6a78" }, { paper: "#221a14", ink: "#f4e9de", accent: "#82c0cc" })], ["t6", L("苔绿", "Moss", "苔"), two({ paper: "#f6f7ef", ink: "#222a1f", accent: "#3d6a8a" }, { paper: "#1a1f18", ink: "#e9eedf", accent: "#8fbcd9" })]]
][F().lkset || 0];
const OPT = v => OPTS().find(x => x[0] === v)?.[2];
const FONTS = () => [["follow", L("跟着外观", "Follow the look", "外観に合わせる")], ["sans", L("系统无衬线", "System Sans", "システムサンセリフ")], ["round", L("Folio 圆润", "Folio Rounded", "Folioラウンド")], ["read", L("宽松阅读", "Relaxed Reading", "ゆったり読書")]];

/* ---- 状态 ---- */
const LK0 = { lkst: "", lkmine: null, lkcur: "", lked: null, lkask: "", lktp: "", lkq: "", lknomodel: false, lkfail: false, lkbad: false, lkchat: false, lkdone: "", lkd2: false, lkto: "", lkf: "follow", lkm: "", lksys: false, lklsys: false, lkd: "std", lkt: "auto", lkmid: "", lkset: 0, calm: false };
let lkTimer = 0;
const lkReset = () => { clearTimeout(lkTimer); Object.assign(F(), structuredClone(LK0)); S.skin = ""; };
const MY = () => F().lkmine || [], myOf = id => MY().find(x => x.id === id);
const off = () => F().lkst === "off" || F().lkst === "load";
const srcNow = () => (F().lkcur ? "m:" + F().lkcur : "b:" + S.skin);
const nameOf = () => (F().lkcur ? myOf(F().lkcur)?.n : BUILT().find(x => x[0] === S.skin)?.[1]) || "";
const skinNow = () => F().lked?.from ?? myOf(F().lkcur)?.from ?? S.skin;
const curPal = () => { const e = F().lked, t = F().lktp && OPT(F().lktp), y = myOf(F().lkcur); return e ? e[S.mode] : t ? t[S.mode] : y ? y[S.mode] : palOf(S.skin); };
const fontName = v => FONTS().find(x => x[0] === v)?.[1] || "";
const uniq = n => (MY().some(x => x.n === n) ? n + " 2" : n);

/* 把眼前该看到的样子放到页面上：在改的草稿 > 在试的方案 > 我的外观 > 内置的 */
const palOn = p => { const ks = [...PAL6, "dot", "edge"]; if (!p) return ks.forEach(k => root.style.removeProperty("--" + k)); PAL6.forEach(k => root.style.setProperty("--" + k, p[k])); root.style.setProperty("--dot", p.wait); root.style.setProperty("--edge", mixc(p.paper, p.ink, .2)); };
function lookOn() {
  const e = F().lked, t = F().lktp && OPT(F().lktp), y = myOf(F().lkcur), p = e ? e[S.mode] : t ? t[S.mode] : y ? y[S.mode] : null;
  if (y) S.skin = y.from; dress(); palOn(p); F().pal = !!p;
  const f = F().lkf === "follow" ? (skinNow() === "folio" ? "round" : "sans") : F().lkf;
  f === "round" ? root.style.setProperty("--face", 'ui-rounded,"SF Pro Rounded","Hiragino Maru Gothic ProN","PingFang SC",sans-serif') : root.style.removeProperty("--face");
  F().lkm === "menlo" ? root.style.setProperty("--mono", "Menlo,monospace") : root.style.removeProperty("--mono");
  F().lkd === "compact" ? (root.dataset.density = "compact") : delete root.dataset.density;
}
/* 换外观时整块轻轻淡一下再换上；开了少一点动效就直接换 */
const swap = f => { const a = $(".app"); if (still() || !a.animate) return f(); a.animate([{ opacity: 1 }, { opacity: .8 }], { duration: 110, easing: "ease-out" }).onfinish = () => { f(); a.animate([{ opacity: .8 }, { opacity: 1 }], { duration: 220, easing: "cubic-bezier(.2,.8,.2,1)" }); }; };

/* ---- 只提醒，不拦：五种看不清，两种分不出 ---- */
const ISSUES = p => {
  const out = [];
  if (ratio(p.ink, p.paper) < 4.5) out.push(["ink", L("文字偏淡，久看会累", "Text is faint and may tire your eyes", "文字が薄く、長く読むと疲れます")]);
  if (ratio(p.accent, p.paper) < 3) out.push(["accent", L("强调偏淡，选中的东西不显眼", "The accent is faint, so selections are hard to spot", "アクセントが薄く、選んだものが目立ちません")]);
  if (ratio(p.wait, p.paper) < 3) out.push(["wait", L("等你偏淡，要你确认的不显眼", "Needs-you is faint, so things waiting for you are easy to miss", "あなた待ちが薄く、確認待ちを見落としやすい")]);
  if (ratio(p.ok, p.paper) < 3) out.push(["ok", L("办完偏淡", "Done is faint", "完了の色が薄い")]);
  if (ratio(p.bad, p.paper) < 3) out.push(["bad", L("出错偏淡", "Problem is faint", "問題の色が薄い")]);
  const [h1, s1] = hueOf(p.accent), [h2, s2] = hueOf(p.wait), dh = Math.min(Math.abs(h1 - h2), 360 - Math.abs(h1 - h2));
  if (s1 > .25 && s2 > .25 && dh < 30) out.push(["clash", L("强调和等你太像，分不出哪件在等你", "Accent and needs-you look alike, so you can't tell what is waiting", "アクセントとあなた待ちが似ていて、確認待ちを見分けにくい")]);
  return out;
};
const READ = p => {
  const is = ISSUES(p); if (!is.length) return `<div class="fx">${st("ok")}<span>${L("看得清", "Easy to read", "読みやすい")}</span></div>`;
  return `<div class="lkis">${is.map(([, t]) => `<div class="fx">${I("warn")}<span>${t}</span></div>`).join("")}</div><div class="fx wrap" style="margin-top:12px">${is.some(([k]) => k !== "clash") ? bt(L("帮我调清楚一点", "Make it clearer", "はっきりさせる"), "lkfix", "", "s") : ""}${is.some(([k]) => k === "clash") ? bt(L("强调换回原来的", "Restore the accent", "アクセントを戻す"), "lkunclash", "", "s q") : ""}<span class="low sm">${L("照样能存", "You can still save it", "このままでも保存できます")}</span></div>`;
};

/* ---- 设置 › 外观与语言 ---- */
const card = (v, n, p, on, mine) => `<div class="lkc"><button class="lkp" role="radio" aria-checked="${on}" tabindex="${on ? 0 : -1}" data-a="lk" data-v="${v}"><span class="lksw" style="background:${p.paper};color:${p.ink}">Aa<b style="background:${p.accent}"></b><i style="background:${p.wait}"></i>${on ? I("check") : ""}</span><span class="lkn"><span class="el">${esc(n)}</span>${mine ? `<small>${L("我的", "Mine", "自分の")}</small>` : ""}</span></button>${mine ? `<button class="ib lkm" id="lkm-${v.slice(2)}" data-a="lkmenu" data-v="${v.slice(2)}" aria-label="${L("更多", "More", "その他")}：${esc(n)}" aria-haspopup="menu" aria-expanded="${S.pop === "at|lkmenu" && F().lkmid === v.slice(2)}">${I("more")}</button>` : ""}</div>`;
const LOOKS = () => `<div class="lks" role="radiogroup" aria-label="${L("外观", "Look", "外観")}">${BUILT().map(([v, n]) => card("b:" + v, n, palOf(v), !F().lkcur && S.skin === v, 0)).join("")}${MY().map(y => card("m:" + y.id, y.n, y[S.mode], F().lkcur === y.id, 1)).join("")}</div>`;
const OPTCARDS = () => OPTS().map(([v, n, o]) => { const p = o[S.mode], on = F().lktp === v; return `<button class="lkop" data-a="lktry" data-v="${v}" aria-pressed="${on}" style="background:${p.paper};color:${p.ink};${on ? `box-shadow:0 0 0 2px var(--paper),0 0 0 4px ${p.accent}` : ""}"><span class="aa">Aa</span><span class="lkbar"><b style="background:${p.accent}"></b><i style="background:${p.wait}"></i></span><span class="nm">${n}</span></button>`; }).join("");
const ASKBODY = () => {
  const a = F().lkask, q = `<div class="lkq"><span class="el">“${esc(F().lkq)}”</span>${a !== "wait" ? bt(L("改一改", "Edit", "直す"), "lkredo", "", "s q") : ""}</div>`;
  if (!a) return F().lkdone ? `<p class="low sm" style="margin:10px 0 0">${L(`换上了「${F().lkdone}」。在 设置 › 外观与语言 里能改、能删。`, `Now using ${F().lkdone}. Change or delete it in Settings › Appearance and language.`, `「${F().lkdone}」に切り替えました。設定 › 外観と言語 で変更・削除できます。`)}</p>` : "";
  if (a === "open") return `<div class="fx" style="gap:8px"><input class="tx soft" id="lkq" style="flex:1" value="${esc(F().lkq)}" placeholder="${L("比如：再暖一点，像旧书页", "For example: a bit warmer, like old paper", "例：もう少し暖かく、古い紙のように")}" aria-label="${L("想要什么感觉", "The feel you want", "ほしい雰囲気")}">${bt(L("配三种", "Make three", "3つ作る"), "lkgo", "", "p")}</div><p class="low sm" style="margin:10px 0 0">${L("配好了点一下，在整个工作台上试；不点不会改。", "Tap one to try it across the workbench. Nothing changes unless you choose.", "タップするとワークベンチ全体で試せます。選ばなければ何も変わりません。")}</p>`;
  if (a === "wait") return `${q}<div class="lkops" aria-busy="true">${[0, 1, 2].map(() => `<span class="lkop ph"></span>`).join("")}</div><div class="fx" style="margin-top:12px"><span class="low sm" role="status">${L("在配三种…", "Making three…", "3つ作っています…")}</span><span class="sp"></span>${bt(L("停下", "Stop", "止める"), "lkstop", "", "s q")}</div>`;
  if (a === "nomodel") return `${q}<p style="margin:0 0 12px">${L("还没选模型，助理配不了。自己复制一份改、导入配色文件都不用模型。", "No model is chosen yet, so the assistant can't make these. Copying a look or importing a color file needs no model.", "モデルが未選択のため、アシスタントは作れません。外観の複製や配色ファイルの読み込みはモデルなしでできます。")}</p><div class="fx wrap">${bt(L("去选模型", "Choose a model", "モデルを選ぶ"), "toast", none(), "p s")}${bt(L("复制一份改配色", "Copy and edit colors", "複製して配色を変える"), "lknew", "", "s")}</div>`;
  if (a === "fail") return `${q}<p style="margin:0 0 12px">${L("这次没配出来。你写的要求还在，外观没动。", "Nothing came back this time. Your request is kept and your look is unchanged.", "今回は作れませんでした。頼んだ内容は残っていて、外観も変わっていません。")}</p><div class="fx wrap">${bt(L("再试一次", "Try again", "もう一度"), "lkgo", "", "p s")}${bt(L("不用了", "Never mind", "やめる"), "lkno", "", "s q")}</div>`;
  return `${q}<div class="lkops">${OPTCARDS()}</div><div class="fx wrap" style="margin-top:12px">${F().lktp ? bt(L("就用这个", "Use this", "これにする"), "lkuse", "", "p s") : ""}${bt(L("换三种", "Three more", "別の3つ"), "lkmore", "", "s")}${bt(L("都不要", "None of these", "どれもいらない"), "lkno", "", "s q")}<span class="low sm">${F().lktp ? L("正在试，存了才算数", "Trying it. Nothing is saved yet", "お試し中。まだ保存していません") : L("点一下试试", "Tap one to try it", "タップで試す")}</span></div>`;
};
const ASKBOX = () => (F().lkask ? `<div class="box lkask" role="region" aria-label="${L("跟助理说", "Ask the assistant", "アシスタントに頼む")}"><div class="fx" style="margin-bottom:12px">${who(0)}<span class="b">${L("跟助理说想要什么感觉", "Describe the feel you want", "ほしい雰囲気を伝える")}</span><span class="sp"></span>${ib("x", L("收起", "Close", "閉じる"), "lkno")}</div>${ASKBODY()}</div>` : "");
const SAMPLE = () => `<details class="lksm"><summary>${I("chev")}${L("看样例", "See a sample", "見本を見る")}</summary><div class="lksp"><h3>${L("周六入场指引", "Saturday entry guide", "土曜の入場案内")}</h3><p>${L("从东门入场，18:30 开放，放映 19:00 开始。", "Enter by the east gate. Doors open at 18:30 and the film starts at 19:00.", "東門から入場。18:30 開場、19:00 上映開始。")}</p><div class="fx wrap" style="gap:8px 14px;margin:12px 0">${st("you")}<span>${L("等你确认", "Waiting for you", "確認待ち")}</span>${st("ok")}<span>${L("办完", "Done", "完了")}</span><span style="color:var(--accent)">${L("场地通知", "Venue notice", "会場のお知らせ")}</span></div><code class="lkcode">npm run build</code></div></details>`;
const DEF = () => (S.mode === "dark" ? "--paper:#1a1b20;--ink:#f1f2f5;--accent:#93a9ff;--shade:0 0 0" : "--paper:#ffffff;--ink:#121316;--accent:#3358d4;--shade:9 16 31");
const RESTORE = top => `<div class="lkr ${top ? "top" : ""}" style="${DEF()}" ${top ? 'role="alert"' : ""}>${top ? I("warn") : ""}<div class="lkrt"><b>${top ? L(`「${esc(nameOf())}」的字很淡，可能看不清`, `${esc(nameOf())} is very faint and may be hard to read`, `「${esc(nameOf())}」は文字がとても薄く、読みにくいかもしれません`) : L("恢复默认外观", "Restore the default look", "標準の外観に戻す")}</b><span>${L("换回「极净原生」和它推荐的字体，你自己的外观都留着。桌面版的菜单栏图标里也有这一项。", "Goes back to Pure Studio and its suggested font. Your own looks are kept. The menu bar icon in the desktop app has this too.", "Pure Studio とおすすめのフォントに戻します。自分の外観は残ります。デスクトップ版ではメニューバーのアイコンからも選べます。")}</span></div>${bt(L("恢复默认", "Restore", "標準に戻す"), "lk0", "", "s")}</div>`;
const NOTE = () => {
  const s = F().lkst, t = { bad: [L("外观设置没读出来，现在的样子照常能用。", "Couldn't read your appearance settings. The current look still works.", "外観の設定を読み込めませんでした。今の表示はそのまま使えます。"), "lkretry"], save: [L(`刚才换的「${esc(nameOf())}」没存上，下次打开会回到原来的样子。`, `${esc(nameOf())} wasn't saved. It will go back next time you open the app.`, `「${esc(nameOf())}」は保存されませんでした。次に開くと元に戻ります。`), "lksaveagain"], off: [L("登录过期了，外观和字体先只能看。这台电脑上的几项照常能改。", "Your sign-in has expired, so look and fonts are read-only for now. The settings for this computer still work.", "ログインの有効期限が切れたため、外観とフォントは見るだけです。このパソコンの設定は変更できます。"), ""] }[s];
  if (!t) return "";
  return `<div class="box lknote" role="status">${I("warn")}<span style="flex:1">${t[0]}</span>${t[1] ? bt(L("再试一次", "Try again", "もう一度"), t[1], "", "s") : bt(L("重新登录", "Sign in again", "もう一度ログイン"), "toast", none(), "s")}</div>`;
};
const SKEL = () => `<div aria-busy="true"><p class="low sm" role="status" style="margin:-2px 0 12px">${L("正在读外观设置…", "Reading appearance settings…", "外観の設定を読み込んでいます…")}</p><div class="lks">${[0, 1, 2, 3].map(() => `<div><div class="lksk"></div><div class="lksk t"></div></div>`).join("")}</div><div class="h2">${L("字体", "Fonts", "フォント")}</div><div class="set">${[0, 1].map(() => `<div><span class="lksk l"></span></div>`).join("")}</div></div>`;
const hint = (n, h) => `${n}<span class="low sm lkhint">${h}</span>`;
SET.look = () => {
  const ld = F().lkst === "load", p = myOf(F().lkcur)?.[S.mode] || palOf(S.skin), faint = !ld && ratio(p.ink, p.paper) < 3, sys = L("跟随系统", "System", "システム"), y = skinNow(), rec = fontName(y === "folio" ? "round" : "sans");
  const look = ld ? SKEL() : `<fieldset class="lkfs" ${off() ? "disabled" : ""}>${LOOKS()}<div class="fx wrap lkent">${bt(I("brush") + L("复制一份改配色", "Copy and edit colors", "複製して配色を変える"), "lknew", "", "q")}${bt(I("spark") + L("跟助理说想要什么感觉", "Describe the feel you want", "ほしい雰囲気を伝える"), "lkask", "", "q", `aria-expanded="${!!F().lkask}"`)}${bt(I("imp") + L("导入", "Import", "読み込む"), "lkin", "", "q")}</div>${ASKBOX()}<div class="h2">${L("字体", "Fonts", "フォント")}</div><div class="set lkset">${line(hint(L("界面字体", "Interface font", "表示フォント"), F().lkf === "follow" ? L(`这套外观推荐「${rec}」`, `This look suggests ${rec}`, `この外観のおすすめは「${rec}」`) : ""), seg(F().lkf, FONTS(), "lkfont"))}${line(L("等宽字体", "Monospace font", "等幅フォント"), seg(F().lkm, [["", L("系统等宽", "System mono", "システム等幅")], ["menlo", "Menlo"]], "lkmono"))}</div>${SAMPLE()}</fieldset>`;
  return `${faint ? RESTORE(1) : ""}${NOTE()}<div class="h2 lkh">${L("外观", "Look", "外観")}<span class="sp"></span><span class="low sm">${L("跟着你，换台电脑也一样", "Follows you to your other computers", "ほかのパソコンでも同じ")}</span></div>${look}
  <div class="h2 lkh">${L("这台电脑", "This computer", "このパソコン")}<span class="sp"></span><span class="low sm">${L("只存在这台电脑上", "Saved on this computer only", "このパソコンだけに保存")}</span></div>
  <div class="set lkset">${line(L("深浅", "Light or dark", "ライト・ダーク"), seg(F().lksys ? "sys" : S.mode, [["light", L("浅色", "Light", "ライト")], ["dark", L("深色", "Dark", "ダーク")], ["sys", sys]], "lkmode"))}${line(L("界面语言", "Language", "表示言語"), seg(F().lklsys ? "sys" : S.lang, [["sys", sys], ["zh", "中文"], ["en", "English"], ["ja", "日本語"]], "lklang"))}${line(L("松紧", "Density", "密度"), seg(F().lkd, [["std", L("标准", "Standard", "標準")], ["compact", L("紧凑", "Compact", "コンパクト")]], "lkdens"))}${line(L("终端配色", "Terminal colors", "ターミナルの配色"), seg(F().lkt, [["auto", L("跟界面", "Match", "画面に合わせる")], ["light", L("浅色", "Light", "ライト")], ["dark", L("深色", "Dark", "ダーク")]], "lkterm"))}${line(hint(L("少一点动效", "Reduce motion", "動きを減らす"), L("系统里开了「减少动态效果」时，这里一直算开着", "Always on when your system asks for reduced motion", "システムで「視差効果を減らす」がオンなら常にオン")), SW("calm", L("少一点动效", "Reduce motion", "動きを減らす")))}</div>
  <p class="low sm" style="margin-top:12px;line-height:1.75">${L("换语言会重新载入这一页，写到一半的会留着。助理按界面语言回你；你明说要别的语言时，照你说的。", "Switching language reloads this page and keeps what you were writing. The assistant replies in the interface language, unless you ask for another.", "言語を切り替えるとこのページを読み込み直し、書きかけの内容は残ります。アシスタントは表示言語で返事をし、別の言語を頼めばその言語にします。")}</p>${RESTORE(0)}`;
};

/* ---- 改配色：右边一块。草稿只在这一块里，存了才进「我的」 ---- */
const draft = src => {
  const y = src.startsWith("m:") ? myOf(src.slice(2)) : null, sk = y ? y.from : src.slice(2), n = y ? y.n : BUILT().find(x => x[0] === sk)[1];
  const base = { light: y ? { ...y.light } : palOf(sk, "light"), dark: y ? { ...y.dark } : palOf(sk, "dark") };
  return { n: L(`${n} 副本`, `${n} copy`, `${n} のコピー`), from: sk, src, light: { ...base.light }, dark: { ...base.dark }, base, dk: [], dirty: false, id: "" };
};
REG.palette = {
  meta: () => ({ t: F().lked?.id ? L("改配色", "Edit colors", "配色を編集") : L("新的配色", "New colors", "新しい配色"), place: "side" }),
  render: id => {
    const e = F().lked; if (!e) return `${hd(id)}<div class="sc"><p class="low">${L("没有在改的配色。", "Nothing is being edited.", "編集中の配色はありません。")}</p></div>`;
    const p = e[S.mode], dk = S.mode === "dark", src = [...BUILT().map(([v, n]) => ["b:" + v, n]), ...MY().filter(y => y.id !== e.id).map(y => ["m:" + y.id, y.n])];
    return `${hd(id)}<div class="sc lked"><input class="tx lkname" data-lkname value="${esc(e.n)}" aria-label="${L("名字", "Name", "名前")}">
    ${e.id ? "" : `<div class="fx lkfromr"><span class="low sm">${L("照着", "Based on", "元にする")}</span><select class="tx lkfrom" data-lkfrom aria-label="${L("照着哪一套改", "Based on which look", "どの外観を元にするか")}">${src.map(([v, n]) => `<option value="${v}" ${v === e.src ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></div>`}
    <div class="lkhalf">${seg(S.mode, [["light", I("sun") + L("浅色这套", "Light", "ライト")], ["dark", I("moon") + L("深色这套", "Dark", "ダーク")]], "lkhalf")}</div>
    ${dk ? `<p class="low sm lkdn">${e.dk.length ? L(`你在这里单独改了 ${e.dk.length} 个，其余跟着浅色走。`, `You changed ${e.dk.length} here; the rest follow the light colors.`, `ここで ${e.dk.length} 個を個別に変えました。ほかはライトに合わせます。`) + bt(L("都跟着浅色", "Follow light again", "すべてライトに合わせる"), "lkredark", "", "s q") : L("在浅色里改的，这里跟着变；这里单独改过的就不再跟。", "Changes to the light colors carry over here, unless you change one here yourself.", "ライトで変えた色はここにも反映されます。ここで個別に変えた色はそのままです。")}</p>` : ""}
    <div class="lkrows">${KEYS().map(([k, n]) => `<div class="lkrow"><span class="nm">${n}</span><input type="color" data-pal="${k}" value="${p[k]}" aria-label="${n}"><input class="hex" data-hex="${k}" value="${p[k]}" spellcheck="false" maxlength="7" aria-label="${n} · ${L("色值", "hex", "カラーコード")}"></div>`).join("")}</div>
    <div class="box lkread" id="lkread" aria-live="polite">${READ(p)}</div>
    <p class="low sm" style="margin:0 0 14px">${L("边改边看，整个工作台跟着变；存了才算数。", "The whole workbench shows it as you go. Nothing counts until you save.", "変えるとワークベンチ全体にすぐ反映されます。保存するまで確定しません。")}</p>
    <div class="fx wrap">${bt(e.id ? L("存好", "Save", "保存") : L("存成我的", "Save as mine", "自分の外観として保存"), "lksave", "", "p")}${bt(L("不存了", "Discard", "破棄"), "lkdrop", "", "q")}</div></div>`;
  }
};
const edSet = (k, v) => { const e = F().lked; e[S.mode][k] = v; e.dirty = true; if (S.mode === "light") { const d = DMAP[k]; if (!e.dk.includes(d)) e.dark[d] = darkOf(e.light)[d]; } else if (!e.dk.includes(k)) e.dk.push(k); lookOn(); };
document.addEventListener("input", ev => {
  const t = ev.target, e = F().lked; if (!e) return;
  if (t.dataset.lkname !== undefined) { e.n = t.value; e.dirty = true; return; }
  const k = t.dataset.pal || t.dataset.hex; if (!k) return; const v = t.value.trim().toLowerCase(), hex = t.dataset.hex !== undefined;
  if (hex) { t.setAttribute("aria-invalid", String(!isHex(v))); if (!isHex(v)) return; }
  edSet(k, v); const tw = $(hex ? `[data-pal="${k}"]` : `[data-hex="${k}"]`); if (tw) tw.value = v; const r = $("#lkread"); if (r) r.innerHTML = READ(e[S.mode]);
});
document.addEventListener("change", ev => { const t = ev.target, e = F().lked; if (t.dataset.hex !== undefined && e) { t.value = e[S.mode][t.dataset.hex]; t.removeAttribute("aria-invalid"); } if (t.dataset.lkfrom !== undefined && e) A.lkfrom(t.value); });

/* ---- 动作 ---- */
const snap = () => [S.skin, F().lkcur, MY().map(y => structuredClone(y))], unsnap = s => { [S.skin, F().lkcur] = s; F().lkmine = s[2]; };
const shutPop = () => { S.pop = null; pops(); };
Object.assign(A, {
  lk: v => {
    if (off()) return; if (F().lked) A.shut("side");
    const was = snap(), [k, x] = [v[0], v.slice(2)];
    if (k === "b") { if (!F().lkcur && S.skin === x) return; S.skin = x; F().lkcur = ""; } else { if (F().lkcur === x) return; F().lkcur = x; }
    F().lktp = ""; swap(() => { lookOn(); draw(); $(`.lkp[data-v="${v}"]`)?.focus(); });
    toast(L(`换成「${esc(nameOf())}」了`, `Switched to ${esc(nameOf())}`, `「${esc(nameOf())}」に切り替えました`), () => { unsnap(was); swap(() => { lookOn(); draw(); }); });
  },
  lk0: () => {
    const was = [snap(), F().lkf, F().lkm]; Object.assign(F(), { lkcur: "", lkf: "follow", lkm: "", lktp: "", lked: null, lkask: "" }); S.skin = ""; drop("palette");
    swap(() => { lookOn(); draw(); }); toast(L("换回默认外观了，你自己的外观都还在。", "Back to the default look. Your own looks are kept.", "標準の外観に戻しました。自分の外観は残っています。"), () => { unsnap(was[0]); F().lkf = was[1]; F().lkm = was[2]; swap(() => { lookOn(); draw(); }); });
  },
  lknew: () => { if (off()) return; Object.assign(F(), { lkask: "", lktp: "", lked: draft(srcNow()) }); S.side = "palette"; lookOn(); draw(); setTimeout(() => $(".lkname")?.select(), 40); },
  lked: id => { const y = myOf(id); shutPop(); Object.assign(F(), { lkask: "", lktp: "", lked: { n: y.n, from: y.from, src: "m:" + id, light: { ...y.light }, dark: { ...y.dark }, base: { light: { ...y.light }, dark: { ...y.dark } }, dk: [...(y.dk || [])], dirty: false, id } }); S.side = "palette"; lookOn(); draw(); },
  lkfrom: v => { const e = F().lked, was = structuredClone(e), d = draft(v); if (!e.dirty || e.n === was.n) Object.assign(e, d, { n: e.dirty ? e.n : d.n }); else Object.assign(e, d, { n: e.n }); lookOn(); draw(); toast(L("照着这套重新开始了", "Started again from this look", "この外観からやり直しました"), () => { F().lked = was; lookOn(); draw(); }); },
  lkhalf: v => A.mode(v),
  lkredark: () => { const e = F().lked; e.dk = []; e.dark = darkOf(e.light); e.dirty = true; lookOn(); draw(); },
  lkfix: () => {
    const e = F().lked, p = { ...e[S.mode] }, was = structuredClone(e), to = lum(p.paper) < .4 ? "#ffffff" : "#000000";
    [["ink", 4.6], ["accent", 3.1], ["wait", 3.1], ["ok", 3.1], ["bad", 3.1]].forEach(([k, n]) => { let i = 0; while (i++ < 40 && ratio(p[k], p.paper) < n) p[k] = mixc(p[k], to, .07); if (p[k] !== e[S.mode][k]) edSet(k, p[k]); });
    draw(); toast(L("调清楚了，颜色的味道没变", "Made clearer, same hues", "色味はそのままで、はっきりさせました"), () => { F().lked = was; lookOn(); draw(); });
  },
  lkunclash: () => { const e = F().lked; edSet("accent", e.base[S.mode].accent); draw(); },
  lksave: () => {
    const e = F().lked, was = snap(), n = e.n.trim() || L("我的配色", "My colors", "自分の配色");
    if (e.id) Object.assign(myOf(e.id), { n, light: e.light, dark: e.dark, dk: e.dk }); else { e.id = "m" + (MY().length + 2); F().lkmine = [...MY(), { id: e.id, n: uniq(n), from: e.from, light: e.light, dark: e.dark, dk: e.dk }]; }
    F().lkcur = e.id; F().lked = null; drop("palette"); lookOn(); draw(); $(`.lkp[data-v="m:${e.id}"]`)?.focus();
    toast(L(`存好了，换上了「${esc(myOf(e.id).n)}」`, `Saved. Now using ${esc(myOf(e.id).n)}`, `保存して「${esc(myOf(e.id).n)}」に切り替えました`), () => { unsnap(was); lookOn(); draw(); });
  },
  lkdrop: () => { const e = F().lked; F().lked = null; drop("palette"); lookOn(); draw(); if (e?.dirty) toast(L("没存，回到原来的样子了", "Discarded. Back to how it was", "破棄して元に戻しました"), () => { F().lked = e; S.side = "palette"; lookOn(); draw(); }); },
  lkmenu: v => { F().lkmid = v; A.pop("at|lkmenu"); },
  lkren: id => { F().lkmid = id; S.pop = null; S.dlg = "lkren"; pops(); setTimeout(() => $("#lkrn")?.select(), 30); },
  lkrenok: () => { const v = $("#lkrn")?.value.trim(), y = myOf(F().lkmid); if (!v) return $("#lkrn")?.focus(); const was = y.n; y.n = v; S.dlg = null; pops(); draw(); toast(L("改好了", "Renamed", "名前を変えました"), () => { y.n = was; draw(); }); },
  lkdup: id => { const y = myOf(id); shutPop(); F().lkmine = [...MY(), { ...structuredClone(y), id: "m" + (MY().length + 2), n: uniq(L(`${y.n} 副本`, `${y.n} copy`, `${y.n} のコピー`)) }]; draw(); toast(L("复制了一份，在最后", "Duplicated. It's at the end", "複製しました。最後にあります")); },
  lkout: id => { const y = myOf(id); shutPop(); toast(L(`导出了「${esc(y.n)}.json」，在下载文件夹里。里面只有名字和颜色。`, `Exported ${esc(y.n)}.json to Downloads. It holds only the name and colors.`, `「${esc(y.n)}.json」をダウンロードに書き出しました。名前と色だけが入っています。`)); },
  lkdel: id => {
    const y = myOf(id), was = snap(), used = F().lkcur === id; shutPop(); F().lkmine = MY().filter(x => x.id !== id); if (used) { F().lkcur = ""; S.skin = ""; }
    swap(() => { lookOn(); draw(); }); toast(used ? L(`删掉了「${esc(y.n)}」，换回了「极净原生」`, `Deleted ${esc(y.n)} and went back to Pure Studio`, `「${esc(y.n)}」を削除し、Pure Studio に戻しました`) : L(`删掉了「${esc(y.n)}」`, `Deleted ${esc(y.n)}`, `「${esc(y.n)}」を削除しました`), () => { unsnap(was); lookOn(); draw(); });
  },
  lkin: () => { if (off()) return; S.dlg = F().lkbad ? "lkbad" : "lkin"; pops(); },
  lkinok: v => { const d = DUSK(), was = snap(), id = "m" + (MY().length + 2); F().lkmine = [...MY(), { id, n: uniq(d.n), from: "", light: d.light, dark: d.dark, dk: [] }]; if (v === "use") F().lkcur = id; S.dlg = null; pops(); swap(() => { lookOn(); draw(); }); toast(v === "use" ? L(`加进来了，换上了「${esc(d.n)}」`, `Added and now using ${esc(d.n)}`, `追加して「${esc(d.n)}」に切り替えました`) : L(`加进来了「${esc(d.n)}」`, `Added ${esc(d.n)}`, `「${esc(d.n)}」を追加しました`), () => { unsnap(was); lookOn(); draw(); }); },
  lkask: () => { if (off()) return; clearTimeout(lkTimer); Object.assign(F(), { lkask: F().lkask ? "" : "open", lktp: "" }); lookOn(); draw(); setTimeout(() => $("#lkq")?.focus(), 40); },
  lkgo: () => {
    const q = ($("#lkq")?.value ?? F().lkq).trim(); if (!q) return $("#lkq")?.focus(); F().lkq = q; F().lktp = ""; lookOn();
    if (F().lknomodel) { F().lkask = "nomodel"; return all(); }
    F().lkask = "wait"; all(); clearTimeout(lkTimer); lkTimer = setTimeout(() => { if (F().lkask !== "wait") return; F().lkask = F().lkfail ? "fail" : "list"; F().lkfail = false; all(); }, 1600);
  },
  lkstop: () => { clearTimeout(lkTimer); F().lkask = "open"; all(); },
  lkredo: () => { clearTimeout(lkTimer); F().lktp = ""; F().lkask = "open"; lookOn(); all(); setTimeout(() => $("#lkq")?.focus(), 40); },
  lkmore: () => { F().lkset = 1 - (F().lkset || 0); F().lktp = ""; F().lkask = "wait"; lookOn(); all(); clearTimeout(lkTimer); lkTimer = setTimeout(() => { if (F().lkask === "wait") { F().lkask = "list"; all(); } }, 1400); },
  lktry: v => { F().lktp = F().lktp === v ? "" : v; swap(() => { lookOn(); all(); }); },
  lkuse: () => {
    const v = F().lktp, o = OPTS().find(x => x[0] === v); if (!o) return; const was = snap(), id = "m" + (MY().length + 2);
    F().lkmine = [...MY(), { id, n: uniq(o[1]), from: "", light: { ...o[2].light }, dark: { ...o[2].dark }, dk: [] }]; Object.assign(F(), { lkcur: id, lktp: "", lkask: "", lkdone: F().lkchat ? o[1] : "" }); lookOn(); all();
    toast(L(`存成你的外观，换上了「${o[1]}」`, `Saved as your look. Now using ${o[1]}`, `自分の外観として保存し、「${o[1]}」に切り替えました`), () => { unsnap(was); F().lkdone = ""; if (F().lkchat) F().lkask = "list"; lookOn(); all(); });
  },
  lkno: () => { clearTimeout(lkTimer); Object.assign(F(), { lkask: "", lktp: "" }); lookOn(); all(); },
  lkfont: v => { if (off() || F().lkf === v) return; const was = F().lkf; F().lkf = v; swap(() => { lookOn(); draw(); }); toast(L(`界面字体换成「${fontName(v)}」了`, `Interface font: ${fontName(v)}`, `表示フォントを「${fontName(v)}」にしました`), () => { F().lkf = was; swap(() => { lookOn(); draw(); }); }); },
  lkmono: v => { if (off() || F().lkm === v) return; const was = F().lkm; F().lkm = v; lookOn(); draw(); toast(L("等宽字体换好了", "Monospace font changed", "等幅フォントを変えました"), () => { F().lkm = was; lookOn(); draw(); }); },
  lkmode: v => { F().lksys = v === "sys"; const m = v === "sys" ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : v; m !== S.mode ? A.mode(m) : draw(); },
  lkdens: v => { F().lkd = v; lookOn(); draw(); },
  lkterm: v => { F().lkt = v; draw(); },
  lklang: v => { const to = v === "sys" ? "zh" : v; F().lklsys = v === "sys"; if (to === S.lang) return draw(); if (F().lkd2) { F().lkto = to; S.dlg = "lklang"; return pops(); } relang(to); },
  lklgo: () => { F().lkd2 = false; relang(F().lkto); },
  lkretry: () => { F().lkst = "load"; draw(); setTimeout(() => { F().lkst = ""; draw(); toast(L("读到了", "Loaded", "読み込みました")); }, 900); },
  lksaveagain: () => { F().lkst = ""; draw(); toast(L(`存上了「${esc(nameOf())}」`, `${esc(nameOf())} is saved`, `「${esc(nameOf())}」を保存しました`)); }
});
/* 换语言：整页重新载入（总规范第 93 条），写到一半的先存成草稿，载入后回来 */
const LANGN = { zh: "中文", en: "English", ja: "日本語" };
const relang = to => { S.dlg = null; pops(); const a = $(".app"), go = () => { A.lang(to); toast(L("换成中文了，写到一半的都在。", "Switched to English. What you were writing is still there.", "日本語に切り替えました。書きかけの内容はそのままです。")); }; if (still()) return go(); a.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: "ease-in" }).onfinish = () => { go(); a.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 280, easing: "ease-out" }); }; };

/* 没存就收起：草稿不丢，toast 里能接着改 */
{ const s0 = A.shut; A.shut = (v, el) => { const id = v === "side" ? el?.closest?.(".fc")?.dataset.id || S.side : ""; if (id !== "palette" || !F().lked) return s0(v, el); const e = F().lked; F().lked = null; s0(v, el); lookOn(); draw(); if (e.dirty) toast(L("没存的配色先收起来了", "Unsaved colors put away", "未保存の配色をしまいました"), () => { F().lked = e; S.side = "palette"; lookOn(); draw(); }, L("接着改", "Keep editing", "編集を続ける")); }; }
/* 换深浅：眼前用的、在改的、在试的，都换到那一边 */
{ const m0 = A.mode; A.mode = v => { m0(v); lookOn(); }; }
/* 换到别的批次时，这一组的颜色、字体和开关都还原 */
{ const t0 = A.topic; A.topic = i => { lkReset(); lookOn(); t0(i); }; }

/* 外观是一组单选：← → 走，回车或空格换上 */
document.addEventListener("keydown", e => {
  if (e.target.id === "lkq" && !e.isComposing) { if (e.key === "Enter") { e.preventDefault(); A.lkgo(); } else if (e.key === "Escape") A.lkno(); return; }
  if (e.target.id === "lkrn" && e.key === "Enter" && !e.isComposing) { e.preventDefault(); return A.lkrenok(); }
  const b = e.target.closest?.(".lks .lkp"); if (!b || !/^Arrow(Left|Right|Up|Down)$/.test(e.key)) return; e.preventDefault();
  const all = $$(".lks .lkp"), n = all[(all.indexOf(b) + (/Right|Down/.test(e.key) ? 1 : -1) + all.length) % all.length]; all.forEach(x => (x.tabIndex = -1)); n.tabIndex = 0; n.focus();
});

/* ---- 浮层与一屏确认 ---- */
POPS.lkmenu = () => { const id = F().lkmid; return { at: "#lkm-" + id, w: 220, right: 1, h: `${rw({ i: "brush", n: L("改配色", "Edit colors", "配色を編集"), a: "lked", v: id })}${rw({ i: "edit", n: L("改名", "Rename", "名前を変更"), a: "lkren", v: id })}${rw({ i: "copy", n: L("复制一份", "Duplicate", "複製"), a: "lkdup", v: id })}${rw({ i: "exp", n: L("导出", "Export", "書き出す"), a: "lkout", v: id })}<hr>${rw({ i: "x", n: `<span style="color:var(--bad)">${L("删掉", "Delete", "削除")}</span>`, a: "lkdel", v: id })}` }; };
DLG.lkren = () => `<h2 style="margin:2px 0 14px">${L("改名", "Rename", "名前を変更")}</h2><input class="tx" id="lkrn" value="${esc(myOf(F().lkmid)?.n || "")}" aria-label="${L("名字", "Name", "名前")}"><div class="fx" style="margin-top:16px">${bt(L("改好", "Rename", "変更"), "lkrenok", "", "p")}${bt(L("取消", "Cancel", "キャンセル"), "dlg", "", "q")}</div>`;
const PV = y => `<div class="lkpv">${["light", "dark"].map(m => `<div class="lkpvb" style="background:${y[m].paper};color:${y[m].ink}"><b>Aa</b><span>${m === "light" ? L("浅色", "Light", "ライト") : L("深色", "Dark", "ダーク")}</span><i>${PAL6.slice(2).map(k => `<em style="background:${y[m][k]}"></em>`).join("")}</i></div>`).join("")}</div>`;
DLG.lkin = () => {
  const y = DUSK(), is = [...ISSUES(y.light), ...ISSUES(y.dark)], dup = MY().some(x => x.n === y.n);
  return `<div class="org">${I("imp")}${L("从文件导入", "From a file", "ファイルから読み込む")}<span class="low" style="font-weight:400">· ${y.f}</span></div><h2 style="margin:6px 0 14px">${L(`加进来「${y.n}」？`, `Add ${y.n}?`, `「${y.n}」を追加しますか？`)}</h2>${PV(y)}<div class="fx" style="margin:14px 0 0">${is.length ? I("warn") + `<span>${is[0][1]}</span>` : st("ok") + `<span>${L("浅色、深色都看得清", "Easy to read in light and dark", "ライトもダークも読みやすい")}</span>`}</div>${dup ? `<p class="low sm" style="margin:8px 0 0">${L(`已经有一个「${y.n}」，这个叫「${y.n} 2」。`, `You already have ${y.n}, so this one is ${y.n} 2.`, `「${y.n}」がすでにあるため、「${y.n} 2」になります。`)}</p>` : ""}<p class="low sm" style="margin:10px 0 18px">${L("文件里只有名字和颜色。", "The file holds only a name and colors.", "ファイルには名前と色だけが入っています。")}</p><div class="fx wrap">${bt(L("加进来并换上", "Add and use it", "追加して使う"), "lkinok", "use", "p")}${bt(L("只加进来", "Just add it", "追加だけ"), "lkinok", "", "")}${bt(L("取消", "Cancel", "キャンセル"), "dlg", "", "q")}</div>`;
};
DLG.lkbad = () => `<div class="org">${I("imp")}${L("从文件导入", "From a file", "ファイルから読み込む")}<span class="low" style="font-weight:400">· theme.css</span></div><h2 style="margin:6px 0 10px">${L("这个文件用不了", "This file can't be used", "このファイルは使えません")}</h2><p style="margin:0">${L("这是网页样式表。这里只收配色文件：一个 .json，里面只有名字和颜色，不带代码，也不带网址。", "It is a web stylesheet. Only color files are accepted: a .json with a name and colors, and no code or web addresses.", "これはWebのスタイルシートです。読み込めるのは配色ファイル（名前と色だけの .json。コードやURLは含まない）だけです。")}</p><p class="low sm" style="margin:10px 0 18px">${L("现在的外观没动。", "Your look is unchanged.", "今の外観は変わっていません。")}</p><div class="fx">${bt(L("知道了", "OK", "閉じる"), "dlg", "", "p")}</div>`;
DLG.lklang = () => `<h2 style="margin:2px 0 8px">${L(`换成 ${LANGN[F().lkto]}？`, `Switch to ${LANGN[F().lkto]}?`, `${LANGN[F().lkto]} に切り替えますか？`)}</h2><p class="low" style="margin:0 0 14px">${L("这一页会重新载入，写到一半的都会留着，只有这一处存不下：", "This page will reload and keep what you were writing, except this one:", "このページを読み込み直します。書きかけの内容は残りますが、次の1か所は残せません：")}</p><div class="set">${line(`<span class="fx">${I("table")}<span class="el">${L("报名表 · 第 3 行的备注", "Signup sheet · note on row 3", "申込表 · 3 行目のメモ")}</span></span>`, `<span class="low sm">${L("在另一个窗口", "In another window", "別のウィンドウ")}</span>`)}</div><div class="fx wrap" style="margin-top:18px">${bt(L("先不换", "Not now", "今はやめる"), "dlg", "", "p")}${bt(L("照样换", "Switch anyway", "このまま切り替える"), "lklgo", "", "")}</div>`;

/* ---- 在对话里说：回的是同一张卡 ---- */
{ const c0 = REG.chat.render; REG.chat.render = id => (!F().lkchat || TOPICS()[S.bat]?.n !== "126-1" ? c0(id) : `${hd(id)}<div class="sc"><div class="th"><div class="me">${esc(F().lkq)}</div>${says(0, F().lkask === "wait" ? L("在配…", "Working on it…", "作っています…") : L("配了三种。点一下在整个工作台上试，不点不会改。", "Here are three. Tap one to try it across the workbench. Nothing changes unless you choose.", "3つ用意しました。タップするとワークベンチ全体で試せます。選ばなければ何も変わりません。"), `<div class="lkchat">${ASKBODY().replace(/<div class="lkq">[\s\S]*?<\/div>/, "")}</div>`)}</div></div>`); }

/* ---- 这一组自己的样式（不改共用的 style.css） ---- */
document.head.insertAdjacentHTML("beforeend", `<style>
.lkfs{border:0;margin:0;padding:0;min-width:0}.lkfs:disabled .lks,.lkfs:disabled .lkent,.lkfs:disabled .set{opacity:.5}
.lks{display:grid;grid-template-columns:repeat(auto-fill,minmax(124px,1fr));gap:14px 12px}.lkc{position:relative;min-width:0}
.lkp{display:block;width:100%;text-align:left;font-size:13px;color:var(--ink);border-radius:12px}
.lksw{position:relative;display:block;height:84px;padding:11px 14px;border-radius:12px;font-size:20px;font-weight:700;line-height:1.2;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ink) 12%,transparent);margin-bottom:7px;transition:box-shadow .16s var(--ease)}
.lksw b{position:absolute;left:14px;bottom:15px;width:26px;height:4px;border-radius:2px}.lksw i{position:absolute;left:46px;bottom:14px;width:6px;height:6px;border-radius:50%}.lksw svg.i{position:absolute;right:11px;bottom:10px;width:17px;height:17px}
.lkp[aria-checked=true] .lksw{box-shadow:0 0 0 2px var(--paper),0 0 0 4px var(--accent)}.lkp:focus-visible{outline:none}.lkp:focus-visible .lksw{outline:2px solid var(--ink);outline-offset:5px}
.lkn{display:flex;align-items:center;gap:6px;min-width:0}.lkn small{flex:none;font-size:11.5px;color:var(--low)}
.lkm{position:absolute;top:6px;right:6px;width:28px;height:28px;border-radius:8px;opacity:0;transition:opacity .12s;background:color-mix(in srgb,var(--paper) 88%,transparent);color:var(--ink)}.lkc:hover .lkm,.lkc:focus-within .lkm,.lkm[aria-expanded=true]{opacity:1}@media (hover:none){.lkm{opacity:1}}
.lkent{margin:14px -10px 0}.lkh .low{font-weight:400;letter-spacing:0}
.lkask{margin-top:12px;padding:14px 16px}.lkq{display:flex;align-items:center;gap:6px;min-width:0;margin:-4px 0 12px;color:var(--soft)}.lkq .bt{flex:none}
.lkops{display:grid;grid-template-columns:repeat(3,minmax(0,148px));gap:10px}.lkop{display:flex;flex-direction:column;gap:7px;min-width:0;padding:12px 14px;border-radius:12px;text-align:left;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ink) 14%,transparent);transition:box-shadow .16s var(--ease)}
.lkop .aa{font-size:20px;font-weight:700;line-height:1.2}.lkop .lkbar{display:flex;gap:6px;align-items:center}.lkop .lkbar b{width:26px;height:4px;border-radius:2px}.lkop .lkbar i{width:6px;height:6px;border-radius:50%}.lkop .nm{font-size:13px;font-weight:600}
.lkop.ph{height:93px;background:var(--hov2);box-shadow:none}
.lkset>div{flex-wrap:wrap;row-gap:6px}.lkset .seg{max-width:100%;overflow-x:auto;scrollbar-width:none}.lkhint{display:block;margin-top:2px;line-height:1.5}
.lksm{margin-top:10px}.lksm summary{display:inline-flex;align-items:center;gap:6px;padding:5px 0;color:var(--low);font-size:13px;cursor:pointer;list-style:none}.lksm summary::-webkit-details-marker{display:none}.lksm summary svg.i{width:14px;height:14px;transition:transform .16s var(--ease)}.lksm[open] summary{color:var(--ink)}.lksm[open] summary svg.i{transform:rotate(90deg)}
.lksp{margin-top:8px;padding:16px 18px;border-radius:13px;box-shadow:0 0 0 1px var(--rule)}.lksp h3{margin:0 0 6px;font-size:18px;font-weight:650;letter-spacing:-.014em}:lang(zh) .lksp h3,:lang(ja) .lksp h3{letter-spacing:0}.lksp p{margin:0}.lkcode{font-family:var(--mono);font-size:12.5px;padding:2px 7px;border-radius:6px;background:var(--mist)}
.lkr{--soft:color-mix(in srgb,var(--ink) 80%,var(--paper));--low:color-mix(in srgb,var(--ink) 61%,var(--paper));--mist:color-mix(in srgb,var(--ink) 4%,var(--paper));--hov:color-mix(in srgb,var(--ink) 6%,var(--paper));--hov2:color-mix(in srgb,var(--ink) 11%,var(--paper));--rule:color-mix(in srgb,var(--ink) 9%,transparent);--line:color-mix(in srgb,var(--ink) 14%,transparent);display:flex;align-items:center;gap:12px;margin-top:30px;padding:14px 16px;border-radius:13px;background:var(--paper);color:var(--ink);box-shadow:0 0 0 1px var(--line),0 6px 16px -8px rgb(var(--shade)/.12)}
.lkr.top{margin:0 0 22px}.lkr>svg.i{color:var(--ink)}.lkrt{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}.lkrt span{font-size:12.5px;line-height:1.6;color:var(--low)}
.lknote{display:flex;align-items:center;gap:10px;margin:0 0 18px;padding:12px 14px}.lknote>svg.i,.lkis svg.i{color:var(--low)}
.lked .lkname{font-size:15px;font-weight:600}.lkfromr{margin:10px 0 0;gap:10px}.lkfrom{height:34px;flex:1;min-width:0;padding:0 10px}.lkhalf{margin:14px 0 6px}.lkhalf .seg button{display:inline-flex;align-items:center;gap:6px}.lkhalf svg.i{width:14px;height:14px}
.lkdn{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;margin:0 0 4px;line-height:1.6}
.lkrows{display:flex;flex-direction:column;margin-top:6px}.lkrow{display:flex;align-items:center;gap:10px;min-height:44px;border-top:1px solid var(--rule)}.lkrow:first-child{border-top:0}.lkrow .nm{flex:1;min-width:0}
.lkrow input[type=color]{flex:none;width:30px;height:26px;padding:0;border:0;border-radius:7px;background:none;cursor:pointer}.lkrow input[type=color]::-webkit-color-swatch-wrapper{padding:0}.lkrow input[type=color]::-webkit-color-swatch{border:0;border-radius:7px;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ink) 22%,transparent)}
.lkrow .hex{flex:none;width:84px;height:30px;padding:0 8px;border:0;outline:none;border-radius:8px;font:12.5px var(--mono);color:var(--ink);background:var(--paper);box-shadow:inset 0 0 0 1px var(--line)}.lkrow .hex:focus{box-shadow:inset 0 0 0 1.5px var(--accent)}.lkrow .hex[aria-invalid=true]{box-shadow:inset 0 0 0 1.5px var(--bad)}
.lkread{margin:14px 0 10px;padding:12px 14px}.lkis{display:flex;flex-direction:column;gap:6px}
.lkpv{display:grid;grid-template-columns:1fr 1fr;gap:10px}.lkpvb{display:flex;flex-direction:column;gap:6px;padding:12px 14px;border-radius:12px;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ink) 14%,transparent)}.lkpvb b{font-size:20px}.lkpvb span{font-size:12px;opacity:.75}.lkpvb i{display:flex;gap:5px}.lkpvb em{width:16px;height:6px;border-radius:3px}
.lksk{height:84px;border-radius:12px;background:var(--hov)}.lksk.t{width:60%;height:12px;margin-top:9px;border-radius:6px}.lksk.l{display:block;width:40%;height:14px;border-radius:7px}
.an>.lkchat{grid-column:2;margin-top:6px}.lkchat .lkops{grid-template-columns:repeat(3,minmax(0,1fr))}
[data-density=compact] .set>div{min-height:44px;padding:4px 0}
@container (max-width:600px){.lkops{grid-template-columns:repeat(3,minmax(0,1fr))}.lkop{padding:10px}.lkop .aa{font-size:17px}.lkr{flex-wrap:wrap}}
</style>`);

/* ---- 一组屏 ---- */
const lk7 = (o = {}, side, f) => { lkReset(); Object.assign(F(), o); f?.(); one("set:look", side ? { side } : {}); lookOn(); draw(); };
const ASKQ = () => L("再暖一点，像旧书页", "A bit warmer, like old paper", "もう少し暖かく、古い紙のように");
const edit = (src, o = {}) => () => { const e = draft(src); Object.assign(e, o); F().lked = e; };
batch("126-1", () => ({ n: L("外观与语言", "Appearance and language", "外観と言語"), s: [
  ["look", L("外观与语言", "Appearance and language", "外観と言語"), L("点一下就换，toast 里能撤销；外观跟着你，下面几项只存在这台电脑", "Tap to switch and undo from the toast. The look follows you; the rest stays on this computer", "タップで切り替え、トーストで取り消し。外観はあなたに付いていき、下の項目はこのパソコンだけ"), () => lk7()],
  ["look-mine", L("我的外观", "My looks", "自分の外観"), L("和四套排在一起；「⋯」里改配色、改名、复制、导出、删掉", "Next to the four built-in looks. Edit, rename, duplicate, export or delete from the … menu", "内蔵の4つと並びます。「…」から編集・名前変更・複製・書き出し・削除"), () => { lk7({ lkmine: [SALT()], lkcur: "m1" }); setTimeout(() => A.lkmenu("m1"), 60); }],
  ["palette", L("改配色", "Edit colors", "配色を編集"), L("复制一份，六个颜色；整个工作台跟着变，存了才算数", "Copy a look and change six colors. The whole workbench follows; nothing counts until you save", "外観を複製して6色を変える。ワークベンチ全体に反映、保存するまで確定しない"), () => lk7({}, "palette", () => { S.skin = "warm"; edit("b:warm")(); })],
  ["palette-dark", L("深色这套", "The dark half", "ダークの配色"), L("先按浅色配好，可以单独改；单独改过的不再跟着浅色", "Set from the light colors first. Change any of them; those stop following light", "まずライトから作り、個別にも変えられる。変えた色はライトに合わせなくなる"), () => { lk7({}, "palette", () => { S.skin = "warm"; edit("b:warm")(); }); A.mode("dark"); }],
  ["palette-faint", L("太淡了", "Too faint", "薄すぎる"), L("只提醒，不拦；能帮你调清楚，颜色的味道不变", "It mentions it and never blocks. It can make it clearer and keep the hues", "知らせるだけで止めない。色味を保ったままはっきりさせられる"), () => { if (S.mode === "dark") A.mode("light"); lk7({}, "palette", () => { S.skin = "warm"; edit("b:warm", { dirty: true })(); Object.assign(F().lked.light, { paper: "#fffaf2", ink: "#9a9183", accent: "#d39a5c" }); }); }],
  ["palette-leave", L("没存就收起", "Closed without saving", "保存せずに閉じた"), L("草稿不丢，toast 里能接着改", "The draft is kept; keep editing from the toast", "下書きは残り、トーストから続けられる"), () => { lk7({}, "palette", () => { S.skin = "warm"; edit("b:warm", { dirty: true })(); F().lked.light.accent = "#7a4fa3"; }); setTimeout(() => A.shut("side"), 60); }],
  ["import", L("导入配色文件", "Import a color file", "配色ファイルを読み込む"), L("先看样子和看不看得清，再加进来", "See it and its readability before adding it", "見た目と読みやすさを確かめてから追加"), () => { lk7({ lkmine: [SALT()] }); S.dlg = "lkin"; pops(); }],
  ["import-bad", L("用不了的文件", "A file that can't be used", "使えないファイル"), L("只收名字和颜色；说清为什么，外观不动", "Only a name and colors are accepted. It says why, and your look stays", "名前と色だけ受け付け、理由を示し、外観は変えない"), () => { lk7({ lkbad: true }); S.dlg = "lkbad"; pops(); }],
  ["palette-ask", L("跟助理说", "Ask for a feel", "雰囲気を頼む"), L("给三种，点一下在整个工作台上试；不要就还原", "Three options. Tap one to try it across the workbench, or put it back", "3案から選び、タップでワークベンチ全体で試す。いらなければ戻す"), () => lk7({ lkask: "list", lkq: ASKQ() })],
  ["ask-wait", L("在配", "Working on it", "作成中"), L("占好三个位置，能停下；外观不动", "Three places held. You can stop it; your look stays", "3つの枠を用意。止められ、外観は変わらない"), () => lk7({ lkask: "wait", lkq: ASKQ() })],
  ["ask-nomodel", L("没选模型", "No model", "モデル未選択"), L("说清配不了，自己改和导入照常能用", "Says it can't, while copying and importing still work", "作れないことを示し、複製と読み込みは使える"), () => lk7({ lkask: "nomodel", lkq: ASKQ(), lknomodel: true })],
  ["ask-fail", L("没配出来", "Nothing came back", "作れなかった"), L("要求还在，外观没动，再试一次", "The request is kept and the look unchanged. Try again", "頼んだ内容は残り、外観もそのまま。もう一度"), () => lk7({ lkask: "fail", lkq: ASKQ() })],
  ["ask-chat", L("在对话里说", "In a conversation", "会話で頼む"), L("回的是同一张卡；点了才换", "The same card comes back; nothing changes until you tap", "同じカードが返る。タップするまで変わらない"), () => { lkReset(); Object.assign(F(), { lkchat: true, lkask: "list", lkq: L("界面太白了，看久了累。换个暖一点、柔和一点的。", "The screen is too white and tiring. Make it warmer and softer.", "画面が白すぎて疲れます。もう少し暖かく、やわらかくして。") }); one("doc:guide", { conv: 1 }); lookOn(); }],
  ["lang", L("换语言", "Switch language", "言語の切り替え"), L("整页重新载入；存不下的先问一句", "The page reloads. Anything that can't be kept is asked about first", "ページを読み込み直す。残せない入力があれば先に確認"), () => { lk7({ lkd2: true, lkto: S.lang === "en" ? "zh" : "en" }); S.dlg = "lklang"; pops(); }],
  ["restore", L("配坏了", "Too faint to read", "読めなくなった"), L("最上面一条和最下面一行总用默认的样子画", "The top notice and the last row always use the default look", "上の通知と最後の行は常に標準の見た目"), () => lk7({ lkmine: [FOG()], lkcur: "m9" })],
  ["look-load", L("正在读", "Loading", "読み込み中"), L("外观先占位；这台电脑上的几项不用等", "The look is held in place; the settings for this computer don't wait", "外観は枠だけ表示。このパソコンの設定は待たない"), () => lk7({ lkst: "load" })],
  ["look-bad", L("读不到", "Couldn't read", "読み込めない"), L("现在的样子照常用，能再试", "The current look still works. Try again", "今の表示はそのまま使え、再試行できる"), () => lk7({ lkst: "bad" })],
  ["look-save", L("没存上", "Not saved", "保存できなかった"), L("说清下次会回到原来的样子", "Says it will go back next time", "次に開くと元に戻ると示す"), () => lk7({ lkst: "save" }, null, () => { S.skin = "soft"; })],
  ["look-off", L("登录过期", "Signed out", "ログイン切れ"), L("外观和字体先只能看，本机的几项照常", "Look and fonts are read-only; this computer's settings still work", "外観とフォントは見るだけ。このパソコンの設定は変更できる"), () => lk7({ lkst: "off" })]
] }));
