/* 117-6 认识一下（用户 2026-12-31 定：先互相认识；给助理取名，以后就叫这个名字；能设头像；怎么称呼你；自我介绍；参考 OpenClaw；要有仪式感、有动画、合我们自己的气质）。
   主角是开场那行「Molis Work_」末尾的方块光标。别的都退下去，只剩它在闪：它就是助理，还没有名字。
   你起名，字用开场那样的大小打在它前面；它离开那行字，站起来，分成两只眼睛，名字给它颜色和形状，长出样子。
   再挑它怎么说话，再轮到你：怎么称呼、说说自己；它把记住的几句留下。最后像片尾一样写上：我叫谁、你是谁、哪天认识。
   底只有一片单色，跟着它的颜色淡淡地变；没有插画、没有卡片、没有进度条。每一幕都能直接打字或按回车，动画不挡操作；减少动态时只淡入。
   起了名字以后，产品里原来写「助理」的地方都换成这个名字和样子。称呼和介绍是普通记忆，在「关于你」卡里。全部是模拟数据。
   k6：name 名字；face 形状（"img" 用图片）；col 颜色；img 图片；style 说话的样子；call 怎么称呼你；intro 原话；keep 记住的几句；off 去掉的；nm 没有模型；sc 演到哪一幕 */
const K6 = () => (F().k6 ||= { name: "", face: null, col: 0, img: "", style: 0, call: "", intro: "", keep: null, off: [], sc: "name" });
/* 起了名字，「助理」就换成名字；「助理团」是一组角色，不换 */
NM = s => { const n = S.f.k6?.name; if (!n || typeof s !== "string") return s; const h = esc(n);
  return S.lang === "zh" ? s.replace(/(?:你的|个人|AI )?助理(?!团)/g, h) : S.lang === "ja" ? s.replace(/アシスタント(?!チーム)/g, h) : s.replace(/\b[Tt]he assistant\b|\b(?:[Tt]he )?Assistant\b/g, h); };

/* ---- 样子：一个形状、两只眼睛。眼睛就是光标站起来分成的两道；形状和颜色都是平的，颜色取自「花园与陶器」的 24 色 ---- */
const COL6 = ["#D75F54", "#DF8055", "#DFAD48", "#8F9C4F", "#397C62", "#519EA7", "#477B99", "#6484CF", "#515591", "#744F85", "#A44950", "#AD7158"];
const N6 = 120, pol6 = f => Array.from({ length: N6 }, (_, i) => { const a = i / N6 * Math.PI * 2 - Math.PI / 2, r = f(a) * 94; return [Math.cos(a) * r, Math.sin(a) * r]; });
const cut6 = d => { const p = document.createElementNS("http://www.w3.org/2000/svg", "path"); p.setAttribute("d", d); const l = p.getTotalLength(); return Array.from({ length: N6 }, (_, i) => { const q = p.getPointAtLength(i / N6 * l); return [q.x, q.y]; }); };
/* n 片花瓣：n 个圆并在一起的外沿 */
const pet6 = (n, c, R, k) => pol6(a => { const m = ((a + Math.PI / 2 + (n === 4 ? 0 : Math.PI / n)) % (2 * Math.PI / n) + 2 * Math.PI / n) % (2 * Math.PI / n) - Math.PI / n; return (c * Math.cos(m) + Math.sqrt(Math.max(0, R * R - c * c * Math.sin(m) ** 2))) * k; });
const SHP6 = [
  [["圆", "Disc", "円"], pol6(() => .98), -16], [["四瓣", "Clover", "四つ葉"], pet6(4, .594, .5, .95), -8],
  [["方", "Tile", "四角"], pol6(a => .83 / Math.pow(Math.pow(Math.abs(Math.cos(a)), 4.5) + Math.pow(Math.abs(Math.sin(a)), 4.5), 1 / 4.5)), -18], [["陶罐", "Pot", "つぼ"], cut6("M0-92H36Q46-92 43-81C37-60 90-44 90 10C90 58 60 92 28 92H-28C-60 92-90 58-90 10C-90-44-37-60-43-81Q-46-92-36-92Z"), 2],
  [["花", "Bloom", "花"], pet6(8, .72, .3, 1.02), -10], [["叶", "Leaf", "葉"], cut6("M0-102C60-74 86-16 60 42C46 74 24 92 0 98C-24 92-46 74-60 42C-86-16-60-74 0-102Z"), -4],
  [["六角", "Cell", "六角"], cut6("M0-97Q6-97 12-93L75-57Q87-50 87-36V36Q87 50 75 57L12 93Q0 100-12 93L-75 57Q-87 50-87 36V-36Q-87-50-75-57L-12-93Q-6-97 0-97Z"), -16], [["石子", "Pebble", "小石"], pol6(a => .95 + .06 * Math.cos(2 * a + .5) + .045 * Math.cos(3 * a - 1)), -16]
];
const d6 = p => { let s = ""; for (let i = 0; i < N6; i++) { const a = p[i], b = p[(i + 1) % N6], m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; s += i ? `Q${a[0].toFixed(1)} ${a[1].toFixed(1)} ${m[0].toFixed(1)} ${m[1].toFixed(1)}` : `M${m[0].toFixed(1)} ${m[1].toFixed(1)}`; } return s + `Q${p[0][0].toFixed(1)} ${p[0][1].toFixed(1)} ${((p[0][0] + p[1][0]) / 2).toFixed(1)} ${((p[0][1] + p[1][1]) / 2).toFixed(1)}Z`; };
const eye6 = c => { const [r, g, b] = [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16) / 255); return .299 * r + .587 * g + .114 * b < .47 ? "#fffaf2" : "#2a2420"; };
/* 名字给的样子：同一个名字总是同一个 */
const born6 = n => { let h = 48; for (const ch of n) h = (h * 31 + ch.codePointAt(0)) >>> 0; return n ? { face: h % 8, col: (h >>> 5) % 12 } : { face: 0, col: 11 }; };
const has6 = () => !!F().k6 && F().k6.face != null;
function FACE6(f = K6().face ?? 0, c = K6().col) {
  if (f === "img") return `<img alt="" src="${K6().img}">`; const s = SHP6[f], h = COL6[c];
  return `<svg viewBox="-104 -104 208 208" aria-hidden="true"><path d="${d6(s[1])}" fill="${h}"/><g fill="${eye6(h)}" transform="translate(0 ${s[2]})"><rect x="-26.500" y="-20" width="11" height="40" rx="5.500"/><rect x="15.500" y="-20" width="11" height="40" rx="5.500"/></g></svg>`;
}
/* 挑样子：八个形状、十二种颜色、或自己的图片。仪式里和设置里是同一排 */
const PICK6 = () => `<div class="k6sh" role="radiogroup" aria-label="${LRAW("形状", "Shape", "形")}">${SHP6.map((s, i) => `<button role="radio" data-a="k6face" data-v="${i}" aria-checked="${K6().face === i}" aria-label="${LRAW(...s[0])}"><svg viewBox="-104 -104 208 208" aria-hidden="true"><path d="${d6(s[1])}"/></svg></button>`).join("")}<label class="k6up" title="${LRAW("用一张图片", "Use a picture", "画像を使う")}">${I("img")}<input type="file" accept="image/*" id="k6file" aria-label="${LRAW("用一张图片", "Use a picture", "画像を使う")}"></label></div><div class="k6co" role="radiogroup" aria-label="${LRAW("颜色", "Colour", "色")}">${COL6.map((c, i) => `<button role="radio" data-a="k6col" data-v="${i}" aria-checked="${K6().col === i}" aria-label="${LRAW(`颜色 ${i + 1}`, `Colour ${i + 1}`, `色 ${i + 1}`)}" style="--c:${c}"></button>`).join("")}</div>`;

