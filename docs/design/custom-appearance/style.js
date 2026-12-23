/* 风格配方 → 样式。没有一处把模型写的字符串当样式代码用：颜色、数字、枚举、路径各自校验后由这里拼。 */
const PARTS=["ground","nav","selected","band","card","input","button","primary"];
const FONTS={sans:'-apple-system,"PingFang SC","Microsoft YaHei",sans-serif',rounded:'ui-rounded,"SF Pro Rounded","Yuanti SC","PingFang SC",sans-serif',serif:'"Songti SC","Noto Serif CJK SC",Georgia,serif',kai:'"Kaiti SC","STKaiti",KaiTi,"Songti SC",serif',mono:'ui-monospace,Menlo,"PingFang SC",monospace'};
const HEX=/^#[0-9a-f]{6}$/i,PATH=/^[MmLlHhVvCcSsQqTtAaZz0-9 ,.\-]{1,600}$/;
const num=(v,a,b,d=a)=>typeof v==="number"&&isFinite(v)?Math.min(b,Math.max(a,v)):d;
const rgb=h=>[1,3,5].map(i=>parseInt(h.slice(i,i+2),16));
const hex=a=>"#"+a.map(v=>Math.round(Math.min(255,Math.max(0,v))).toString(16).padStart(2,"0")).join("");
const mix=(a,b,t)=>{const y=rgb(b);return hex(rgb(a).map((v,i)=>v+(y[i]-v)*t))};
const lum=h=>{const c=rgb(h).map(v=>v/255).map(v=>v<=.03928?v/12.92:((v+.055)/1.055)**2.4);return .2126*c[0]+.7152*c[1]+.0722*c[2]};
const ratio=(a,b)=>{const[x,y]=[lum(a),lum(b)].sort((m,n)=>n-m);return(x+.05)/(y+.05)};
const hue=h=>{const[r,g,b]=rgb(h).map(v=>v/255),M=Math.max(r,g,b),m=Math.min(r,g,b),d=M-m;if(d<.08)return null;return 60*(M===r?((g-b)/d+6)%6:M===g?(b-r)/d+2:(r-g)/d+4)};
const rgba=(h,a)=>`rgba(${rgb(h).join(",")},${+a.toFixed(3)})`;
const DECOR=["paper","ink","accent","ground","ink1","ink2","ink3"];
/* 往深（或往亮）推到够清楚，色相不变 */
function clear(c,bg,min,log,what){let o=c,to=lum(bg)>.35?"#000000":"#ffffff";for(let i=0;i<20&&ratio(c,bg)<min;i++)c=mix(c,to,.08);if(c!==o)log.push(`${what} ${o}→${c}`);return c}
function palette(r,mode,log){const p={...(r[mode]||{})};for(const k of ["paper","ground","ink","accent","wait","ok","bad"])if(!HEX.test(p[k]||""))throw Error(`${mode}.${k} 不是颜色`);
  const inks=(Array.isArray(p.inks)?p.inks:[]).filter(x=>HEX.test(x)).slice(0,3);inks.forEach((c,i)=>p["ink"+(i+1)]=c);
  p.ink=clear(p.ink,p.paper,7,log,mode+" 文字");p.accent=clear(p.accent,p.paper,4.5,log,mode+" 强调");for(const k of ["wait","ok","bad"])p[k]=clear(p[k],p.paper,4.5,log,mode+" "+k);
  const a=hue(p.accent),w=hue(p.wait);if(a!=null&&w!=null){const d=Math.min(Math.abs(a-w),360-Math.abs(a-w));if(d<30)log.push(mode+" 强调和等你太像")}
  return p}
