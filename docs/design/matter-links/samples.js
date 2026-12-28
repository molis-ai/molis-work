(() => {
  // An extension of the riverside screening example in the whole-product design. Nothing leaves this page.
  const kinds = {
    folder: { name: "文件夹", icon: "folder", hue: "orange" },
    page: { name: "文稿", icon: "note", hue: "blue" },
    map: { name: "图片", icon: "image", hue: "green" },
    thread: { name: "讨论", icon: "message", hue: "mint" },
    mail: { name: "邮件", icon: "mail", hue: "orange" },
    grid: { name: "数据表", icon: "grid", hue: "green" },
    date: { name: "日程", icon: "calendar", hue: "red" },
    link: { name: "资料", icon: "link", hue: "purple" },
    denied: { name: "", icon: "lock", hue: "gray" }
  };
  const guideWithRoute = route => "这周六，我们在河畔草坪见。带上你的野餐垫，提前一点到，给自己留几分钟看看落日。\n\n入场时间\n17:30 开始签到，18:20 停止入场。第一场放映从 18:30 开始，约 90 分钟。\n\n怎么走\n" + route + "\n\n到了以后\n签到后可以领到一张节目单。靠近银幕的前两排留给坐在野餐垫上的观众，带了椅子的朋友请坐在后面。";
  const directory = {
    venue: { title:"场地资料", type:"folder", by:"项目目录 / 河畔放映会", when:"今天", children:["map","night","light"] },
    night: { title:"夜间照明", type:"folder", by:"项目目录 / 河畔放映会 / 场地资料", when:"周三", children:["lamps"] },
    staff: { title:"志愿者手册", type:"folder", by:"项目目录 / 河畔放映会", when:"昨天", children:["volunteers","shifts"] },
    park: { title:"公园通行指南", type:"folder", by:"已关联文件夹 / 河畔公园", when:"周二", children:["access","parking"] },
    activity: { title:"河畔放映会", type:"folder", by:"项目根目录", when:"今天", children:["guide","venue","staff","plan","seats","sound"] },
    lamps: { title:"沿线灯光开放时间", type:"page", by:"河畔公园运营组", when:"周三",
      text:"东门到草坪的灯光每天 17:10 亮起，22:00 关闭。周六请志愿者在散场后巡视一遍栈道。" },
    parking: { title:"周末临时停车区", type:"page", by:"河畔公园运营组", when:"周二",
      text:"西门停车场周六开放到 22:30。无障碍车位在入口左侧，旁边有通往园内的缓坡。" },
    reminder: { title:"观众入场提醒", type:"page", when:"10:32", by:"助理", note:"草稿", madeFor:"entry",
      text:"周六 17:30 起，请在河畔公园东门出示报名二维码签到。沿河边栈道往西走，经过服务亭后右转，步行约 5 分钟就到放映草坪。" },
    guide: {
      title: "周六入场指引", type: "page", when: "10:24", by: "一骏", note: "草稿",
      text: guideWithRoute("从公园南门入场，沿河边栈道走到放映草坪。志愿者会在入口举着绿色的小旗等你。")
    },
    map: {
      title: "东门入场路线图", type: "map", when: "10:08", by: "林夏", note: "东门入场.png",
      text: "从东门沿栈道向西走，经过服务亭后右转，就能看到放映草坪。步行约 5 分钟。"
    },
    letter: {
      title: "南门临时封闭通知", type: "mail", when: "09:38", by: "河畔公园运营组",
      text: "各位活动负责人，大家好！\n\n本周六南门外侧道路施工，全天暂停通行。请将观众签到点移至东门内侧，保留应急车道。西门的无障碍通道照常开放。\n\n现场指示牌会在周五下午更换，辛苦同步更新活动指引。\n\n河畔公园运营组"
    },
    light: {
      title: "东门的路灯会开到晚上十点", type: "thread", when: "昨天", by: "林夏", note: "现场协调",
      text: "东门那边的路灯我问过了，会开到晚上十点。散场也从这边走吧。",
      replies: [["一骏", "好，散场前我让两位志愿者去东门等。"], ["林夏", "从服务亭开始一路都有灯，我把白天拍的路线图发你。"]]
    },
    volunteers: {
      title: "给志愿者的行前提醒", type: "page", when: "昨天", by: "一骏", note: "草稿",
      text: "辛苦大家周六 16:30 在东门集合。领好胸牌和小旗，17:00 之前走一遍从入口到草坪的路。\n\n现场分工\n东门签到两人，栈道引路两人，放映区三人。请把无障碍通道的位置告诉需要的观众。\n\n最后一场结束后，记得把路标带回服务亭。"
    },
    shifts: {
      title: "志愿者排班表", type: "grid", when: "周二", by: "林夏", note: "现场协调",
      data: [["集合点", "负责人", "时间"], ["东门签到", "林夏、周舟", "16:30"], ["栈道转弯处", "苏青、李晓", "17:00"], ["放映草坪", "陈想、阿诚、小北", "17:15"]]
    },
    seats: {
      title: "第二场报名名单", type: "grid", when: "09:12", by: "陈想",
      data: [["场次", "已报名", "候补"], ["18:30", "106", "4"], ["20:15", "96", "0"]]
    },
    sound: {
      title: "放映前的设备联调", type: "date", when: "周一", by: "陈想",
      text: "12 月 26 日，星期六\n15:00 – 16:30　河畔放映草坪\n\n调试投影仪、两侧音箱和备用电源。确认屏幕底边能从最后一排看见。"
    },
    plan: {
      title: "周六河畔放映会执行方案", type: "page", when: "周一", by: "林夏", note: "第 3 版",
      text: "放映于 18:30 开始，预计现场有 200 位观众。\n\n入场准备\n周五上午发送观影指引，周六下午完成设备联调。东门签到处留 10 份纸质节目单。\n\n雨天安排\n周六中午看天气，如果降雨就把活动移到西侧小剧场，逐一联系报名的观众。"
    },
    access: {
      title: "西门无障碍通行说明", type: "link", when: "周二", by: "林夏", note: "公园通行指南",
      text: "从西门进园，到第一个岔路口左转，沿缓坡向草坪上方走。放映区西侧留有轮椅席位和陪同座位。"
    },
    terrace: {
      title: "露台借用时间确认", type: "mail", when: "周一", by: "一骏",
      text: "想和您确认一下，周六的活动结束后，我们能借用露台到晚上十点吗？场地主要用来收拾设备和暂存物料。"
    },
    lost: { title: "无权查看", type: "denied", when: "" }
  };
  const matters = [
    {id:"entry", name:"更新周六的入场指引", group:"现在", due:"明天 10:00 前", lead:"轮到你了",
      body:"南门临时施工，观众改从东门入场。记得在指引里补上到草坪的路线。", action:"继续写指引",
      links:["guide","letter","venue","reminder"], suggestions:[{id:"access",reason:"轮椅观众可从西门入场，指引中还没提到。"}]},
    {id:"team", name:"给志愿者发集合提醒", group:"现在", due:"明天 15:00", lead:"轮到你了",
      body:"告诉大家周六在哪儿集合、几点到。入口有变化，记得和观众的指引对一下。", action:"继续写提醒", links:["volunteers","shifts","map"], suggestions:[{id:"letter",reason:"场地方调整了签到点，集合提醒也要同步。"}]},
    {id:"list", name:"核对第二场的报名人数", group:"接下来", due:"今天 17:00", lead:"接下来",
      body:"第二场能容纳 100 人。核对报名人数，给候补的观众留出空位。", action:"看报名名单", links:["seats"]},
    {id:"party", name:"找个地方开庆功宴", group:"接下来", due:"", lead:"还没开始",
      body:"", links:[]},
    {id:"roof", name:"确认露台借用时间", group:"等别人", due:"等了 3 天", lead:"等场地方回复",
      body:"问过场地方能否借到晚上十点，等回信后再定。",action:"查看邮件", links:["terrace","lost"]},
    {id:"films", name:"定下周六的放映片单", group:"已完成", due:"09:15", lead:"已完成", links:["plan"], body:"两场的片单都定好了。", done:true}
  ];

  // Diagram stored with the sample directions. All labels stay legible in the preview and in the document.
  function routeMap(small=false) {
    const cover = small ? "250 41 108 108" : "0 0 640 174";
    const grove=(x,y,count,step,scale=1)=>{
      const green=["#7fb591","#4d9375","#93bc75","#64a382","#45896d","#bcc978","#7ab092","#448567"];
      return Array.from({length:count},(_,n)=>{
        const u=x+n*step+Math.sin(n*24+x)*3,v=y+Math.sin(n*14+y)*9;
        const k=(.6+(Math.sin(n*1.7+y)+1)*.24)*scale;
        const tone=green[Math.abs((x+n*5+y)%8)];
        return `<g transform="translate(${u.toFixed(1)} ${v.toFixed(1)}) scale(${k.toFixed(2)})">
          <ellipse fill="#467650" opacity=".18" rx="10" ry="3.2" cx="3" cy="0"/>
          <path d="M0-12V0" stroke="#5c7060" stroke-width="1.9" />
          ${n%3===1 ? `<path d="M0 -31L-8 -8Q0 -4 8 -8Z" fill="${tone}"/><path d="M0 -31L8 -8Q3 -6 0 -7Z" fill="#13573c" opacity=".19"/>`:
          `<ellipse cx="0" cy="-16" rx="${n%4===0?10:8}" ry="${n%4===0?10:13}" fill="${tone}"/><path d="M0 -9V-19M0 -13L-4 -17M0 -16L4 -20" stroke="#245f4b" stroke-opacity=".36" fill="none" stroke-width="1.4"/><path d="M-5-16Q-5-22 -2-23" stroke="#fff" stroke-opacity=".23" fill="none" stroke-width="2"/>`}
        </g>`;
      }).join("");
    };
    const way="M555 122C501 123 494 111 442 111H324C285 111 262 136 220 136H204Q162 136 162 98V81";
    const tag=(x,y,word)=>`<text x="${x}" y="${y}" font-family="PingFang SC, system-ui, sans-serif" font-weight="650" font-size="14" text-anchor="middle" stroke="#fffef5" stroke-width="4" fill="#223d39" paint-order="stroke">${word}</text>`;
    return `<svg class="map" role="img" aria-label="从东门沿河向西，经服务亭右转，步行约五分钟到放映草坪" viewBox="${cover}" xmlns="http://www.w3.org/2000/svg">
      <rect width="640" height="174" fill="#e8eed8"/>
      <path fill="#d3e5c6" d="M0 0H353Q308 21 267 52T181 77T47 50L0 77Z"/>
      <path fill="#c9e2c0" d="M0 62Q125 131 235 111Q301 79 392 65T535 35T640 49V172H0Z"/>
      <path fill="#daeaca" d="M273 0H530L484 36L405 49L296 47Z"/>
      <path fill="#b4d796" d="M69 33Q101 16 169 23T237 58Q226 95 146 101T58 61Z"/>
      <path d="M-10 79Q47 63 68 36Q95 -2 140 -9M51 64Q90 122 137 111T291 23T410 11T578 79L650 22M408 109Q459 78 459 51V-10M214 136Q255 92 302 87L378 78Q485 83 535 -8M342 96L341 23M600 -11L589 184" fill="none" stroke="#fffdf0" stroke-width="9"/>
      <path d="M606 -15L593 188M626 -13L614 191" fill="none" stroke="#d7d7c7" stroke-width="10"/>
      <path d="M619 -16L607 185" stroke="#fffdf2" stroke-width="16"/>
      <path d="M618 -16L606 185" stroke="#d3cdb7" stroke-width="1.6" stroke-dasharray="8 6"/>
      <path d="M-10 114C64 91 121 154 218 155S333 121 412 134S495 163 548 151S584 125 650 146V189H-10Z" fill="#fbf5db"/>
      <path d="M-10 119C64 96 121 159 218 160S333 126 412 139S495 168 548 156S584 130 650 151V189H-10Z" fill="#a6d6da"/>
      <path d="M7 148h25m-17-4h6m44-5h14m-36 27h8m55-11h14m9 10h18m150 4h17m35-15h12m12 12h9m11-14h32m4 4h11m45 13h22m45-4h9m23-7h10m21-3h20" opacity=".72" stroke="#edfbf8" stroke-width="1.8"/>
      ${grove(-4,39,5,15,1.12)}${grove(-5,61,5,14,.8)}
      ${grove(156,19,9,14,.96)}${grove(213,42,3,12,.78)}
      ${grove(294,40,4,11,.88)}${grove(370,47,6,12,.83)}${grove(450,27,10,15,1.25)}
      ${grove(485,49,6,16,.95)}${grove(9,106,5,14,.79)}${grove(74,119,3,13,.63)}
      ${grove(236,94,4,14,.82)}${grove(413,99,4,12,.68)}${grove(583,74,4,18,.82)}
      <g transform="translate(82 37)">
        <path d="M6 40L35 37 61 41 29 44Z" fill="#5b842b" opacity=".24"/>
        <path d="M5 16V40m38-22v20" stroke="#76604a" stroke-width="2.6"/>
        <path d="M0 0L47 -4V24L0 29Z" stroke="#394d4d" stroke-width="2" fill="#fffef5"/>
        <path d="M0 1L47 -3V18L0 24Z" fill="#ffedb9"/><circle cx="34" cy="8" r="5" fill="#f7b055"/>
        <path d="M1 18L13 10 29 19 37 14 47 19 47 23 1 28Z" fill="#72b199"/>
        <path d="M-9 49L10 46 17 51 -2 54Z" fill="#fffbe7"/><path d="M20 46L35 44 41 48 26 51Z" fill="#f8ac74"/>
      </g>
      <g transform="translate(323 52)">
        <path d="M-22 32L-4 38 22 33 40 39 7 43 -30 39Z" fill="#4d864a" opacity=".22"/>
        <path d="M-14 13V33H14V13" fill="#ffedc8" stroke="#b88553" stroke-width="2"/>
        <path d="M-21 15L-9 2H9L21 15Z" fill="#d9784b"/><path d="M-7 2L-11 15H10L5 2Z" fill="#f7a060"/>
        <path d="M-18 17H18" stroke="#8d5a3e" stroke-width="3"/><path d="M-9 20H9V27H-9Z" fill="#637961"/>
      </g>
      <g transform="translate(567 62)"><path d="M-8 30V10H12V30" fill="none" stroke="#8c7757" stroke-width="4"/><path d="M-14 10H18" stroke="#537c6f" stroke-width="6"/></g>
      <path d="${way}" stroke="#fffeef" stroke-width="13" fill="none" stroke-linecap="round"/>
      <path d="${way}" stroke="#3e61d7" stroke-width="4.3" fill="none" stroke-linecap="round"/>
      <path d="M451 105L444 111 451 117M252 124L248 132 256 136" fill="none" stroke="#3e61d7" stroke-width="3"/>
      <circle cx="555" cy="122" r="6.5" fill="#3e61d7" stroke="#fff" stroke-width="3"/>
      <path d="M162 86C157 79 151 73 151 66A11 11 0 0 1 173 66C173 73 167 79 162 86Z" fill="#254c9e" stroke="#fff" stroke-width="2"/><circle cx="162" cy="66" r="4" fill="white"/>
      ${tag(174,43,"放映草坪")}${tag(367,96,"服务亭")}${tag(553,108,"东门")}
    </svg>`;
  }
  window.screening = { kinds, directory, matters, routeMap, guideWithRoute };
})();