/* ---- 说话的样子：同一句话三种说法；挑了以后，它接下来就这么说 ---- */
const STYLE6 = () => [
  [LRAW("直接", "Direct", "率直"), LRAW("还差两样没定，先定哪样？", "Two things left to settle. Which first?", "未定は 2 つ。どちらから決めますか？")],
  [LRAW("温和", "Gentle", "おだやか"), LRAW("慢慢来，还有两件事没定，先看哪件？", "No rush. Two things are still open. Which shall we look at?", "あわてなくて大丈夫。あと 2 つ、どちらから見ましょうか？")],
  [LRAW("活泼", "Lively", "気さく"), LRAW("只剩最后两件啦！先挑哪个？", "Only two to go! Which one do we grab?", "残りはあと 2 つ！どっちからいきます？")]
];
const DEMO6 = () => LRAW("我在做一个社区放映会，这周六有一场。平时写东西多，能写清楚的事就不想开会。", "I run a neighbourhood film night, and there's one this Saturday. I write a lot, and I'd rather not meet about things that can be written down.", "地域の上映会をやっていて、今週土曜に 1 回あります。ふだんは文章を書くことが多く、書いて済むことで会議はしたくありません。");
const split6 = t => t === DEMO6() ? [LRAW("在做社区放映会，这周六有一场", "Runs a neighbourhood film night, with one this Saturday", "地域の上映会を運営。今週土曜に 1 回ある"), LRAW("平时写东西多", "Writes a lot", "ふだん文章を書くことが多い"), LRAW("能写清楚的事，不约会议", "Prefers writing to meetings when writing will do", "書いて済むことは会議にしない")] : t.split(/[。！？!?\n]+|\.\s+/).map(x => x.trim().replace(/\.$/, "")).filter(Boolean);
const kept6 = () => (K6().nm ? (K6().intro ? [K6().intro] : []) : K6().keep || []).filter((_, i) => !K6().off.includes(i));
const NAMES6 = () => S.lang === "zh" ? ["阿笺", "小舟", "栗子", "望山"] : S.lang === "ja" ? ["つむぎ", "ソラ", "こはる", "ミナト"] : ["Juno", "Wren", "Pip", "Moss"];
const TAKEN6 = () => ROLES().slice(1).some(r => r[0].toLowerCase() === K6().name.trim().toLowerCase());
const by6 = (...v) => v[K6().style], who6 = () => K6().call ? esc(K6().call) : "";
const SAY6 = {
  name: () => [LRAW("你好。", "Hello.", "こんにちは。"), LRAW("我刚到这儿，还没有名字。", "I just got here. I don't have a name.", "来たばかりで、まだ名前がありません。"), LRAW("你想叫我什么？", "What will you call me?", "なんと呼びますか？")],
  form: () => K6().name ? [LRAW("有了名字，也就有了样子。", "With a name comes a shape.", "名前をもらって、姿ができました。")] : [LRAW("名字不急，先给我一个样子。", "The name can wait. Give me a shape for now.", "名前はあとで。まずは姿をください。")],
  voice: () => [LRAW("我该怎么说话？", "How should I talk?", "どんなふうに話しましょう？")],
  you: () => [by6(LRAW("该你了，怎么称呼？", "Your turn. What do I call you?", "次はあなたの番です。お名前は？"), LRAW("那你呢？我该怎么称呼你？", "And you? What would you like to be called?", "あなたのことは、どうお呼びすればいいですか？"), LRAW("轮到你啦，怎么叫你？", "Now you! What do I call you?", "今度はあなた！なんて呼べばいい？"))],
  about: () => [(who6() ? who6() + LRAW("，", ". ", "さん、") : "") + by6(LRAW("说说你自己。", "Tell me about yourself.", "自己紹介をお願いします。"), LRAW("愿意的话，跟我说说你吧。", "If you like, tell me a little about you.", "よければ、あなたのことを聞かせてください。"), LRAW("快跟我讲讲你！", "So, who are you?", "あなたのこと、教えて！"))],
  keep: () => [by6(LRAW("记住了。", "Got it.", "覚えました。"), LRAW("我都记下了，谢谢你。", "I've noted all of it. Thank you.", "すべて覚えました。ありがとうございます。"), LRAW("记住啦！", "All noted!", "ばっちり覚えました！"))],
  end: () => []
};