function texture(t,p){const s=num(t.size,4,400,40),col=c=>p[DECOR.includes(c)?c:"ink"]||p.ink;let out="";
  if(t.noise){const n=t.noise,c=rgb(col(n.color)).map(v=>(v/255).toFixed(3)),fx=num(n.scale_x??n.scale,.002,1.5,.8),fy0=num(n.scale_y??n.scale,.002,1.5,.8),fy=Math.min(fx*5,Math.max(fx/5,fy0)),k=num(n.amount,0,1,.4);
    out+=`<filter id='n' x='0' y='0' width='100%' height='100%'><feTurbulence type='fractalNoise' baseFrequency='${fx} ${fy}' numOctaves='3' seed='${Math.round(num(n.seed,0,99,3))}' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 ${c[0]} 0 0 0 0 ${c[1]} 0 0 0 0 ${c[2]} 0 0 0 -4 ${(1.2+1.6*k).toFixed(2)}'/></filter><rect width='${s}' height='${s}' filter='url(#n)'/>`}
  for(const h of (Array.isArray(t.shapes)?t.shapes:[]).slice(0,24)){const f=h.fill?`fill='${col(h.fill)}'`:"fill='none'",k=h.stroke?`stroke='${col(h.stroke)}' stroke-width='${num(h.width,.2,40,1)}' stroke-linecap='round'`:"",o=`opacity='${num(h.alpha,0,1,1)}'`,rot=h.rotate?` transform='rotate(${num(h.rotate,-360,360,0)} ${s/2} ${s/2})'`:"",N=(v,d=0)=>+num(v,-400,800,d).toFixed(2);
    if(h.type==="circle")out+=`<circle cx='${N(h.cx)}' cy='${N(h.cy)}' r='${N(h.r,2)}' ${f} ${k} ${o}${rot}/>`;
    else if(h.type==="rect")out+=`<rect x='${N(h.x)}' y='${N(h.y)}' width='${Math.max(0,N(h.w,4))}' height='${Math.max(0,N(h.h,4))}' rx='${Math.max(0,N(h.rx))}' ${f} ${k} ${o}${rot}/>`;
    else if(h.type==="line")out+=`<path d='M${N(h.x1)} ${N(h.y1)}L${N(h.x2)} ${N(h.y2)}' ${k||`stroke='${p.ink}'`} ${o}${rot}/>`;
    else if(h.type==="path"&&PATH.test(h.d||""))out+=`<path d='${h.d}' ${f} ${k} ${o}${rot}/>`}
  return [`url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='${s}' height='${s}'>${out}</svg>`)}")`,s,[...new Set([t.noise?.color,...(t.shapes||[]).flatMap(h=>[h.fill,h.stroke])].filter(c=>c&&DECOR.includes(c)))].map(col)]}
