/* 115-4 自己验收界面：Coding 改完自己打开页面看；一个对话一个页面；人一动手它就停，交还接着做；电脑只有一个，排队用。全部是模拟数据。
   网页是主角：上面只有标题和一条地址栏，谁在用放在最下面一行；对话里两张画面就是验收的进度，点开并排看改前改后。 */
(() => {
  document.head.insertAdjacentHTML("beforeend", `<style id="vf115">
@keyframes vfin{from{opacity:0;transform:translateY(6px)}}@keyframes vfzoom{from{opacity:0;transform:scale(.96)}}@keyframes vfping{from{transform:scale(2);opacity:0}}
/* 一张画面：自己当尺子，里面的网页按 1280 或 390 排，再缩到这么大 */
.vff{container-type:inline-size;display:block;position:relative;overflow:hidden;text-align:left;background:#fff;border-radius:12px;box-shadow:0 0 0 1px var(--hair,var(--line)),0 1px 2px rgb(var(--shade)/.05),0 14px 28px -16px rgb(var(--shade)/.3)}.vff.d{aspect-ratio:16/10}.vff.p{aspect-ratio:390/800;border-radius:18px}.vff.own{border-radius:12px}
button.vff{cursor:pointer;transition:box-shadow .2s var(--ease),transform .2s var(--ease)}button.vff:hover{box-shadow:0 0 0 1px var(--edge),0 2px 4px rgb(var(--shade)/.06),0 22px 36px -18px rgb(var(--shade)/.42)}.vff.dim>.vfp{opacity:.42;transition:opacity .3s}.vff.none{background:var(--mist);box-shadow:none}
/* 网页本身：河岸放映会 */
.vfp{--sk:#152442;--cr:#f4ead7;--pi:#16181d;--pl:#6d7079;--ac:#d9502f;--ti:#f4f2ee;position:absolute;inset:0;background:#fff;color:var(--pi);line-height:1.35;overflow:hidden}.vfp *{box-sizing:border-box}
.d>.vfp{font-size:calc(100cqw / 80)}.p>.vfp,.own>.vfp{font-size:calc(100cqw / 24.375)}.own>.vfp{position:relative;inset:auto}
.vfp .he{position:relative;height:28em;background:var(--sk);color:var(--cr)}.vfp .he svg{position:absolute;inset:0;width:100%;height:100%;display:block}.vfp .he div{position:absolute;left:6em;bottom:5.4em}.vfp .he b{display:block;font-size:4.1em;font-weight:680;letter-spacing:-.035em;line-height:1.1}.vfp .he span{display:block;font-size:1.5em;opacity:.8;margin-top:.7em}
.vfp .bo{padding:3.2em 6em}.vfp h3{font-size:1.7em;font-weight:640;letter-spacing:-.015em;margin:0 0 1em}.vfp .ro{display:flex;gap:1.2em;align-items:stretch}
.vfp .se{position:relative;flex:0 0 14.6em;background:var(--ti);border-radius:1.1em;padding:1.3em 1.5em}.vfp .se b{display:block;font-size:2.1em;font-weight:620;letter-spacing:-.03em;line-height:1.2}.vfp .se span{font-size:1.15em;color:var(--pl)}.vfp .se.on{background:var(--pi);color:#fff}.vfp .se.on span{color:#b9bcc4}.vfp .se.no{background:none;box-shadow:inset 0 0 0 1px #e7e5e0}.vfp .se.no b{color:#b4b3af;text-decoration:line-through;text-decoration-thickness:.06em}.vfp .se.no span{color:#a3a29e}
.vfp .go{position:relative;font-style:normal;background:var(--ac);color:#fff;border-radius:1.1em;font-weight:640;display:grid;place-items:center;margin-left:auto;flex:0 0 13em}.vfp .go i{font-style:normal;font-size:1.5em}
:is(.p,.own)>.vfp .he{height:17.5em}:is(.p,.own)>.vfp .he div{left:1.4em;bottom:1.5em}:is(.p,.own)>.vfp .he b{font-size:2.25em}:is(.p,.own)>.vfp .he span{font-size:1em;margin-top:.4em}:is(.p,.own)>.vfp .bo{padding:1.5em 1.4em}:is(.p,.own)>.vfp h3{font-size:1.2em;margin-bottom:.8em}:is(.p,.own)>.vfp .ro{gap:.6em;flex-wrap:wrap}
:is(.p,.own)>.vfp .se{flex:1 1 0;min-width:0;padding:.85em .8em;border-radius:.9em}:is(.p,.own)>.vfp .se b{font-size:1.3em}:is(.p,.own)>.vfp .se span{font-size:.85em}:is(.p,.own)>.vfp .go{flex:1 0 100%;height:3.3em;border-radius:.9em;margin:.5em 0 0}:is(.p,.own)>.vfp .go i{font-size:1.05em}
.p>.vfp.bug .ro{flex-wrap:nowrap}.p>.vfp.bug .se{flex:0 0 9.6em;padding:1.1em}.p>.vfp.bug .go{flex:0 0 9em;height:auto;margin:0}
/* 别的几张网页 */
.vfp .ba{display:flex;align-items:center;justify-content:space-between;padding:1.6em 6em;font-weight:640;font-size:1.35em}:is(.p,.own)>.vfp .ba{padding:1em 1.05em}.vfp .li2{padding:1em 8em;display:grid;gap:1.4em}:is(.p,.own)>.vfp .li2{padding:.2em 1.4em 1.4em;gap:.9em}.vfp .ca{display:grid;grid-template-columns:19em 1fr auto;gap:2em;align-items:center;background:var(--ti);border-radius:1.2em;overflow:hidden}.vfp .ca u{display:block;height:10.4em}.vfp .ca b{font-size:1.8em;font-weight:620;display:block}.vfp .ca span{color:var(--pl);font-size:1.25em}.vfp .ca em{font-style:normal;font-size:1.7em;font-weight:620;padding-right:1.4em;position:relative}:is(.p,.own)>.vfp .ca{grid-template-columns:6.4em 1fr auto;gap:1em}:is(.p,.own)>.vfp .ca u{height:5.4em}:is(.p,.own)>.vfp .ca b{font-size:1em}:is(.p,.own)>.vfp .ca span{font-size:.82em}:is(.p,.own)>.vfp .ca em{font-size:1em}
.vfp .mp{height:17em;background:#e7ede2}.vfp .mp svg{width:100%;height:100%;display:block}.vfp dl{margin:0;padding:1.3em 1.4em 1.8em;display:grid;grid-template-columns:1fr auto;gap:.75em}.vfp dl b{grid-column:1/-1;font-size:1.6em;font-weight:660;letter-spacing:-.02em}.vfp dt{color:var(--pl)}.vfp dd{margin:0;font-weight:560;font-variant-numeric:tabular-nums}
.vfp .rf{display:block}:is(.p,.own)>.vfp .rf,.own>.vfp .mo{display:none}.vfp .mo{margin:.3em 1.4em 0;padding:1.4em 0 0;border-top:1px solid #eceae5;gap:.8em}.vfcell .vfp .mp{height:22em}
.vfp .gr{position:absolute;inset:14% 9%;display:grid;gap:7%}.vfp .gr i{background:var(--ti);border-radius:.6em}.vfp .gr i:first-child{background:#dfe3ea}.vfp.nt{background:#1a1c22}.vfp.nt .gr i{background:#2b2e37}.vfp.nt .gr i:first-child{background:#3c4150}
.vfm{position:absolute;left:80%;top:70%;width:20px;height:20px;margin:-10px;border-radius:50%;background:rgb(51 88 212/.32);box-shadow:0 0 0 2px #fff,0 0 0 3.5px #3358d4;pointer-events:none;animation:vfping .36s var(--ease)}.vfshots .vfm,.vfcmp .vfm{width:14px;height:14px;margin:-7px;box-shadow:0 0 0 1.5px #fff,0 0 0 3px #3358d4}
/* 右栏 */
.vfown{display:inline-flex;align-items:center;gap:4px;min-width:0;height:30px;padding:0 7px 0 8px;margin-left:2px;border-radius:8px;font-size:13px;color:var(--low);flex:0 1 auto}.vfown:hover,.vfown[aria-expanded=true]{background:var(--hov);color:var(--ink)}.vfown svg.i{width:12px;height:12px;flex:none;transition:transform .22s var(--ease)}.vfown[aria-expanded=true] svg.i{transform:rotate(180deg)}.hd:has(>.vfown) .tt{flex:none}
.vfad{flex:none;display:flex;align-items:center;margin:0 14px;height:36px;border-radius:11px;background:var(--mist);padding:0 3px}.vfad .ib{width:30px;height:30px;border-radius:8px}.vfad .ib svg.i{width:14px;height:14px}.vfad .ib[aria-expanded=true]{background:var(--hov2);color:var(--ink)}.vfad input{flex:1;min-width:0;border:0;background:none;outline:none;text-align:center;font:inherit;font-size:13px;color:var(--soft);padding:0 0 0 30px;text-overflow:ellipsis}
.fc .sc.vfsc{padding:14px 14px 6px;display:grid;justify-items:center;align-content:start}.vfsc>.vff{width:100%}.vfsc>.vff.p{width:212px;margin:4px 0 8px}
.vffoot{flex:none;display:grid;grid-template-columns:24px minmax(0,1fr) auto;gap:0 10px;align-items:center;padding:8px 14px 14px 16px;min-height:58px}.vffoot>.who,.vffoot>svg.i{justify-self:center}.vffoot>svg.i{width:17px;height:17px;color:var(--low)}.vffoot b{display:block;font-weight:560;font-size:13.5px;line-height:1.45}.vffoot small{display:block;font-size:12.5px;line-height:1.45;color:var(--low)}.vffoot .fx{gap:6px}.vffoot .bt{height:32px}.vffoot.two .fx{grid-column:2/-1;margin-top:8px}
.vfgrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px 14px;width:100%}.vfcell{display:grid;gap:7px;text-align:left;min-width:0;animation:vfzoom .24s var(--ease) both;animation-delay:calc(var(--n)*22ms)}.vfcell .vff{aspect-ratio:16/10;border-radius:10px;width:100%;transition:box-shadow .18s var(--ease)}.vfcell .vff>.vfp{font-size:calc(100cqw / 24.375)}.vfcell .vff.d>.vfp{font-size:calc(100cqw / 80)}.vfcell .vff.own>.vfp{position:absolute;inset:0}.vfcell:hover .vff{box-shadow:0 0 0 1px var(--edge),0 16px 26px -14px rgb(var(--shade)/.4)}.vfcell[aria-current=true] .vff{box-shadow:0 0 0 2px var(--up,var(--paper)),0 0 0 4px var(--ink)}.vfcell.away .vff{opacity:.4}
.vfcell span{display:grid;padding:0 2px;font-size:13px;line-height:1.45}.vfcell b{font-weight:500}.vfcell[aria-current=true] b{font-weight:620}.vfcell small{font-size:12px;color:var(--low);min-height:17px;display:flex;align-items:center;gap:5px}.vfcell small i{width:6px;height:6px;border-radius:50%;background:var(--accent)}.vfcell small i.you{background:var(--dot)}
.vfset{flex:none;margin:8px 14px 0;padding:4px 6px 0;animation:vfin .2s var(--ease)}.vfset .fx{min-height:42px;gap:12px}.vfset p{margin:0 0 4px;font-size:12.5px;line-height:1.6;color:var(--low)}
/* 对话 */
.vfs .vfw{display:flex;align-items:center;gap:10px;min-height:24px;flex-wrap:wrap}.vfs .vfw .bt{height:30px;margin:-3px 0}.vfs .low{font-size:13px}.vfs{padding:6px 0}
.vfshots{display:flex;gap:22px;max-width:613px;align-items:flex-start;margin:6px 0 2px;padding-left:28px}.vfshots figure{margin:0;min-width:0;display:grid;gap:11px;animation:vfin .3s var(--ease)}.vfshots .w{flex:1.6 1 0}.vfshots .n{flex:.4875 1 0}.vfshots .vff{width:100%}.vfshots figcaption{display:grid;font-size:13px;line-height:1.5;color:var(--low);white-space:nowrap}.vfshots figcaption b{font-weight:560;color:var(--ink)}
.vfcmp{margin:6px 0 2px;padding-left:28px;animation:vfzoom .26s var(--ease)}.vfcmp>div{display:grid;grid-template-columns:1fr 1fr;gap:18px;justify-items:center}.vfcmp.n>div{grid-template-columns:196px 196px;gap:28px}.vfcmp.n .vff{aspect-ratio:390/660}.vfcmp figure{margin:0;width:100%;display:grid;gap:10px}.vfcmp figcaption{font-size:13px;color:var(--low)}.vfcmp .vff{width:100%}.vfcmp .fx{margin-bottom:12px;gap:8px}.vfcmp .fx b{font-weight:560}.vfcmp .bt{height:30px}
.vfend{display:flex;align-items:center;gap:8px 14px;flex-wrap:wrap;margin-top:8px;color:var(--low);font-size:14px}.vfend .bt{height:32px;color:var(--ink)}
/* 电脑 */
.vfwin{width:100%;border-radius:12px;overflow:hidden;background:#fff;box-shadow:0 0 0 1px var(--hair,var(--line)),0 14px 28px -16px rgb(var(--shade)/.3);color:#16181d;text-align:left;display:block}.vfwin>span{display:flex;align-items:center;gap:5px;height:26px;padding:0 10px;font-size:11.5px;color:#6d7079;background:#f4f3f1}.vfwin>span i{width:7px;height:7px;border-radius:50%;background:#d8d6d1}.vfwin>span u{text-decoration:none;margin:0 auto;padding-right:31px}.vfwin .in{aspect-ratio:16/9.4;display:grid;place-items:center;background:#ebe9e5;padding:16px}.vfwin .sl{position:relative;height:100%;aspect-ratio:16/9;background:#152442;border-radius:3px;overflow:hidden;color:#f4ead7}.vfwin .sl.po{aspect-ratio:3/4}.vfwin .sl svg{position:absolute;inset:0;width:100%;height:100%}.vfwin .sl b{position:absolute;left:8%;bottom:9%;font-size:14px;font-weight:660;letter-spacing:-.02em}
.vfq{flex:none;padding:2px 14px 14px 16px;display:grid;gap:4px}.vfq .gh{margin:0 0 2px}.vfq>div:not(.gh){display:grid;grid-template-columns:24px minmax(0,1fr) auto auto;gap:0 10px;align-items:center;min-height:46px}.vfq b{font-weight:500;font-size:13.5px;display:block;line-height:1.45}.vfq small{display:block;font-size:12.5px;line-height:1.45;color:var(--low)}.vfq .bt{height:30px}.vfq .ib{width:30px;height:30px;margin-left:-6px}
.vfcap{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:0 0 2px;font-size:12.5px;color:var(--low)}.vfcap .seg button{height:26px}.vfcap p{margin:0;flex:1 1 200px;line-height:1.55}
.phone .vffoot .bt,.phone .vfq .bt,.phone .vfs .bt,.phone .vfend .bt,.phone .vfown{min-height:40px}.phone .vfshots,.phone .vfcmp{padding-left:0}.phone .vfshots{gap:14px}.phone .vfcmp>div{gap:12px}.phone .vfcmp.n>div{grid-template-columns:1fr 1fr}.phone .vfsc>.vff.p{width:190px}
.still .vfs,.still .vfset,.still .vfm,.still .vfcell,.still .vfshots figure,.still .vfcmp{animation:none!important}@media (prefers-reduced-motion:reduce){.vfs,.vfset,.vfm,.vfcell,.vfshots figure,.vfcmp{animation:none!important}}
</style>`);

  const none = () => L("定样里不演示这一步", "Not part of this specimen", "この見本では省略しています");
  const CODING = 4, HELPER = 0;
  /* at：自己验走到第几步；taken：人接手了；kind：这一屏讲什么；view：右栏临时看别的对话的页面 */
  const V = () => F().vf, on = () => !!F().vf;
  const fresh = o => ({ at: 8, taken: 0, kind: "run", list: 0, site: 0, view: "", big: "", ask: 0, why: "net", saw: 0, brought: 0, back: "poster", hold: "helper", q: ["coding"], pcme: 0, pcdone: "", ...o });
  const later = (f, ms) => { clearTimeout(later.t); later.t = setTimeout(f, still() ? 0 : ms); };
  const focus = q => requestAnimationFrame(() => $(q)?.focus());

  /* ---- 几张网页：报名页、酒店、东门，和几张只在缩略图里出现的 ---- */
  const LEFT = n => L(`剩 ${n}`, `${n} left`, `残り ${n}`);
  const FULL = () => L("已满", "Full", "満席");
  const mark = `<i class="vfm"></i>`;
  /* 夜里的河岸：一轮月亮、一块亮着的银幕、水里的倒影、岸上坐着的人 */
  const heads = [40, 96, 150, 236, 300, 352, 430, 512, 566, 640, 724, 780, 850, 934, 990, 1060, 1130, 1186, 1244];
  const SCENE = (o = {}) => `<svg viewBox="${o.box || "0 0 1280 448"}" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><path fill="#1c3056" d="M0 214c150-46 310-52 470-26 190 30 330-34 520-24 110 6 200 24 290 44v120H0z"/><circle cx="1128" cy="78" r="27" fill="#f4ead7"/><path fill="#f4ead7" d="M700 82h344v188H700z"/><path fill="#d9502f" d="M764 224c40 20 176 20 220 0l-22 26H788zM870 122l64 86h-64z"/><path fill="#152442" d="M860 112h6v98h-6z"/><path fill="#101c35" d="M0 296h1280v152H0zM720 270h6v26h-6zM1018 270h6v26h-6z"/><g class="rf" fill="#f4ead7"><path opacity=".5" d="M716 312h312v5H716z"/><path opacity=".32" d="M748 330h248v5H748z"/><path opacity=".2" d="M786 348h176v5H786z"/><path opacity=".34" d="M1106 314h44v4h-44z"/></g><g fill="#0a1222">${heads.map((x, i) => `<circle cx="${x}" cy="${404 + (i % 3) * 5}" r="15"/><path d="M${x - 29} 448c2-24 12-34 29-34s27 10 29 34z"/>`).join("")}</g></svg>`;
  const frame = (w, body, o = {}) => `<${o.tag || "div"} class="vff ${w} ${o.dim ? "dim" : ""}" ${o.x || ""}>${body}</${o.tag || "div"}>`;
  const signup = (o = {}) => `<div class="vfp ${o.bug ? "bug" : ""}"><div class="he">${SCENE(o.n ? { box: "460 0 624 448" } : {})}<div><b>${L("河岸放映会", "Riverside screening", "川辺の上映会")}</b><span>${L("12 月 19 日 · 东门入场", "December 19 · east gate", "12 月 19 日 · 東門から入場")}</span></div></div><div class="bo"><h3>${L("选一场", "Pick a session", "回を選ぶ")}</h3><div class="ro">${[["14:00", 0], ["17:00", 12], ["19:00", 4]].map(([t, n], i) => `<div class="se ${!n && o.fixed ? "no" : i === (o.sel ?? 2) ? "on" : ""}"><b>${t}</b><span>${n ? LEFT(n) : FULL()}</span>${o.m === i ? mark : ""}</div>`).join("")}<em class="go"><i>${L("报名", "Sign up", "申し込む")}</i>${o.m === "go" ? mark : ""}</em></div></div>${o.n ? `<dl class="mo"><dt>${L("入场", "Doors", "入場")}</dt><dd>${L("开场前 30 分钟", "30 min before", "30 分前から")}</dd><dt>${L("座位", "Seats", "座席")}</dt><dd>${L("河边草坪", "Riverside lawn", "川辺の芝生")}</dd><dt>${L("下雨", "If it rains", "雨天")}</dt><dd>${L("改到周日", "Moved to Sunday", "日曜に延期")}</dd></dl>` : ""}</div>`;
  const look = (w, o, x) => frame(w, signup({ ...o, n: w !== "d" }), x);
  const hotel = o => `<div class="vfp"><div class="ba">${L("河边住处", "Stay by the river", "川辺の宿")}</div><div class="li2">${[[L("柳岸小馆", "Willow House", "柳岸の宿"), 420, 6, "#33543f"], [L("渡口旅店", "Ferry Inn", "渡し場旅館"), 360, 11, "#c98a3d"], [L("半山民宿", "Hillside Rooms", "丘の民宿"), 310, 18, "#8c4a3c"]].map(([n, p, m, c], i) => `<div class="ca"><u style="background:${c}"></u><div><b>${n}</b><span>${L(`走到东门 ${m} 分钟`, `${m} min to the east gate`, `東門まで徒歩 ${m} 分`)}</span></div><em>¥${p}${o?.m === i ? mark : ""}</em></div>`).join("")}</div></div>`;
  const gate = () => `<div class="vfp"><div class="mp"><svg viewBox="0 0 390 272" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><path fill="#cfdcc6" d="M0 0h230l-40 90 60 182H0z"/><path fill="#a9c8dd" d="M300-10c-60 90 40 150-20 300h140V-10z"/><path fill="none" stroke="#fff" stroke-width="9" d="M-10 200c90-20 120-70 190-70s70 30 90 40M120-10c10 60 40 90 60 140"/><path fill="#d9502f" d="M182 92a17 17 0 0117 17c0 13-17 32-17 32s-17-19-17-32a17 17 0 0117-17z"/><circle cx="182" cy="109" r="6" fill="#fff"/></svg></div><dl><b>${L("东门", "East gate", "東門")}</b><dt>${L("平日", "Weekdays", "平日")}</dt><dd>6:00 – 21:00</dd><dt>${L("周六、周日", "Weekends", "土日")}</dt><dd>6:00 – 22:30</dd><dt>${L("地铁 3 号线", "Metro line 3", "地下鉄 3 号線")}</dt><dd>${L("走 4 分钟", "4 min walk", "徒歩 4 分")}</dd></dl></div>`;
  const plain = k => ({
    quote: `<div class="vfp"><div class="gr" style="grid-template-rows:1.1fr 1fr 1fr 1fr">${"<i></i>".repeat(4)}</div></div>`,
    subs: `<div class="vfp nt"><div class="gr" style="grid-template-rows:4fr 1fr 1fr">${"<i></i>".repeat(3)}</div></div>`,
    help: `<div class="vfp"><div class="gr" style="grid-template-columns:repeat(3,1fr)">${"<i></i>".repeat(12)}</div></div>`,
    poster: `<div class="vfp"><div class="he" style="height:100%">${SCENE({ box: "640 0 480 448" })}</div></div>`
  })[k];

  /* ---- 谁的页面 ---- */
  const NAME = () => ({ sign: L("报名页场次", "Signup sessions", "申込ページの回"), hotel: L("周六住哪", "Where to stay", "土曜の宿"), mine: L("我的页面", "My page", "自分のページ"), gate: L("东门几点关", "East gate hours", "東門の閉門時間"), quote: L("场地报价", "Venue quotes", "会場の見積"), subs: L("字幕校对", "Subtitle check", "字幕の確認"), help: L("志愿者表", "Volunteer sheet", "ボランティア表"), poster: L("旧海报", "Old poster", "旧ポスター") });
  const URLS = { sign: "localhost:4310/signup", hotel: "stay.example/river", mine: "park.example/east", gate: "park.example/east", quote: "venue.example", subs: "localhost:5200", help: "sheet.example", poster: "print.example" };
  const HOME = { "code:vf": "sign", "chat:hotel": "hotel" };
  const here = () => HOME[cur()] || "mine", shown = () => (V().view && V().from === cur() ? V().view : here());
  const PAGES = () => (V().kind === "many" ? ["sign", "hotel", "mine", "quote", "subs", "help", "poster"] : V().kind === "bring" ? ["mine", "sign"] : ["sign", "hotel", "mine"]);
  const using = k => (k === "sign" ? inUse() : k === "hotel" && !V().hotel);
  const inUse = () => { const v = V(); return v.kind !== "mine" && v.kind !== "bring" && v.kind !== "cannot" && !v.taken && v.at >= 2 && v.at < 8; };

  /* ---- 右栏：浏览器。标题、一条地址栏、网页、最下面一行写谁在用 ---- */
  const bar = (ic, t, sub, b = "", two) => `<div class="vffoot ${two ? "two" : ""}" role="status">${ic}<div><b class="el">${t}</b><small>${sub}</small></div><div class="fx">${b}</div></div>`;
  const TAKE = a => bt(L("我来用", "Take over", "自分で使う"), a, "", "s"), GIVE = a => bt(L("交还", "Hand back", "戻す"), a, "", "p s");
  const AFTER = () => L("交还后，它先重看一眼", "It looks again once you hand it back", "戻すと、まず見直します");
  const DOING = () => ({
    2: [L("按电脑宽度看", "Desktop width", "PC の幅"), L("点了 14:00", "Clicked 14:00", "14:00 をクリック")],
    3: [L("在改代码", "Changing the code", "コードを修正中"), L("页面你可以先用", "You can use the page", "ページは使えます")],
    4: [L("按电脑宽度再看", "Desktop width again", "PC の幅で再確認"), L("又点了 14:00", "Clicked 14:00 again", "もう一度 14:00 をクリック")],
    5: [L("按手机宽度看", "Phone width", "スマホの幅"), L("找「报名」按钮", "Looking for “Sign up”", "「申し込む」を探しています")],
    6: [L("在改代码", "Changing the code", "コードを修正中"), L("页面你可以先用", "You can use the page", "ページは使えます")],
    7: [L("按手机宽度再看", "Phone width again", "スマホの幅で再確認"), L("点了「报名」", "Clicked “Sign up”", "「申し込む」をクリック")]
  });
  const strip = k => {
    const v = V(), back = k === here() ? "" : bt(L("回来", "Back", "戻る"), "vfpage", here(), "s"), you = L("你在用", "You have it", "あなたが使用中");
    if (k === "hotel") return v.hotel ? bar(I("me"), you, AFTER(), back + GIVE("vfother"), !!back) : bar(who(HELPER), L("助理在用", "The assistant has it", "アシスタントが使用中"), L("在比价", "Comparing prices", "価格を比較中"), back + TAKE("vfother"), !!back);
    if (back && (k !== "sign" || !(v.taken || inUse()))) return bar(I("look"), NAME()[k], L("别的对话的页面", "Another conversation's page", "別の会話のページ"), back);
    if (k !== "sign" || v.told) return "";
    if (v.taken) return bar(I("me"), you, AFTER(), GIVE("vfback"));
    if (v.kind === "mine") return bar(I("me"), you, L("你停手 10 秒，Coding 再来", "Coding comes in 10 s after you stop", "操作が止まって 10 秒後に Coding"), bt(L("现在给它", "Let it in", "今すぐ渡す"), "vfgive", "", "s"));
    if (!inUse()) return "";
    const [t, sub] = v.saw ? [L("在重看一眼", "Looking again", "見直しています"), L("你动过的它看得到", "It sees what you changed", "あなたの変更も確認")] : DOING()[v.at];
    return bar(who(CODING), t, sub, TAKE("vftake"));
  };
  const face = k => {
    const v = V(), tap = using(k) ? { tag: "button", x: `data-a="${k === "hotel" ? "vfother" : "vftake"}" aria-label="${L("点一下就归你用", "Click to take over", "クリックで操作を引き取る")}"` } : { x: "data-vfuse" };
    if (k === "hotel") return v.hotel ? frame("own", hotel(), tap) : frame("d", hotel({ m: 0 }), tap);
    if (k === "mine" || k === "gate") return frame("own", gate(), tap);
    if (v.load === k) return `<p class="low" style="padding:42px 0">${st("run")} ${L("按原来的网址重新打开", "Opening its address again", "元のアドレスで開き直しています")}</p>`;
    if (k !== "sign") return frame("d", plain(k), tap);
    if (!inUse()) return look("own", { fixed: v.kind !== "mine" && v.at >= 4 }, tap);
    return v.at < 5 ? look("d", { fixed: v.at === 4, sel: v.at < 4 ? 0 : 2, m: v.at === 3 ? null : 0 }, { ...tap, dim: v.at === 3 }) : look("p", { fixed: 1, bug: v.at < 7, m: v.at === 7 ? "go" : null }, { ...tap, dim: v.at === 6 });
  };
  /* 点开名字：网页退成一格，和别的页面并排，认样子比认名字快 */
  const mini = k => (k === "sign" ? look("own", { fixed: 1 }) : k === "hotel" ? frame("own", hotel()) : k === "mine" ? frame("own", gate()) : frame(k === "poster" ? "own" : "d", plain(k)));
  const pages = () => `<div class="vfgrid" role="group" aria-label="${L("开着的页面", "Open pages", "開いているページ")}">${PAGES().map((k, i) => {
    const v = V(), away = v.kind === "many" && v.back === k, you = k === "sign" ? v.taken : k === "hotel" && v.hotel;
    const said = away ? L("收起了", "Put away", "しまいました") : you ? `<i class="you"></i>${L("你在用", "You have it", "使用中")}` : using(k) ? `<i></i>${L("AI 在用", "AI in use", "AI が使用中")}` : v.kind === "many" && k === "quote" ? L("你填了一半", "Half filled in", "入力の途中") : "";
    return `<button class="vfcell ${away ? "away" : ""}" style="--n:${i}" data-a="vfpage" data-v="${k}" ${k === shown() ? `aria-current="true"` : ""}>${mini(k)}<span><b class="el">${NAME()[k]}</b><small>${said}</small></span></button>`;
  }).join("")}</div>`;
  const site = k => {
    const v = V(), t = L("Coding 打开和点击不问", "Coding opens and clicks without asking", "Coding は確認なしで操作");
    return `<div class="vfset">${URLS[k].startsWith("localhost") ? `<div class="fx"><span style="flex:1">${t}</span>${sw(!v.ask, "vfask", "", t)}</div><p>${v.ask ? L("现在每一步先问你。", "It now asks before every step.", "いまは毎回確認します。") : L("只对本机页面。上传文件每次都问；项目设成「谨慎」时也先问。", "Local pages only. Uploads always ask, and so does a project set to Cautious.", "ローカルページのみ。アップロードと「慎重」のプロジェクトでは確認します。")}</p>` : `<div class="fx"><span style="flex:1">${L("AI 每一步先问你", "AI asks before every step", "AI は毎回確認します")}</span>${bt(L("以后不问", "Stop asking", "確認しない"), "toast", none(), "s")}</div>`}</div>`;
  };
  const web0 = REG.web, pc0 = REG.pc;
  REG.web = {
    meta: id => (on() ? { t: L("浏览器", "Browser", "ブラウザ"), i: "globe", place: CX.place === "c" ? "c" : "side", sub: URLS[shown()] } : web0.meta(id)),
    render(id) {
      if (!on()) return web0.render(id);
      const v = V(), k = shown(), c = CX.place === "c", own = `<button class="vfown" id="vfown" data-a="vfpages" aria-expanded="${!!v.list}" aria-label="${L("换一个页面看", "Switch page", "ページを切り替える")}：${NAME()[k]}"><span class="el">${NAME()[k]}</span>${I("down")}</button>`;
      const head = c ? hd(id, own) : `<header class="hd"><button class="tt el" data-a="fold" data-v="${id}">${L("浏览器", "Browser", "ブラウザ")}</button>${own}<span class="sp"></span>${kind() === "phone" ? "" : ib("split", L("放到分屏里看大的", "Open larger in a split", "分割表示で大きく見る"), "webout")}${ib("x", L("收起", "Close", "閉じる"), "shut", "side")}</header>`;
      if (v.list) return `${head}<div class="sc vfsc" style="padding-bottom:22px">${pages()}</div>`;
      const said = strip(k);
      return `${head}<div class="vfad">${ib("back", L("后退", "Back", "戻る"), "toast", none())}<input aria-label="${L("网址", "Address", "アドレス")}" value="${URLS[k]}" readonly>${ib("redo", L("刷新", "Reload", "再読み込み"), "toast", none())}${ib("shield", L("这个网站能做什么", "What AI may do here", "このサイトでの許可"), "vfsite", "", "", `aria-expanded="${!!v.site}"`)}</div>${v.site ? site(k) : ""}<div class="sc vfsc" ${said ? "" : `style="padding-bottom:20px"`}>${face(k)}</div>${said}`;
    }
  };

  /* ---- 右栏：电脑 ---- */
  const WHAT = () => ({ helper: [HELPER, L("助理", "The assistant", "アシスタント"), L("周六开场片", "Saturday opener", "土曜のオープニング"), L("演示", "Keynote", "Keynote"), L("换开场那一页的图", "Swapping the opening image", "最初の画像を差し替え中")], coding: [CODING, "Coding", L("海报导出", "Poster export", "ポスターの書き出し"), L("预览", "Preview", "プレビュー"), L("看字有没有压边", "Checking the margins", "余白を確認中")] });
  const win = h => { const tag = V().pcme ? "div" : "button"; return `<${tag} ${V().pcme ? "" : `data-a="vfpctake" aria-label="${L("点一下就归你用", "Click to take over", "クリックで操作を引き取る")}"`} class="vfwin"><span><i></i><i></i><i></i><u>${WHAT()[h][3]}</u></span><div class="in"><div class="sl ${h === "coding" ? "po" : ""}">${SCENE(h === "coding" ? { box: "660 0 420 448" } : { box: "240 0 1040 448" })}<b>${h === "coding" ? "12 / 19" : L("河岸放映会", "Riverside screening", "川辺の上映会")}</b></div></div></${tag}>`; };
  REG.pc = {
    meta: id => (on() ? { t: L("电脑", "Computer", "パソコン"), place: "side" } : pc0.meta(id)),
    render(id) {
      if (!on()) return pc0.render(id);
      const v = V(), h = v.hold; if (!h) return `${hd(id)}<div class="sc"><p class="low">${L("现在没有在用你的电脑", "Nothing is using your computer", "いまパソコンは使われていません")}</p></div>`;
      const [w, n, , app, doing] = WHAT()[h];
      const now = v.pcme ? bar(I("me"), L("你在用", "You have it", "あなたが使用中"), AFTER(), GIVE("vfpcback")) : bar(who(w), L(`${n}${w === CODING ? " " : ""}在用「${app}」`, `${n} is in ${app}`, `${n}が「${app}」を使用中`), doing, bt(L("停下", "Stop", "停止"), "vfpcstop", "", "s q") + TAKE("vfpctake"), S.lang !== "zh" || !["full", "phone"].includes(kind()));
      const queue = v.q.map(k => { const x = WHAT()[k]; return `<div>${who(x[0])}<div style="min-width:0"><b class="el">${x[2]}</b><small class="el">${L(`要用「${x[3]}」`, `Needs ${x[3]}`, `「${x[3]}」を使用予定`)}</small></div>${bt(L("先用", "Go first", "先に使う"), "vffirst", k, "s", `aria-label="${L("让它先用", "Let it go first", "先に使わせる")}：${x[2]}"`)}${ib("x", L("不用了", "Not needed", "使わない"), "vfskip", k)}</div>`; }).join("");
      return `${hd(id)}<div class="sc vfsc" style="padding-top:4px">${win(h)}</div>${now}${queue ? `<div class="vfq">${gh(L("等着用", "Waiting", "待機中"))}${queue}</div>` : ""}`;
    }
  };

  /* ---- 对话：文字只说一行，进度就是那两张画面 ---- */
  const low = t => `<span class="low">${t}</span>`, me = t => `<div class="me">${t}</div>`;
  const step = (s, t, sub = "", b = "") => `<div class="stp vfs">${st(s)}<div><div class="vfw">${t}${sub ? " " + low(sub) : ""}${b ? `<span class="sp"></span>${b}` : ""}</div></div></div>`;
  const ASK = () => L("满员的场次别让人再选，手机上也要看得清。", "Don't let people pick a full session, and make it readable on phones.", "満席の回は選べないようにして、スマホでも見やすくして。");
  const DESK = () => L("电脑 1280", "Desktop 1280", "PC 1280"), HAND = () => L("手机 390", "Phone 390", "スマホ 390");
  const LOOKS = n => ({ 0: L("在看", "looking", "確認中"), 1: L("在改，改完再看", "fixing, then again", "修正後に再確認"), 2: L("再看一遍", "looking again", "再確認中"), 3: L("看了 2 遍", "looked twice", "2 回確認") })[n];
  const watch = () => (isUp("web") ? {} : { tag: "button", x: `data-a="rail" data-v="web" aria-label="${L("看着它做", "Watch it work", "作業を見る")}"` });
  const pair = (a, b, sa, sb) => `<div class="vfshots"><figure class="w">${a}<figcaption><b>${DESK()}</b><span>${sa}</span></figcaption></figure><figure class="n">${b}<figcaption><b>${HAND()}</b><span>${sb}</span></figcaption></figure></div>`;
  const grow = (k, t) => ({ tag: "button", x: `data-a="vfbig" data-v="${k}" aria-label="${L("看改前和改后", "Compare before and after", "変更の前後を比べる")} ${t}"` });
  const compare = () => {
    const n = V().big === "n", one = (t, o) => `<figure>${look(n ? "p" : "d", o)}<figcaption>${t}</figcaption></figure>`;
    return `<div class="vfcmp ${n ? "n" : ""}"><span class="fx"><b>${n ? HAND() : DESK()}</b><span class="sp"></span>${bt(L("收起", "Close", "閉じる"), "vfbig", V().big, "s q")}</span><div>${one(L("改前", "Before", "変更前"), n ? { fixed: 1, bug: 1 } : { sel: 0, m: 0 })}${one(L("改后", "After", "変更後"), n ? { fixed: 1, m: "go" } : { fixed: 1, m: 0 })}</div></div>`;
  };
  const VIEWS = () => {
    const v = V(), n = v.at; if (v.big) return compare();
    const wide = n >= 5, a = Math.min(3, n - 2), b = Math.min(3, n - 5), later4 = n < 5 || v.taken;
    const left = look("d", { fixed: n >= 4, sel: n < 4 ? 0 : 2, m: n === 2 || n === 4 ? 0 : null }, wide ? grow("w", DESK()) : { ...watch(), dim: a === 1 });
    const right = later4 ? frame("p none", "") : look("p", { fixed: 1, bug: n < 7, m: n === 7 ? "go" : null }, n >= 8 ? grow("n", HAND()) : { ...watch(), dim: b === 1 });
    return pair(left, right, LOOKS(a), v.told ? L("没核对", "not checked", "未確認") : later4 ? L("还没看", "not yet", "これから") : v.saw ? L("先重看一眼", "looking again", "見直し中") : LOOKS(b));
  };
  const DID = n => (n < 1 ? step("run", L("在改文件", "Changing files", "ファイルを変更中")) : n < 2 ? step("run", L("改了 2 个文件，在起本机服务", "Changed 2 files, starting the local service", "2 ファイルを変更、サービスを起動中"), "+24 −6") : step("ok", L("改了 2 个文件，本机服务开着", "Changed 2 files, local service is up", "2 ファイルを変更、サービスを起動"), "+24 −6 · localhost:4310"));
  const LOOK = () => { const v = V(), n = v.at; return v.told || v.taken || n < 2 ? "" : n < 8 ? step("run", L("在打开页面看", "Checking the page", "ページを確認中")) : step("ok", L("打开页面看过了", "Checked the page", "ページを確認しました")); };
  const STEPS = () => {
    const v = V(), n = v.at;
    if (v.kind === "mine") return DID(n) + step("", L("等你停手", "Waiting until you stop", "操作が止まるのを待機中"), L("你在用浏览器", "you are using the browser", "ブラウザを使用中です"));
    return DID(n) + LOOK() + (v.taken && !v.told ? step("you", L("等你交还浏览器", "Waiting for you to hand back the browser", "ブラウザが戻るのを待っています"), "", bt(L("交还", "Hand back", "戻す"), "vfback", "", "s")) : "") + (v.told ? step("", L("不等浏览器了", "Stopped waiting for the browser", "ブラウザは待ちません"), L("先看你说的", "reading what you said first", "先にメッセージを確認")) : "") + (n >= 2 ? VIEWS() : "");
  };
  const DONE = () => says(CODING, L("改好了：满员的场次点不了，手机上「报名」也回到屏幕里。这两处都是打开页面才发现的。", "Done. Full sessions can't be picked, and “Sign up” is back on screen on phones. I found both by opening the page.", "直しました。満席の回は選べず、スマホでも「申し込む」が画面内に収まります。どちらもページを開いて見つけました。"), `<div class="ans vfend"><span>${L("没试真的提交，那会发出确认信。", "I did not submit for real, since that sends an email.", "実際の送信は試していません。メールが送られるためです。")}</span>${bt(L("自己打开看看", "Open it yourself", "自分で開く"), "vfopen", "", "s")}</div>`);
  const cap = b => `<div class="vfcap">${b}</div>`, demo = (t, a) => `<button class="bt s q" data-demo data-a="${a}">${t}</button>`;
  const CANNOT = () => {
    const w = V().why, pick = `<span data-demo>${seg(w, [["net", L("联网关着", "Network off", "通信オフ")], ["perm", L("没给权限", "No permission", "許可なし")], ["blind", L("模型不看图", "Model can't see", "画像非対応")]], "vfwhy")}</span>`;
    const did = step("ok", L("改了 2 个文件", "Changed 2 files", "2 ファイルを変更"), "+24 −6"), ask = L("改好了，但没打开看过。样子和手机宽度都没核对。", "Changed, but not opened. Neither the look nor phone width is checked.", "変更しましたが、開いて確認していません。見た目もスマホ幅も未確認です。");
    const skip = { net: [L("联网关着，本机服务起不来", "the network is off, so the local service can't start", "通信がオフでサービスを起動できません"), L("打开联网，看一遍", "Turn the network on and check", "通信をオンにして確認")], perm: [L("Coding 不能用浏览器", "Coding may not use the browser", "Coding はブラウザを使えません"), L("让 Coding 用，看一遍", "Allow it and check", "許可して確認")] }[w], text = L("只核对了文字", "text only", "文字のみ確認");
    return cap(pick) + me(ASK()) + (skip ? `<div>${did}${step("", L("没打开页面看", "Did not open the page", "ページは未確認"), skip[0])}</div>` + says(CODING, ask, `<div class="ans vfend">${bt(skip[1], "vfplay", "", "s")}</div>`) : `<div>${DID(2)}${step("ok", L("核对了文字和按钮", "Checked text and buttons", "文字とボタンを確認"))}${V().big ? compare() : pair(look("d", { fixed: 1 }, grow("w", DESK())), look("p", { fixed: 1 }, grow("n", HAND())), text, text)}</div>` + says(CODING, L("文字和按钮都对。这个模型看不了图，样子要你看一眼。", "Text and buttons are right. This model can't see pictures, so please look at them yourself.", "文字とボタンは正しいです。このモデルは画像を見られないため、見た目はご確認ください。")));
  };
  const talkPage = (id, body) => `${hd(id)}<div class="sc"><div class="th">${body}${msgs(id)}</div></div>`;
  REG["code:vf"] = { meta: () => ({ t: NAME().sign, i: "code", list: "coding", sub: "riverside/web · main", self: 1 }), render: id => (!on() ? `${hd(id)}<div class="sc"></div>` : talkPage(id, V().kind === "cannot" ? CANNOT() : me(ASK()) + `<div aria-live="polite">${STEPS()}</div>` + (V().told ? me(esc(V().told)) + says(CODING, L("好，先不看页面。手机宽度还没核对。", "OK, I will leave the page. Phone width is not checked.", "わかりました。スマホの幅は未確認です。")) : V().at >= 8 && V().kind !== "mine" ? DONE() : "") + (V().kind === "run" ? cap(demo(L("再放一遍", "Replay", "もう一度"), "vfplay")) : ""))) };
  REG["chat:hotel"] = { meta: () => ({ t: NAME().hotel, i: "chat", self: 1, sub: L("助理", "Assistant", "アシスタント") }), render: id => talkPage(id, me(L("周六散场晚，找三家走路能到东门的住处。", "The screening ends late on Saturday. Find three places within walking distance of the east gate.", "土曜は終わりが遅いので、東門まで歩ける宿を 3 軒探して。")) + `<div>${V()?.hotel ? step("you", L("等你交还浏览器", "Waiting for you to hand back the browser", "ブラウザが戻るのを待っています"), "", bt(L("交还", "Hand back", "戻す"), "vfother", "", "s")) : step("run", L("在看住处", "Looking at places", "宿を確認中"), "stay.example")}</div>`) };
  const BRING = () => L("看看这一页，周六散场以后东门还开着吗？", "Look at this page. Is the east gate still open after Saturday's screening?", "このページを見て。土曜の終演後も東門は開いてる？");
  REG["chat:gate"] = { meta: () => ({ t: NAME().gate, i: "chat", self: 1, sub: L("助理", "Assistant", "アシスタント") }), render: id => talkPage(id, me(esc(V()?.said || BRING())) + (V()?.brought > 1 ? `<div>${step("ok", L("看了你开着的这一页", "Read the page you have open", "開いているページを確認"), L("只看，没动它", "looked only", "見ただけ"))}</div>` + says(HELPER, L("开着。周六 22:30 关门，散场是 21:40，来得及。", "Yes. It closes at 22:30 on Saturday and the screening ends at 21:40, so there is time.", "開いています。土曜は 22:30 に閉まり、終演は 21:40 なので間に合います。")) : `<div>${step("run", L("在看你开着的这一页", "Reading the page you have open", "開いているページを確認中"))}</div>`)) };
  REG["code:poster"] = { meta: () => ({ t: WHAT().coding[2], i: "code", list: "coding", sub: "riverside/print · main", self: 1 }), render: id => {
    if (!on()) return hd(id); const v = V(), d = v.pcdone, wait = v.q.includes("coding"), app = WHAT().coding[3];
    const now = d === "ok" ? step("ok", L(`用「${app}」看过了`, `Checked in ${app}`, `「${app}」で確認`), L("四边都留够了", "margins are fine", "余白は十分")) : d === "skip" ? step("", L(`没用「${app}」看`, `Not checked in ${app}`, `「${app}」では未確認`), L("你说不用了", "you said it wasn't needed", "不要とのこと")) : wait ? step("", L("在等电脑", "Waiting for the computer", "パソコンの順番待ち"), L("助理正在用「演示」", "the assistant is in Keynote", "アシスタントが Keynote を使用中")) : v.pcme ? step("you", L("等你交还电脑", "Waiting for you to hand back the computer", "パソコンが戻るのを待っています"), "", bt(L("交还", "Hand back", "戻す"), "vfpcback", "", "s")) : step("run", L(`在用「${app}」看`, `Checking in ${app}`, `「${app}」で確認中`));
    return talkPage(id, me(L("海报导出成 PDF，用「预览」打开，看看字有没有压边。", "Export the poster as a PDF, open it in Preview and check the margins.", "ポスターを PDF に書き出し、プレビューで余白を確認して。")) + `<div aria-live="polite">${step("ok", L("导出了 poster.pdf", "Exported poster.pdf", "poster.pdf を書き出し"), "2.4 MB")}${now}</div>` + (d === "ok" ? says(CODING, L("海报导出好了，字离四边都够远。", "The poster is exported, and the text sits well inside every edge.", "ポスターを書き出しました。文字は四辺から十分離れています。")) : d === "skip" ? says(CODING, L("PDF 导出好了，没打开看过压不压边。", "The PDF is exported. I did not open it to check the margins.", "PDF を書き出しました。余白は開いて確認していません。")) : "") + cap(v.hold === "helper" && wait && !v.pcme ? demo(L("模拟：助理用完了", "Simulate: the assistant is done", "模擬：アシスタント終了"), "vfpcnext") : demo(L("从头来", "Start over", "最初から"), "vfpcreset")));
  } };

  /* ---- 动作 ---- */
  const sync = () => { F().wb = on() && inUse() ? "ai" : ""; F().pc = on() && V().kind === "pc" && V().hold ? (V().pcme ? "me" : "run") : ""; };
  const paint = () => { sync(); draw(); };
  const live = v => v === F().vf;
  const go = (v, to) => { if (!live(v) || v.taken) return; v.at++; v.saw = 0; paint(); if (v.at < to) later(() => go(v, to), v.at === 1 ? 900 : 1500); };
  A.vfplay = () => { const v = V(); Object.assign(v, { kind: "run", at: still() ? 8 : 0, taken: 0, big: "", saw: 0 }); if (!isUp("web")) lift("web"); paint(); if (!still()) later(() => go(v, 8), 900); };
  A.vftake = () => { const v = V(); clearTimeout(later.t); v.taken = 1; v.saw = 0; v.list = 0; paint(); focus("#side [data-a=vfback]"); };
  A.vfback = () => { const v = V(); v.taken = 0; v.saw = 1; v.at = Math.min(7, Math.max(5, v.at)); paint(); later(() => { if (!live(v)) return; v.saw = 0; v.at = 7; paint(); later(() => go(v, 8), 1500); }, 1400); };
  A.vfgive = () => { const v = V(); if (v.kind !== "mine") return; v.kind = "give"; v.at = 2; paint(); later(() => go(v, 8), 1500); };
  A.vfother = () => { const v = V(); v.hotel = v.hotel ? 0 : 1; draw(); focus("#side [data-a=vfother]"); };
  A.vfpages = () => { const v = V(); v.list = v.list ? 0 : 1; v.site = 0; draw(); focus(v.list ? ".vfcell[aria-current]" : "#vfown"); };
  A.vfsite = () => { const v = V(); v.site = v.site ? 0 : 1; v.list = 0; draw(); focus("[data-a=vfsite]"); };
  A.vfask = () => { const v = V(); v.ask = v.ask ? 0 : 1; draw(); focus("[data-a=vfask]"); };
  A.vfpage = k => {
    const v = V(), was = v.back === k && v.kind === "many"; Object.assign(v, { view: k === here() ? "" : k, from: cur(), list: 0, site: 0 });
    if (was) { v.back = "help"; v.load = k; toast(L("「志愿者表」最久没用，先收起了", "Volunteer sheet was unused the longest, so it was put away", "最も使っていない「ボランティア表」をしまいました")); later(() => { if (live(v)) { v.load = ""; draw(); } }, 1200); }
    draw(); focus("#vfown");
  };
  A.vfbig = k => { const v = V(); v.big = v.big === k ? "" : k; draw(); focus(`[data-a=vfbig][data-v="${k}"]`); };
  A.vfopen = () => { if (!isUp("web")) lift("web"); V().view = ""; draw(); };
  A.vfwhy = k => { V().why = k; V().big = ""; draw(); focus(`[data-a=vfwhy][data-v=${k}]`); };
  A.vffirst = k => { const v = V(); clearTimeout(later.t); v.q = v.q.filter(x => x !== k); if (v.hold) v.q.push(v.hold); v.hold = k; paint(); if (v.pcme) toast(L("你交还以后，它先用", "It goes first once you hand back", "戻したあと、先に使います")); else if (k === "coding") seePoster(v); };
  const seePoster = v => later(() => { if (!live(v) || v.hold !== "coding" || v.pcme) return; v.pcdone = "ok"; v.hold = v.q.shift() || ""; paint(); }, 2600);
  A.vfskip = k => { const v = V(), q = v.q.slice(); v.q = v.q.filter(x => x !== k); if (k === "coding") v.pcdone = "skip"; paint(); toast(L("不等了，它接着做别的", "It stopped waiting and goes on", "待たずに続けます"), () => { v.q = q; v.pcdone = ""; paint(); }); };
  A.vfpcnext = () => { const v = V(); v.q = v.q.filter(x => x !== "coding"); v.hold = "coding"; paint(); seePoster(v); };
  A.vfpctake = () => { const v = V(); clearTimeout(later.t); v.pcme = 1; paint(); focus("#side [data-a=vfpcback]"); };
  A.vfpcback = () => { const v = V(); v.pcme = 0; paint(); if (v.hold === "coding") seePoster(v); };
  A.vfpcstop = () => { const v = V(), h = v.hold; v.hold = v.q.shift() || ""; if (h === "coding") v.pcdone = "skip"; paint(); toast(L("停下来了", "Stopped", "停止しました")); if (v.hold === "coding") seePoster(v); };
  A.vfpcreset = () => { clearTimeout(later.t); Object.assign(V(), { hold: "helper", q: ["coding"], pcme: 0, pcdone: "" }); paint(); };
  /* 人在页面上动一下：你先在用的那一屏，重新数 10 秒 */
  const quiet = v => later(() => { if (live(v) && v.kind === "mine") A.vfgive(); }, 10000);
  document.addEventListener("pointerdown", e => { if (on() && V().kind === "mine" && e.target.closest("[data-vfuse]")) quiet(V()); });
  document.addEventListener("keydown", e => { if (e.key !== "Escape" || !on()) return; const v = V(); if (!v.list && !v.site && !v.big) return; e.preventDefault(); e.stopPropagation(); const back = v.list ? "#vfown" : v.site ? "[data-a=vfsite]" : `[data-a=vfbig][data-v="${v.big}"]`; Object.assign(v, { list: 0, site: 0, big: "" }); draw(); focus(back); }, true);
  const send0 = send;
  send = function (t) {
    const v = F().vf, said = (t ?? $("#say").value).trim(); if (v?.kind === "take" && v.taken && !v.told && said && cur() === "code:vf") { $("#say").value = ""; v.told = said; paint(); return; } if (v?.kind !== "bring" || v.brought || !said) return send0(t);
    $("#say").value = ""; v.said = said; v.brought = 1; const p = S.p[S.fp]; p.tabs.push("chat:gate"); p.cur = "chat:gate"; all(); later(() => { if (live(v)) { v.brought = 2; draw(); } }, 1700);
  };

  /* ---- 各屏 ---- */
  const scene = (o = {}, { side = "web", tabs: t = ["home", "code:vf"], c = "code:vf", m = "m:signup" } = {}) => { clearTimeout(later.t); F().vf = fresh(o); sync(); S.msgs = {}; if (kind() === "full") S.sw = 356; at([[t, c]], { m, side }); };
  batch("115-4", () => ({ n: L("自己验收界面", "Checking its own work", "画面の自己確認"), s: [
    ["verify-run", L("自己验", "It checks itself", "自分で確認"), L("改完自己打开页面，电脑、手机两种宽度各看一遍，不对就修；右栏能看着它做", "After a change it opens the page, checks desktop and phone widths, and fixes what is wrong. Watch it on the right", "変更後に自分でページを開き、PC とスマホの幅で確認して直します。右で見られます"), () => { scene(); A.vfplay(); }],
    ["verify-done", L("交给你", "Handing over", "引き渡し"), L("一句结论、两张画面、一句没试的；点一下画面，并排看改前和改后", "One conclusion, two pictures, one thing not tried. Click a picture to see before and after side by side", "結論、画像 2 枚、試していないこと。画像を押すと変更の前後を並べて表示"), () => scene({ kind: "done" }, { side: [] })],
    ["verify-take", L("你接手", "Take over", "操作を引き取る"), L("点一下页面，它马上停。这一下只算接手，不会点到页面里的东西", "Click the page and it stops at once. That click only takes over and presses nothing on the page", "ページをクリックするとすぐ止まります。その 1 回は引き取りだけで、ページ内は押しません"), () => scene({ kind: "take", at: 5 })],
    ["verify-back", L("交还", "Hand back", "戻す"), L("交还后它先重看一眼，自己接着做。不想交还就直接说话，它不会卡着", "Hand it back and it looks again, then goes on. Or just say something. It will not be stuck waiting", "戻すと見直して続けます。戻さずに話しかけても、待ったままになりません"), () => scene({ kind: "take", at: 5, taken: 1 })],
    ["verify-mine", L("你先在用", "You were first", "先に使っていた"), L("它等你停手 10 秒再来，不抢；想早点给它就点一下", "It waits until you have stopped for 10 seconds. Let it in sooner with one click", "操作が止まって 10 秒待ちます。すぐ渡すこともできます"), () => { scene({ kind: "mine", at: 2 }); if (!still()) quiet(V()); }],
    ["verify-pages", L("各用各的页面", "A page each", "それぞれのページ"), L("右栏跟着正在看的对话走；点名字能看别的对话的页面", "The column follows the conversation in front. Click the name to see another one's page", "右欄は表示中の会話に合わせて切替。名前を押すと別の会話のページも見られます"), () => scene({ kind: "pages", at: 5, list: 1 }, { tabs: ["home", "code:vf", "chat:hotel"] })],
    ["verify-bring", L("问你开着的页面", "Ask about your page", "開いているページについて聞く"), L("你自己的页面 AI 只能看，不会替你翻走；要动手，它在自己的页面里打开。按回车试试", "AI can only look at your own page and never moves it. To act, it opens the address in its own page. Press Return to try", "自分のページは AI が見るだけで、移動しません。操作は AI 側のページで行います。Return で試せます"), () => scene({ kind: "bring" }, { tabs: ["home"], c: "home" }), () => type(BRING())],
    ["verify-many", L("页面多了", "Many pages", "ページが多いとき"), L("开着 6 个就先收起最久没用的，点它按原网址重新打开；你填了一半的不收", "Past six, the one unused the longest is put away and reopens at its address. One you half filled in stays", "6 つを超えると最も使っていないものをしまいます。入力途中のものは残します"), () => scene({ kind: "many", at: 5, list: 1 })],
    ["verify-local", L("本机页面不问", "Local pages", "ローカルページ"), L("Coding 打开和点击 localhost 不逐次问，在这里随时能关", "Coding opens and clicks localhost without asking. Turn that off here any time", "localhost の操作は確認なし。ここでいつでもオフにできます"), () => scene({ kind: "local", at: 5, site: 1 })],
    ["verify-cannot", L("没看成", "Could not look", "確認できないとき"), L("联网关着、没给权限、模型不看图，各怎么说", "Network off, no permission, or a model that can't see: what it says", "通信オフ、許可なし、画像非対応のときの伝え方"), () => scene({ kind: "cannot" }, { side: [] })],
    ["verify-pc", L("电脑要排队", "Queue for the computer", "パソコンの順番"), L("整台电脑一个，先到先用；能让它先用，也能不用了", "One computer, first come first served. Let one go first, or drop it", "パソコンは 1 台、先着順。先に使わせることも、やめることもできます"), () => scene({ kind: "pc" }, { side: "pc", tabs: ["home", "code:poster"], c: "code:poster" })],
    ["verify-pc-take", L("接手电脑", "Take the computer", "パソコンを引き取る"), L("和浏览器一样：动手就停，交还接着做", "Same as the browser: touch it and it stops, hand it back and it goes on", "ブラウザと同じ。触れると止まり、戻すと続けます"), () => scene({ kind: "pc", hold: "coding", q: ["helper"], pcme: 1 }, { side: "pc", tabs: ["home", "code:poster"], c: "code:poster" })]
  ].map(([id, t, d, run, after]) => [id, t, d, after ? () => { run(); setTimeout(after, 60); } : run]) }));
})();