/* ---- 台上：单独一层，不跟着页面重画，字和形状才能一路连着走 ---- */
const ST6 = { el: null, s: "", t: [], raf: 0, pts: null };
const FLOW6 = ["name", "form", "voice", "you", "about", "keep", "end"], EQ6 = "cubic-bezier(.22,1,.36,1)";
{
  const q = s => $(s, ST6.el), later = (f, ms) => { const id = setTimeout(() => { ST6.el && f(); }, still() ? 0 : ms); ST6.t.push(id); return id; }, hush = () => { ST6.t.forEach(clearTimeout); ST6.t = []; };
  /* 它说的话：新字一个个清楚起来，带一点柔边；前一句先淡掉 */
  const line = t => { const n = q(".k6say"), w = document.createElement("span"); w.className = "k6ln"; let i = 0; for (const ch of t.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")) { const c = document.createElement("span"); c.textContent = ch; c.style.setProperty("--i", i++); w.append(c); } $$(".k6ln", n).forEach(o => { if (still()) return o.remove(); o.classList.add("bye"); setTimeout(() => o.remove(), 260); }); n.append(w); };
  const speak = (l, done, fast) => { if (fast || still()) { if (l.length) line(l.at(-1)); return done?.(); } let at = 0; l.forEach((t, i) => { later(() => line(t), at); at += i < l.length - 1 ? 620 + [...t].length * 62 : 0; }); done && later(done, at + 420); };

  /* 大字：真的输入框透明地盖在上面，看见的是一个个字和那个方块光标 */
  const giant = (id, v, lb) => `<div class="k6G" data-g="${id}"><span class="m" aria-hidden="true"></span><input id="${id}" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="40" value="${esc(v)}" aria-label="${lb}"></div>`;
  const mirror = (g, quiet) => { const f = $("input", g), m = $(".m", g), next = [...f.value], old = $$("i", m), pos = f === document.activeElement ? [...f.value.slice(0, f.selectionStart)].length : next.length; let k = 0; while (k < old.length && k < next.length && old[k].textContent === next[k]) k++; old.slice(k).forEach(n => n.remove()); $(".k6c", m)?.remove();
    next.slice(k).forEach((ch, j) => { const n = document.createElement("i"); n.textContent = ch; if (!quiet && !still()) { n.className = "in"; n.style.animationDelay = j * 40 + "ms"; } m.append(n); });
    const car = document.createElement("b"); car.className = "k6c"; m.insertBefore(car, m.childNodes[pos] || null); g.style.setProperty("--k", 1); const w = m.offsetWidth, W0 = g.clientWidth; if (w > W0) g.style.setProperty("--k", Math.max(.28, W0 / w).toFixed(3)); };

  /* 样子：点一圈，从一个形状化成另一个 */
  const paint = p => { ST6.pts = p; q(".k6fig path")?.setAttribute("d", d6(p)); };
  const tint = () => { const x = K6(), h = x.face === "img" ? "#AD7158" : COL6[x.col], f = q(".k6fig"); ST6.el.style.setProperty("--c", h); f.style.setProperty("--eye", eye6(h)); f.style.setProperty("--ey", (SHP6[x.face]?.[2] ?? 0) + "px"); f.classList.toggle("img", x.face === "img"); $("img", f)?.remove(); if (x.face === "img") f.insertAdjacentHTML("beforeend", `<img alt="" src="${x.img}">`); };
  const morph6 = (to, ms = 760) => { cancelAnimationFrame(ST6.raf); const a = ST6.pts || SHP6[0][1], t0 = performance.now(), end = () => paint(to); if (still()) return end(); const e = t => 1 - Math.pow(1 - t, 4) * Math.cos(t * 5.2); const step = now => { const t = Math.min(1, (now - t0) / ms); if (t >= 1 || !ST6.el) return ST6.el && end(); const k = e(t); paint(a.map((p, i) => { const d = Math.min(1, Math.max(0, k)) + (k > 1 ? k - 1 : 0); return [p[0] + (to[i][0] - p[0]) * d, p[1] + (to[i][1] - p[1]) * d]; })); ST6.raf = requestAnimationFrame(step); }; ST6.raf = requestAnimationFrame(step); setTimeout(() => ST6.el && ST6.pts !== to && performance.now() - t0 > ms + 200 && end(), ms + 260); };
  const look = (x, y) => { const g = q(".k6fig .ey"); if (!g) return; const r = q(".k6fig").getBoundingClientRect(), dx = x - r.left - r.width / 2, dy = y - r.top - r.height / 2, d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / 260) * 13; g.style.setProperty("--lx", dx / d * k + "px"); g.style.setProperty("--ly", dy / d * k * .8 + "px"); };
  const glance = n => { const r = n?.getBoundingClientRect(); r && look(r.left + r.width / 2, r.top + r.height / 2); };

  /* 光标离开那行字：先沉一下，沿弧线过去，路上站起来；到了分成两道，就是眼睛；身子从眼睛后面长出来 */
  const birth = () => {
    const f = q(".k6fig"), c = q(".k6G .k6c"), x = K6(); tint(); paint(SHP6[x.face === "img" ? 0 : x.face][1]); f.classList.remove("off");
    if (still() || !c) { c?.remove(); ST6.el.classList.add("tint"); return f.classList.add("eyes", "two", "on"); }
    const a = c.getBoundingClientRect(), b = ST6.el.getBoundingClientRect(), r = f.getBoundingClientRect(), s = r.width / 208, w = 11 * s, h = 40 * s, X = r.left + r.width / 2 - b.left, Y = r.top + r.height / 2 - b.top + (SHP6[x.face]?.[2] ?? 0) * s, d = document.createElement("div"); d.className = "k6sp"; ST6.el.append(d); c.style.visibility = "hidden";
    const x0 = a.left - b.left, y0 = a.top - b.top, K = []; for (let i = 0; i <= 24; i++) { const t = i / 24, u = t < .16 ? 0 : (t - .16) / .84, z = u * u * (3 - 2 * u), g = Math.min(1, Math.max(0, (u - .12) / .6)), g2 = g * g * (3 - 2 * g), W = a.width + (w - a.width) * g2, H = a.height + (h - a.height) * g2, cx = x0 + a.width / 2 + (X - x0 - a.width / 2) * z, cy = y0 + a.height / 2 + (Y - y0 - a.height / 2) * z - Math.sin(Math.PI * z) * 70 + (t < .16 ? Math.sin(t / .16 * Math.PI) * 9 : 0); K.push({ left: cx - W / 2 + "px", top: cy - H / 2 + "px", width: W + "px", height: H + "px", borderRadius: g2 * w / 2 + "px", offset: t }); }
    d.animate(K, { duration: 1050, fill: "forwards", easing: "linear" }).onfinish = () => { if (!ST6.el || !d.isConnected) return; f.classList.add("eyes"); d.remove(); later(() => f.classList.add("two"), 60); later(() => { f.classList.add("on"); ST6.el.classList.add("tint"); }, 520); };
  };

  /* 每一幕台上放什么 */
  const SLOT = {
    name: () => giant("k6name", K6().name, LRAW("助理的名字", "The assistant's name", "アシスタントの名前")) + `<div class="k6u"><button data-a="k6roll">${LRAW("想不出来", "I can't think of one", "思いつかない")}</button><span class="k6dup" role="status" ${TAKEN6() ? "" : "hidden"}>${LRAW("已经有一个角色也叫这个", "A role already has this name", "同じ名前の役割があります")}</span></div>`,
    form: () => `<div class="k6G small"><span class="m">${[...(K6().name || LRAW("助理", "Assistant", "アシスタント"))].map(c => `<i>${esc(c)}</i>`).join("")}<b class="k6c"></b></span></div>`,
    voice: () => `<div class="k6V" role="radiogroup" aria-label="${LRAW("说话的样子", "Manner", "話し方")}">${STYLE6().map(([t, l], i) => `<button role="radio" data-a="k6style" data-v="${i}" aria-checked="${K6().style === i}"><small>${t}</small><span>${l}</span></button>`).join("")}</div>`,
    you: () => giant("k6call", K6().call, LRAW("怎么称呼你", "What to call you", "お名前")) + `<div class="k6u"><span>${LRAW("账号上写的是林禾，想换就改", "Your account says Lin He. Change it if you like", "アカウント名は林禾です。変えてもかまいません")}</span></div>`,
    about: () => `<textarea class="k6T" id="k6intro" rows="1" spellcheck="false" aria-label="${LRAW("你的自我介绍", "About you", "自己紹介")}" placeholder="${LRAW("做什么的，最近忙什么，有什么要我留意的", "What you do, what you're busy with, what I should keep in mind", "お仕事、最近のこと、気をつけてほしいこと")}">${esc(K6().intro)}</textarea>`,
    keep: () => `<div class="k6K">${(K6().nm ? [K6().intro] : K6().keep || []).map((t, j) => `<button data-a="k6drop" data-v="${j}" aria-pressed="${!K6().off.includes(j)}" style="--i:${j}">${esc(t)}</button>`).join("")}</div><div class="k6u"><span>${K6().nm ? LRAW("还没有可用的模型，先原样记下", "No model yet, so it's kept word for word", "モデルがまだないので、そのまま覚えます") : LRAW("不对的点一下去掉，以后在「记忆」里也能改", "Tap anything wrong to drop it. Memory has them too", "違うものは押して外せます。「メモリ」でも変えられます")}</span></div>`,
    end: () => `<div class="k6E">${[K6().name && [LRAW("我叫", "I am", "わたしは"), K6().name], K6().call && [LRAW("你是", "You are", "あなたは"), K6().call], [LRAW("认识于", "We met", "出会った日"), LRAW("12 月 2 日", "December 2", "12 月 2 日")]].filter(Boolean).map(([a, b], i) => `<div style="--i:${i}"><small>${a}</small><span>${esc(b)}</span></div>`).join("")}</div>`
  };
  const GO = { name: () => K6().name ? LRAW(`就叫${esc(K6().name)}`, `${esc(K6().name)} it is`, `${esc(K6().name)}にする`) : LRAW("以后再起", "Name it later", "あとで決める"), form: () => LRAW("就这样", "That's you", "これでいい"), voice: () => LRAW("就这么说", "Talk like that", "その話し方で"), you: () => K6().call ? LRAW("就这样叫", "Call me that", "それでお願い") : LRAW("先不说", "Not now", "今はいい"), about: () => K6().intro ? LRAW("说完了", "That's me", "以上です") : LRAW("以后再说", "Later", "あとで"), keep: () => LRAW("对，就这些", "That's right", "これで合っています"), end: () => LRAW("开始", "Begin", "始める") };
  const go6 = () => { const b = q(".k6go"); b.innerHTML = `${GO[ST6.s]()}<kbd class="kb" aria-hidden="true">↵</kbd>`; };
  ST6.go = go6; ST6.mirror = mirror; ST6.morph = i => { tint(); if (K6().face !== "img") morph6(SHP6[K6().face][1]); }; ST6.tint = tint; ST6.glance = glance;

  ST6.play = (s, o = {}) => {
    const el = ST6.el, was = ST6.s, x = K6(), slot = q(".k6slot"), fig = q(".k6fig"); hush(); $$(".k6sp", el).forEach(n => n.remove()); el.classList.remove("k6soar", "hush"); el.classList.toggle("tint", s !== "name" && !(s === "form" && was === "name")); ST6.s = x.sc = s; el.dataset.s = s;
    const put = () => { slot.innerHTML = SLOT[s](); slot.classList.remove("out"); const g = $(".k6G:not(.small)", slot), f = $("input,textarea", slot); if (f && kind() !== "phone") { f.focus({ preventScroll: true }); f.setSelectionRange?.(f.value.length, f.value.length); } if (g) mirror(g, 1); go6(); if (s === "voice") el.style.setProperty("--v", x.style); };
    if (s === "form") { if (x.face == null) Object.assign(x, born6(x.name)); }
    if (s === "you") x.call ||= LRAW("林禾", "Lin He", "林禾");
    const shape = !["name"].includes(s); if (shape && x.face == null) Object.assign(x, born6(x.name));
    fig.dataset.v = x.style; q(".k6pick").innerHTML = s === "form" ? PICK6() : ""; q(".k6pick").inert = s !== "form";
    if (s === "name" && was !== "name" && !o.now) { /* 开场：只有它在闪，然后才开口 */ put(); el.classList.add("hush"); later(() => el.classList.remove("hush"), 1700); later(() => speak(SAY6.name()), 900); fig.className = "k6fig off"; return; }
    if (s === "form" && was === "name") { /* 名字先落定，光标再走 */ const G = $(".k6G", slot); $(".k6u", slot)?.classList.add("gone"); $("input", G).disabled = true; $("input", G).blur(); G.classList.add("set"); $$(".k6ln", el).forEach(n => n.classList.add("bye")); el.classList.add("k6soar"); go6(); later(birth, 520); later(() => G.classList.add("small"), 600); later(() => { speak(SAY6.form()); el.classList.add("picked"); el.classList.remove("k6soar"); }, 2300); return; }
    if (s !== "form") el.classList.remove("picked"); else el.classList.add("picked");
    if (shape) { tint(); if (!ST6.pts || fig.classList.contains("off")) paint(SHP6[x.face === "img" ? 0 : x.face][1]); fig.classList.remove("off"); fig.classList.add("eyes", "two", "on"); }
    if (was && !still()) { slot.classList.add("out"); later(put, 230); } else put();
    speak(SAY6[s](), null, o.now); later(() => glance(q(".k6slot")), 420);
    if (s === "keep" && !x.keep) x.keep = split6(x.intro);
    if (s === "end") { fig.classList.add("bow"); later(() => fig.classList.remove("bow"), 1500); q(".k6say").replaceChildren(); }
  };
  /* 往下、往回 */
  ST6.next = () => { const x = K6(), i = FLOW6.indexOf(ST6.s); let n = FLOW6[i + 1]; if (n === "keep" && !x.intro) n = "end"; if (n === "keep") x.keep ||= x.nm ? [x.intro] : split6(x.intro); if (!n || n === "end" && !x.name && !x.call) return ST6.leave(); ST6.play(n); };
  ST6.back = () => { const i = FLOW6.indexOf(ST6.s); let n = FLOW6[i - 1]; if (ST6.s === "end" && !K6().intro) n = "about"; if (!n) { F().ob = 1; return draw(); } ST6.play(n, { now: 1 }); if (n === "name") q(".k6fig").className = "k6fig off"; };
  /* 走的时候，它缩小，落到下一步说话的那个位置 */
  ST6.leave = () => {
    const x = K6(), f = q(".k6fig"), r = has6() && !f.classList.contains("off") && f.getBoundingClientRect(), el = ST6.el; hush(); if (x.intro === DEMO6() && !F().obk) F().obt ||= LRAW("筹备周六的放映会", "Getting ready for Saturday's screening", "土曜の上映会の準備");
    ST6.el = null; ST6.s = ""; el.removeAttribute("id"); F().ob = 2; draw(); if (still()) return el.remove(); el.style.pointerEvents = "none"; const to = $(".obwho .who"); f.style.visibility = "hidden"; el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 520, easing: "ease-out" }).onfinish = () => el.remove(); if (!r || !to) return;
    const b = to.getBoundingClientRect(), n = document.createElement("div"); n.className = "k6fly"; n.innerHTML = FACE6(); Object.assign(n.style, { left: b.left + "px", top: b.top + "px", width: b.width + "px", height: b.height + "px" }); document.body.append(n); to.style.opacity = 0; const z = r.width / b.width, dx = r.left + r.width / 2 - b.left - b.width / 2, dy = r.top + r.height / 2 - b.top - b.height / 2;
    n.animate([{ transform: `translate(${dx}px,${dy}px) scale(${z})` }, { transform: `translate(${dx * .45}px,${dy * .45 - 60}px) scale(${1 + (z - 1) * .42})`, offset: .45 }, { transform: "none" }], { duration: 860, easing: EQ6 }).onfinish = () => { n.remove(); to.style.opacity = ""; land(to); };
  };
  ST6.mount = () => {
    if (ST6.el && ST6.lang === S.lang) return; const again = !!ST6.el; ST6.off(); const el = document.createElement("div"); el.id = "k6"; el.className = "k6"; el.setAttribute("role", "dialog"); el.setAttribute("aria-label", LRAW("认识一下", "Getting acquainted", "はじめまして"));
    el.innerHTML = `<div class="k6w"><button class="k6x" data-a="k6skip">${LRAW("以后再说", "Later", "あとで")}</button><div class="k6fig off" aria-hidden="true"><svg viewBox="-104 -104 208 208"><g class="lf"><g class="bd"><path/></g><g class="ey"><g class="bl"><rect class="l" x="-5.500" y="-20" width="11" height="40" rx="5.500"/><rect class="r" x="-5.500" y="-20" width="11" height="40" rx="5.500"/></g></g></g></svg></div><div class="k6pick"></div><div class="k6L"><p class="k6say" role="status"></p><div class="k6slot"></div></div><button class="bt p k6go" data-a="k6next"></button></div>`;
    $(".app").append(el); ST6.el = el; ST6.s = ""; ST6.lang = S.lang; ST6.pts = null; ST6.play(K6().sc, { now: again || K6().now });
  };
  ST6.off = () => { hush(); cancelAnimationFrame(ST6.raf); ST6.el?.remove(); ST6.el = null; ST6.s = ""; };
  { const d0 = draw; draw = function () { d0(); cur() === "first" && +F().ob === 1.1 ? ST6.mount() : ST6.off(); }; }

  document.addEventListener("pointermove", e => { if (ST6.el && !still() && ["form", "voice", "keep", "end"].includes(ST6.s)) look(e.clientX, e.clientY); });
  const keep6 = e => { const g = e.target.closest?.(".k6G"); if (!ST6.el || !g) return; mirror(g); };
  document.addEventListener("selectionchange", () => { const f = document.activeElement; if (ST6.el && f?.closest?.("#k6 .k6G")) mirror(f.closest(".k6G"), 1); });
  document.addEventListener("input", e => {
    const v = e.target.value; if (!ST6.el || !["k6name", "k6call", "k6intro"].includes(e.target.id)) return; const x = K6(); if (ST6.t.length) { hush(); ST6.el.classList.remove("hush"); if (ST6.s === "name") line(SAY6.name().at(-1)); }
    if (e.target.id === "k6name") { x.name = v.trim(); x.face = null; q(".k6dup").hidden = !TAKEN6(); } if (e.target.id === "k6call") x.call = v.trim(); if (e.target.id === "k6intro") { x.intro = v.trim(); x.keep = null; x.off = []; if (/[。.!?！？，,]$/.test(v)) nod(); }
    keep6(e); go6(); glance(e.target.closest(".k6slot"));
  });
  /* 你说完一句，它点一下头 */
  const nod = () => { if (still()) return; q(".k6fig .bd").animate([{ transform: "none" }, { transform: "translateY(7px) scaleY(.97)" }, { transform: "none" }], { duration: 420, easing: EQ6 }); q(".k6fig .bl").animate([{ transform: "scaleY(1)" }, { transform: "scaleY(.12)" }, { transform: "scaleY(1)" }], { duration: 260 }); };
  ST6.nod = nod;
  document.addEventListener("keydown", e => {
    if (!ST6.el || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return; const t = e.target, x = K6(), arrows = { ArrowRight: 1, ArrowLeft: -1 }[e.key], ud = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); return ST6.back(); }
    if (e.key === "Enter" && !e.shiftKey && !(t.closest?.("button") && t.closest(".k6x,.k6u,.k6K"))) { e.preventDefault(); e.stopPropagation(); return ST6.next(); }
    if (ST6.s === "form" && arrows) { e.preventDefault(); return A.k6face((((x.face === "img" ? 0 : x.face) ?? 0) + arrows + 8) % 8); }
    if (ST6.s === "form" && ud) { e.preventDefault(); return A.k6col((x.col + ud + 12) % 12); }
    if (ST6.s === "voice" && (ud || /^[1-3]$/.test(e.key))) { e.preventDefault(); return A.k6style(ud ? (x.style + ud + 3) % 3 : +e.key - 1); }
  }, true);
}
const upd6 = () => { $$(".k6sh [role=radio]").forEach((n, i) => n.setAttribute("aria-checked", K6().face === i)); $$(".k6co [role=radio]").forEach((n, i) => n.setAttribute("aria-checked", K6().col === i)); if (ST6.el) return ST6.morph(); const h = $(".k6hd .k6f"); if (h) { h.innerHTML = FACE6(); h.classList.remove("none"); if (!still()) h.animate([{ transform: "scale(.9)" }, { transform: "scale(1.03)" }, { transform: "none" }], { duration: 320 }); } foot(); };
Object.assign(A, {
  k6next: () => ST6.next(), k6skip: () => { const x = K6(); x.name = ""; x.face = null; x.call = ""; x.intro = ""; ST6.leave(); },
  /* 想不出来：它自己把一个名字打出来，再按一次换一个 */
  k6roll: () => { const f = $("#k6name"), l = NAMES6(), n = l[(l.indexOf(K6().name) + 1) % l.length]; clearInterval(A.k6roll.t); let i = 0; const put = v => { f.value = v; f.dispatchEvent(new Event("input", { bubbles: true })); f.setSelectionRange(v.length, v.length); }; f.focus({ preventScroll: true }); if (still()) return put(n); put(""); A.k6roll.t = setInterval(() => { if (!f.isConnected || i >= [...n].length) return clearInterval(A.k6roll.t); put([...n].slice(0, ++i).join("")); }, 130); },
  k6face: v => { K6().face = +v; upd6(); }, k6col: v => { K6().col = +v; if (K6().face === "img" || K6().face == null) K6().face = 0; upd6(); },
  k6style: v => { K6().style = +v; if (ST6.el) { ST6.el.style.setProperty("--v", v); $(".k6fig").dataset.v = v; $$(".k6V [role=radio]").forEach((n, i) => n.setAttribute("aria-checked", i === +v)); $(`.k6V [data-v="${v}"]`)?.focus({ preventScroll: true }); ST6.nod(); } else { $(".k6set .k6V2").outerHTML = VOICE6(); $(`.k6V2 [data-v="${v}"]`)?.focus({ preventScroll: true }); } },
  k6drop: j => { const x = K6(), i = +j; x.off = x.off.includes(i) ? x.off.filter(y => y !== i) : [...x.off, i]; $(`#k6 [data-a=k6drop][data-v="${j}"]`).setAttribute("aria-pressed", !x.off.includes(i)); }
});
/* 图片只在这台电脑上用，缩成一个圆 */
document.addEventListener("change", e => { if (e.target.id !== "k6file" || !e.target.files[0]) return; const f = e.target.files[0], r = new FileReader(); r.onerror = () => toast(LRAW("这张图打不开，换一张", "That picture won't open. Try another", "この画像は開けません。別のものを選んでください")); r.onload = () => { const im = new Image(); im.onerror = r.onerror; im.onload = () => { K6().img = r.result; K6().face = "img"; upd6(); }; im.src = r.result; }; r.readAsDataURL(f); });