function compile(r,mode){const log=[],p=palette(r,mode,log),col=(c,d)=>p[DECOR.includes(c)&&p[c]?c:d],tx={};
  for(const t of (r.textures||[]).slice(0,4))tx[t.id]=texture(t,p);
  const out={},txt={};
  for(const n of PARTS){const q=r.parts?.[n]||{},st={},def={ground:"ground",nav:"ground",selected:"paper",band:"accent",card:"paper",input:"paper",button:"paper",primary:"accent"}[n];
    let fill=col(q.fill,def),fa=num(q.fill_alpha,0,1,1);const base=n==="ground"?fill:mix(out.ground?._fill||p.ground,fill,fa);st._fill=base;
    let t=tx[q.texture],a=num(q.texture_alpha,0,1,.3),ink=n==="primary"?(ratio(p.paper,base)>=ratio(p.ink,base)?p.paper:p.ink):n==="band"?null:p.ink;
    if(ink&&ratio(ink,base)<4.5){const b=ratio("#ffffff",base)>ratio("#111111",base)?"#ffffff":"#111111";ink=b}
    if(t&&ink){const o=a;while(a>.04&&t[2].some(c=>ratio(ink,mix(base,c,a))<4.5))a=+(a-.04).toFixed(2);if(a<o)log.push(`${mode} ${n} 纹理 ${o}→${a}`)}
    st.color=ink||p.paper;st["background-color"]=n==="ground"?fill:rgba(fill,fa);
    if(t){st._tex={url:t[0],size:t[1],alpha:a,fade:["left","right","up","down"].includes(q.fade)?q.fade:null}}
    const rad=(Array.isArray(q.radius)?q.radius:[q.radius]).filter(v=>typeof v==="number").map(v=>num(v,0,n==="card"||n==="band"?60:300)+"px");
    st["border-radius"]=rad.length===8?rad.slice(0,4).join(" ")+" / "+rad.slice(4).join(" "):rad.slice(0,4).join(" ")||"0px";
    const k=q.stroke||{};st.border=num(k.width,0,6,0)?`${num(k.width,0,6)}px ${["solid","dashed","dotted","double"].includes(k.style)?k.style:"solid"} ${rgba(col(k.color,"ink"),num(k.alpha,0,1,1))}`:"0 solid transparent";
    st["box-shadow"]=n==="ground"?"none":(q.shadows||[]).slice(0,4).map(s=>`${s.inset===true?"inset ":""}${num(s.x,-24,24,0)}px ${num(s.y,-24,40,0)}px ${num(s.blur,0,80,0)}px ${num(s.spread,-24,24,0)}px ${rgba(col(s.color,"ink"),num(s.alpha,0,1,.2))}`).join(",")||"none";
    out[n]=st}
  const T=r.parts?.title||{};
  out.title={color:p.ink,"font-family":FONTS[T.font]||FONTS.sans,"font-weight":String(Math.round(num(T.weight,300,900,700)/100)*100),"letter-spacing":num(T.spacing,-.03,.2,0)+"em","text-shadow":(T.shadows||[]).slice(0,3).map(s=>`${num(s.x,-6,6,0)}px ${num(s.y,-6,6,0)}px ${num(s.blur,0,24,0)}px ${rgba(col(s.color,"accent"),num(s.alpha,0,1,.7))}`).join(",")||"none","border-bottom":T.underline?`${num(T.underline.width,0,8,2)}px ${["solid","dashed","dotted","double"].includes(T.underline.style)?T.underline.style:"solid"} ${col(T.underline.color,"accent")}`:"0 solid transparent"};
  out.body={"font-family":FONTS[r.body_font]||FONTS.sans};
  return{p,out,log}}
/* 退回给模型的问题：都是算出来的，不看图 */
function problems(r){const o=[];for(const m of ["light","dark"]){const {p}=compile(r,m),b=r.parts?.band||{},g=c=>p[DECOR.includes(c)?c:"ink"]||p.ink,f=mix(p.ground,p[DECOR.includes(b.fill)?b.fill:"accent"],num(b.fill_alpha,0,1,1)),t=(r.textures||[]).find(x=>x.id===b.texture),s=(t?.shapes||[]);if(!t)o.push(`${m}: band has no texture`);else if(!s.some(h=>[h.fill,h.stroke].some(c=>c&&ratio(mix(f,g(c),num(h.alpha,0,1,1)*num(b.texture_alpha,0,1,.3)),f)>1.35)))o.push(`${m}: the shapes on band texture "${t.id}" cannot be seen on band fill "${b.fill}"; use inks that contrast with the fill`);
  const a=hue(p.accent);for(const k of ["wait","bad"]){const h=hue(p[k]);if(a!=null&&h!=null&&Math.min(Math.abs(a-h),360-Math.abs(a-h))<30)o.push(`${m}: accent ${p.accent} looks like "${k}" ${p[k]}; keep the source color as a decorative ink and choose another accent from the source, or use a near-neutral ink`)}
  if(ratio(p.paper,p.ground)<1.04&&!num(r.parts?.card?.stroke?.width,0,6,0)&&!(r.parts?.card?.shadows||[]).length)o.push(`${m}: cards cannot be told apart from the ground`)}return o}
