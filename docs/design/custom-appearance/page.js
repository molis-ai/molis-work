/* 示意工作台，和顶上的切换。 */
const MOCK=`<nav data-p="nav"><b>Molis Work</b><i data-p="selected">今天</i><i>待办</i><i>文档</i><i>信息流</i><i>日程</i></nav><div class="m"><h4 data-p="title">周五的发布说明</h4><div class="band" data-p="band"></div><div class="two"><div class="card" data-p="card"><div class="st" data-c="wait">等你</div><p>发布说明写好了，发出去之前请看一眼标题。</p><div class="row"><span class="b" data-p="primary">确认发布</span><span class="b" data-p="button">先改改</span></div></div><div class="card" data-p="card"><strong>这周办过的</strong><div class="st" data-c="ok">整理会议纪要</div><div class="st" data-c="ok">更新价格表</div><div class="st" data-c="accent">正在比三家报价</div></div></div><div class="in" data-p="input">跟助理说点什么</div></div>`;
function paint(el,r,mode){const{p,out,log}=compile(r,mode);el.innerHTML=MOCK;el.dataset.p="ground";
  for(const e of [el,...el.querySelectorAll("[data-p]")]){const s=out[e.dataset.p];for(const k in s)if(k[0]!=="_")e.style.setProperty(k,s[k]);
    if(s._tex){const t=document.createElement("span");t.className="tex";const f=s._tex.fade;t.style.cssText=`background-image:${s._tex.url};background-size:${e.dataset.p==="band"&&s._tex.size>40?"auto 100%":s._tex.size+"px "+s._tex.size+"px"};opacity:${s._tex.alpha};`+(f?`-webkit-mask-image:linear-gradient(to ${f},#000 10%,transparent 90%);mask-image:linear-gradient(to ${f},#000 10%,transparent 90%)`:"");e.prepend(t)}}
  el.style.fontFamily=out.body["font-family"];for(const e of el.querySelectorAll("[data-c]"))e.style.color=p[e.dataset.c];return log}

const $ = s => document.querySelector(s), esc = t => String(t).replace(/[&<>"']/g, c => "&#" + c.charCodeAt(0) + ";");
const st = { id: LOOKS[location.hash.slice(1)] ? location.hash.slice(1) : "riso", rev: false, mode: "light" };
function draw() {
  const d = LOOKS[st.id], shown = st.rev && d.next ? d.next : d, r = shown.recipe;
  const log = paint($("#wb"), r, st.mode), { p } = compile(r, st.mode), page = compile(r, "light").p, root = document.documentElement.style;
  root.setProperty("--hb", page.ink); root.setProperty("--hf", page.paper);
  $("#say").innerHTML = Object.entries(LOOKS).map(([k, v]) => `<button id="s-${k}" data-id="${k}" aria-pressed="${k === st.id}">${esc(v.ask)}</button>`).join("");
  $("#more").innerHTML = (d.next ? `<button id="b-rev" data-rev aria-pressed="${st.rev}">接着说：${esc(d.next.ask)}</button>` : "") + `<span></span>`
    + [["light", "浅色"], ["dark", "深色"]].map(([m, t]) => `<button id="m-${m}" data-mode="${m}" aria-pressed="${m === st.mode}">${t}</button>`).join("");
  $("#info").innerHTML = `<p><b>${esc(r.name)}</b><br>${esc(r.idea)}</p><ul>${(r.signature || []).map(x => `<li>${esc(x.trait)}</li>`).join("")}</ul>`
    + `<p>用了 ${shown.seconds} 秒。和纸色的对比：文字 ${ratio(p.ink, p.paper).toFixed(1)}，强调 ${ratio(p.accent, p.paper).toFixed(1)}，等你 ${ratio(p.wait, p.paper).toFixed(1)}。${log.length ? `程序调过：${esc(log.join("；"))}` : "程序没有调整。"}</p>`;
}
document.addEventListener("click", e => {
  const b = e.target.closest("button"); if (!b) return;
  if (b.dataset.id) { st.id = b.dataset.id; st.rev = false; history.replaceState(null, "", "#" + st.id); }
  else if (b.dataset.mode) st.mode = b.dataset.mode; else st.rev = !st.rev;
  const id = b.id; draw(); document.getElementById(id)?.focus();
});
draw();