/* ---- 设置：名字和称呼。上面是它，下面是你；你的这几条和「记忆」里是同一份 ---- */
const VOICE6 = () => `<div class="k6V2" role="radiogroup" aria-label="${LRAW("说话的样子", "Manner", "話し方")}">${STYLE6().map(([t, l], i) => `<button role="radio" data-a="k6style" data-v="${i}" aria-checked="${K6().style === i}"><span class="b">${t}</span><span class="low">${l}</span>${K6().style === i ? I("check") : ""}</button>`).join("")}</div>`;
SET.know = () => {
  const x = K6(), field = (id, v, ph, lb) => `<input class="k6fi" id="${id}" autocomplete="off" maxlength="40" value="${esc(v)}" placeholder="${ph}" aria-label="${lb}">`;
  return `<div class="k6set"><div class="k6hd"><span class="k6f lg ${x.face == null ? "none" : ""}">${x.face == null ? "<i></i>" : FACE6()}</span><div class="k6hn"><input class="k6big" id="k6nm2" autocomplete="off" maxlength="40" value="${esc(x.name)}" placeholder="${LRAW("还没有名字", "No name yet", "名前はまだない")}" aria-label="${LRAW("助理的名字", "The assistant's name", "アシスタントの名前")}"><p class="low">${x.name ? LRAW("产品里到处都叫这个名字，@ 它也用这个。", "It goes by this everywhere, and you @ it by this name.", "どこでもこの名前で表示され、@ するときもこの名前です。") : LRAW("没起名字时叫「助理」。", "Until you name it, it's called Assistant.", "名前がないうちは「アシスタント」と呼びます。")}</p></div>${x.name || x.call ? "" : bt(LRAW("认识一下", "Get acquainted", "はじめまして"), "k6meet", "", "s")}</div>
    <div class="h2">${LRAW("样子", "Look", "姿")}</div><div class="k6pk">${PICK6()}</div>
    <div class="h2">${LRAW("说话的样子", "How it talks", "話し方")}</div>${VOICE6()}
    <div class="h2">${LRAW("你", "You", "あなた")}<span class="sp"></span>${bt(LRAW("在记忆里看", "See in Memory", "メモリで見る"), "open", "memory", "q s")}</div>
    <div class="set k6me"><div><span class="low">${LRAW("称呼", "Call me", "呼び方")}</span>${field("k6call2", x.call, LRAW("怎么称呼你", "What to call you", "お名前"), LRAW("怎么称呼你", "What to call you", "お名前"))}</div>${kept6().map((t, j) => `<div><span class="low">${j ? "" : LRAW("介绍", "About", "紹介")}</span><span style="flex:1">${esc(t)}</span></div>`).join("")}<div><span class="low">${kept6().length ? "" : LRAW("介绍", "About", "紹介")}</span>${field("k6add", "", LRAW("再说一句", "Add something", "ひとこと追加"), LRAW("再说一句", "Add something", "ひとこと追加"))}</div></div></div>`;
};
A.k6meet = () => { F().k6 = null; obAt({ ob: 1.1 }); };

/* 设置里改了就算数：回车或离开，能撤销 */
document.addEventListener("focusout", e => { const x = F().k6, id = e.target.id, v = e.target.value?.trim(); if (!x) return;
  if (id === "k6nm2" && v !== x.name) { const was = x.name; x.name = v; draw(); toast(v ? LRAW(`以后就叫${esc(v)}`, `It's ${esc(v)} from now on`, `これからは${esc(v)}です`) : LRAW("改回「助理」了", "Back to Assistant", "「アシスタント」に戻しました"), () => { x.name = was; draw(); }); }
  if (id === "k6call2" && v !== x.call) { const was = x.call; x.call = v; draw(); toast(LRAW("记住了", "Saved", "覚えました"), () => { x.call = was; draw(); }); }
  if (id === "k6add" && v) { x.keep = [...(x.nm && x.intro ? [x.intro] : x.keep || []), v]; x.nm = 0; draw(); toast(LRAW("记住了", "Saved", "覚えました"), () => { x.keep = x.keep.slice(0, -1); draw(); }); } });
document.addEventListener("keydown", e => { if (["k6nm2", "k6call2", "k6add"].includes(e.target.id) && e.key === "Enter" && !e.isComposing) { e.preventDefault(); e.target.blur(); } });

/* ---- 到处换名字：输入框里也是跟它说 ---- */
{ const f0 = foot; foot = function (...a) { f0(...a); const n = F().k6?.name, t = $("#say"); if (n && t && S.tag === null && /^(发消息|Message, @|メッセージ)/.test(t.placeholder)) t.placeholder = kind() === "phone" ? LRAW(`跟${n}说`, `Message ${n}`, `${n}に話す`) : LRAW(`跟${n}说，@ 角色或材料，/ 命令`, `Message ${n}, @ a role or material, / for commands`, `${n}に話す（@ で相手、/ でコマンド）`); }; }

/* ---- 记忆里的「关于你」：称呼、自我介绍，和以后对话里记下的人和说法 ---- */
{
  const day = () => LRAW("第一次打开时说的 · 12 月 2 日", "Said when you first opened it · December 2", "初回に入力 · 12 月 2 日");
  A.m4add({
    t: () => ({ y0: { t: LRAW(`称呼${K6().call}`, `Call them ${K6().call}`, `${K6().call}さんと呼ぶ`), you: 1, said: "", at: day() }, ...Object.fromEntries(kept6().slice(0, 8).map((t, i) => ["y" + (i + 1), { t, you: 1, said: K6().intro, at: day() }])),
      y9: { t: LRAW("小满管露台布置", "Xiaoman handles the terrace setup", "小満さんはテラス設営の担当"), said: LRAW("露台的事找小满。", "Ask Xiaoman about the terrace.", "テラスのことは小満さんに。"), at: LRAW("12 月 11 日 · 露台布置", "December 11 · Terrace setup", "12 月 11 日 · テラス設営") } }),
    c: () => !F().k6 || !(K6().call || kept6().length) ? [] : [{ id: "k6", n: LRAW("关于你", "About you", "あなたについて"), it: [K6().call && "y0", ...kept6().slice(0, 8).map((_, i) => "y" + (i + 1)), K6().later && "y9"].filter(Boolean),
      what: [LRAW("怎么称呼你、你是谁，常提到的人和说法。", "What to call you, who you are, and the people and terms you mention.", "呼び方、あなたのこと、よく出てくる人や言い方。"), LRAW("每次对话开始时。", "At the start of every conversation.", "会話を始めるたび。")],
      cfg: `<div class="m4sc"><span>${LRAW("每次都参考", "Use every time", "毎回参照")}</span>${sw(!F().k6off, "set", "k6off=!", LRAW("每次都参考", "Use every time", "毎回参照"))}</div>` }]
  });
}

/* ---- 屏 ---- */
{
  { const t0 = A.topic; A.topic = i => { ST6.off(); F().k6 = null; F().k6off = ""; ["y0", "y1", "y2", "y3", "y9"].forEach(k => { F()["f4" + k] = 0; F()["s4" + k] = ""; }); t0(i); }; }
  const nm = () => NAMES6()[0], me = () => LRAW("林禾", "Lin He", "林禾"), seed = (o = {}) => { F().k6 = null; Object.assign(K6(), { name: nm(), ...born6(nm()), call: me() }, o); };
  const full = (o = {}) => seed({ intro: DEMO6(), keep: split6(DEMO6()), ...o });
  const sc = (s, f, now = 1) => () => { f(); Object.assign(K6(), { sc: s, now }); obAt({ ob: 1.1 }); };
  const blank = (o = {}) => { F().k6 = null; Object.assign(K6(), o); };
  const at = id => TOPICS().find(t => t.id === id).run();
  const wide4 = () => ["y0", "y1", "y2", "y3"].forEach(k => { F()["s4" + k] = "all"; });
  batch("117-6", () => ({ n: LRAW("认识一下", "Getting acquainted", "はじめまして"), s: [
    ["k6-name", LRAW("只剩光标在闪", "Only the cursor is left", "カーソルだけが残る"), LRAW("开场那行字退下去，末尾的光标留着。它就是助理，先开口，请你起名", "The opening wordmark steps back and its cursor stays. That's the assistant, asking for a name", "オープニングの文字が消え、カーソルだけが残る。それがアシスタント。名前をたずねる"), sc("name", blank, 0)],
    ["k6-named", LRAW("名字打上去", "The name goes up", "名前が入る"), LRAW("和开场一样大的字，光标跟在后面。想不出来，它自己打一个", "Set as large as the opening, with the cursor after it. Stuck? It types one itself", "オープニングと同じ大きさ。思いつかなければ、自分で打って見せる"), sc("name", () => blank({ name: nm() }))],
    ["k6-form", LRAW("它有了样子", "It takes shape", "姿ができる"), LRAW("光标离开那行字，站起来，分成两只眼睛，再长出身子。形状和颜色由名字来，想换就换", "The cursor leaves the line, stands up, parts into two eyes and grows a body. The name gives the shape and colour; change either", "カーソルが立ち上がり、二つの目になり、体ができる。形と色は名前から。変えてもよい"), sc("form", () => seed({ call: "" }))],
    ["k6-voice", LRAW("怎么说话", "How it talks", "話し方"), LRAW("同一句话三种说法，停在哪句，哪句对上焦；它的动作也跟着变", "One line said three ways. The one you're on comes into focus, and it moves to match", "同じ一言を 3 通り。選んだ行に焦点が合い、動きも変わる"), sc("voice", () => seed({ call: "", style: 1 }))],
    ["k6-you", LRAW("轮到你", "Your turn", "あなたの番"), LRAW("你的名字用一样大的字，它在旁边看着", "Your name is set just as large, while it looks on", "あなたの名前も同じ大きさで。そばで見ている"), sc("you", () => seed({ style: 1 }))],
    ["k6-intro", LRAW("说说自己", "About yourself", "自己紹介"), LRAW("直接写在底上，没有框。说完一句，它点一下头", "Written straight on the page, no box. It nods at the end of each sentence", "枠はなく、そのまま書く。一文ごとにうなずく"), sc("about", () => seed({ style: 1, intro: DEMO6() }))],
    ["k6-keep", LRAW("记住了什么", "What it kept", "覚えたこと"), LRAW("只留下记住的几句，不对的点一下划掉", "Only what it kept stays. Tap a line to strike it", "覚えたことだけが残る。違うものは押して消す"), sc("keep", () => full({ style: 1 }))],
    ["k6-end", LRAW("认识了", "Acquainted", "出会い"), LRAW("像片尾一样写上：我叫谁、你是谁、哪天认识", "Set like closing credits: who I am, who you are, the day we met", "エンドロールのように。わたしの名前、あなたの名前、出会った日"), sc("end", () => full({ style: 1 }))],
    ["k6-next", LRAW("接着办事", "On to the work", "そのまま作業へ"), LRAW("它缩小，落到下一步说话的位置；你提到的事已经写进输入框", "It shrinks into place beside the next question. What you mentioned is already in the box", "小さくなって次の質問の横へ。話に出たことが入力欄に入っている"), () => { full({ style: 1 }); obAt({ ob: 2, obt: LRAW("筹备周六的放映会", "Getting ready for Saturday's screening", "土曜の上映会の準備") }); }],
    ["k6-chat", LRAW("以后就叫这个名字", "That's its name now", "これからはこの名前"), LRAW("对话、输入框、设置，原来写「助理」的地方都换成名字和样子", "Conversations, the input and Settings show its name and shape instead of Assistant", "会話、入力欄、設定の「アシスタント」が名前と姿に変わる"), () => { full({ style: 1 }); chatAt(); }],
    ["k6-speak", LRAW("主动来说时", "When it speaks up", "自分から伝えるとき"), LRAW("输入框上方那枚小条，也是它的样子和名字", "The strip above the input carries its shape and name too", "入力欄の上の表示も、この姿と名前"), () => { full({ style: 1 }); at("p5-come"); }],
    ["k6-set", LRAW("在设置里改", "In Settings", "設定で変更"), LRAW("上面是它，下面是你。改了就生效，能撤销", "It on top, you below. Changes apply at once, with undo", "上がアシスタント、下があなた。すぐ反映、元に戻せる"), () => { full({ style: 1 }); one("set:know"); }],
    ["k6-rename", LRAW("对话里改名", "Renamed in conversation", "会話で改名"), LRAW("说一句就改，当场能撤销；样子不跟着变", "Say so and it changes, with undo. The shape stays", "ひとことで変わり、元に戻せる。姿はそのまま"), () => { full({ style: 1, name: NAMES6()[1] }); sayAt(LRAW(`以后叫你${NAMES6()[1]}`, `I'll call you ${NAMES6()[1]} from now on`, `これからは${NAMES6()[1]}と呼ぶね`), `${LRAW(`好，以后我就叫${NAMES6()[1]}。`, `Done. I'm ${NAMES6()[1]} now.`, `はい、これからは${NAMES6()[1]}です。`)} ${bt(LRAW("改回去", "Change back", "元に戻す"), "k6back", "", "s q")}`); }],
    ["k6-mem", LRAW("记忆里的「关于你」", "About you in Memory", "メモリの「あなたについて」"), LRAW("称呼和介绍是普通记忆，和设置里是同一份；以后记下的人和说法也在这", "What to call you and your introduction are ordinary memories, the same ones Settings shows", "呼び方と自己紹介は普通のメモリで、設定と同じもの。あとで覚えた人もここに"), () => { full({ later: 1 }); A.m4go({ s4y0: "all", s4y1: "all", s4y2: "all", s4y3: "all" }); wide4(); }],
    ["k6-nomodel", LRAW("没有模型", "No model", "モデルなし"), LRAW("照样能走完；介绍先原样记下", "It all still works. Your introduction is kept word for word", "最後まで進める。自己紹介は書いたまま覚える"), sc("keep", () => seed({ style: 1, intro: DEMO6(), nm: 1, keep: [DEMO6()] }))],
    ["k6-dup", LRAW("和角色重名", "Same name as a role", "役割と同じ名前"), LRAW("提醒一句，不拦", "A note, not a block", "知らせるだけで止めない"), sc("name", () => blank({ name: LRAW("编辑", "Editor", "編集") }))],
    ["k6-skip", LRAW("跳过了", "Skipped", "飛ばした"), LRAW("还是叫助理，不催；想认识时在设置里重来一遍", "It stays Assistant and doesn't nag. Start it again from Settings", "アシスタントのまま。催促なし。設定からもう一度始められる"), () => { blank(); one("set:know"); }]
  ] }));
  A.k6back = () => { K6().name = nm(); S.msgs["doc:guide"][0].ack = LRAW(`改回来了，我还是${nm()}。`, `Changed back. I'm still ${nm()}.`, `元に戻しました。${nm()}のままです。`); draw(); talk(); };
}
