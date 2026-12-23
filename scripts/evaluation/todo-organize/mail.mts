import { sample } from "./sample.mts";

const m = sample.bind(null, "mail");
export const mail = [
  m("tuning", "01", "2026-12-15T09:12:00+08:00", "林晓", "Re: 续约条款", `
From: 张敏 <zhang.min@client-a.example>
To: 林晓

林晓你好，
条款我们看过了，{{q due=2026-12-18|第三条的付款周期麻烦改成 45 天，周五前发新版给我}}。
{{w who=张敏|盖章的事我这边去走流程，走完告诉你}}。
{{x|另外我们办公室已经搬到新址，见签名}}。
谢谢！
张敏`),
  m("tuning", "02", "2026-12-15T14:40:00+08:00", "林晓", "十二月产品简报｜年终特惠", `
From: 云表单团队 <news@forms-vendor.example>

亲爱的用户：
{{x|年终特惠最后三天，立即升级享 7 折}}！
{{x|点击下面的链接完成调研，赢取礼品}}。
{{x|新版编辑器已经上线，快来体验}}。
不想再收到？点击退订。`),
  m("tuning", "03", "2026-12-16T08:55:00+08:00", "林晓", "Re: Re: 露台借用", `
From: 吴经理 <terrace@venue.example>

林小姐：
周六可以借。{{q due=2026-12-18|请在 12 月 18 日前把活动人数和联系人电话回给我们}}，好登记。
{{w who=吴经理 by=2026-12-17|音响能不能用，我们周四问完物业回复您}}。

> 12 月 14 日 林晓写道：
> {{x|想确认周六露台的借用时间，还有电源在哪一侧。}}`),
  m("tuning", "04", "2026-12-16T11:30:00+08:00", "Dana", "Contract redlines", `
From: Olivia Hart <olivia.hart@northwind.example>
To: Dana

Hi Dana,
Our counsel is done. {{q due=2026-12-21|Could you accept or reject the redlines in section 4 by Monday?}}
{{w who=Olivia|I'll send the countersigned NDA separately once our CFO is back}}.
{{x|No need to reprint anything, e-signature is fine on our side.}}
Best, Olivia`),
  m("tuning", "05", "2026-12-16T17:20:00+08:00", "林晓", "发票问题", `
From: 刘会计 <finance@client-b.example>

你好，十一月那张发票的税号写错了一位，{{q|麻烦作废重开一张}}，电子版发我就行。
{{x|十月的已经入账，没问题}}。
{{w who=刘会计|尾款我们收到新票后三个工作日内打过去}}。`),
  m("tuning", "06", "2026-12-17T10:05:00+08:00", "林晓", "Fwd: 投影仪租赁到期提醒", `
From: 许知 <xuzhi@riverside.example>
To: 林晓

转给你，{{q dup=pj due=2026-12-31|租约 31 号到期，要不要续你定一下}}。

---------- 转发 ----------
From: 设备租赁 <rent@gear.example>
{{x|如需续租请联系您的客户经理}}。{{x|春节期间照常营业。}}`, { pj: { title: "决定投影仪续不续租", due_date: "2026-12-31" } }),
  m("tuning", "07", "2026-12-17T13:48:00+08:00", "林晓", "谢谢！", `
From: 张敏 <zhang.min@client-a.example>

新版收到了，条款都对，{{x|这件事到这儿就结了}}。
合作愉快，圣诞快乐！
张敏`),
  m("tuning", "08", "2026-12-17T18:22:00+08:00", "林晓", "样品寄送", `
From: 方工 <fang@print.example>
To: 林晓
Cc: 陈默

林晓：
{{w who=方工 by=2026-12-18|样品今天寄出，单号明早发你}}。
收到后 {{q due=2026-12-24|请 24 号前告诉我颜色要不要调}}，过了就按样品开印。
{{x|陈默，刀版文件你那边已经给过了，不用再发}}。`),
  m("validation", "09", "2026-12-18T09:30:00+08:00", "Dana", "Re: Pilot kickoff", `
From: Marcus Lee <marcus@acme.example>

Dana,
Kickoff works for Jan 5, 10am. {{x|I've sent the invite.}}
{{q|Two things from your side: the list of pilot users}}, and {{q|a short note on what data you collect}}. Legal wants both before we start.
{{w who=Marcus|I still owe you the SSO metadata; IT promised it this week}}.
{{x|If you're ever in Austin, coffee's on me.}}
Marcus`),
  m("validation", "10", "2026-12-18T15:10:00+08:00", "林晓", "Re: 内测反馈", `
From: 何老师 <he@school.example>

林晓老师：
用了三天，整体不错。{{q|导出的表格里日期是乱的，请帮忙看一下}}。
{{x|按钮颜色我个人喜欢蓝色，不过无所谓}}。
{{w who=何老师 by=2026-12-22|下周二我让两位同事也试试，再给你他们的意见}}。
{{x|不着急，您先忙}}。`),
  m("validation", "11", "2026-12-18T19:02:00+08:00", "林晓", "会议改期", `
From: 王总助理 <office@client-c.example>
To: 全体参会人

各位好：
原定 12 月 21 日的沟通会{{x|改到 12 月 28 日下午两点}}，地点不变。
{{q due=2026-12-24|请各参会单位于 24 日前回复参会名单}}。
{{x|会议材料由我司统一打印}}。`),
  m("validation", "12", "2026-12-21T08:40:00+08:00", "林晓", "Re: 报价", `
From: 林晓 <linxiao@riverside.example>
To: 赵先生

赵先生您好：
报价在附件里。{{c due=2026-12-23|安装费我周三前单独核一份给您}}。
{{w who=赵先生|也请您确认一下数量是 40 还是 45}}，{{o|我好下单}}。
{{x|运费我们承担}}。
林晓`),
  m("validation", "13", "2026-12-21T10:18:00+08:00", "林晓", "账户安全通知", `
From: 云服务 <no-reply@cloud.example>

您的账户于 12 月 21 日 10:12 在新设备登录。{{x|如果是您本人，请忽略此邮件}}。
{{q due=2026-12-31|您的付款方式将于 12 月 31 日过期，请更新，否则服务会中断}}。
{{x|此邮件由系统自动发送，请勿回复}}。`),
  m("validation", "14", "2026-12-21T16:33:00+08:00", "Dana", "Re: Invoice 2211", `
From: Accounts <ap@northwind.example>

Hello,
Invoice 2211 {{x|was paid on Dec 18}}. Invoice 2214 {{q|is missing a PO number, please resend it with the PO}}.
{{w who=Accounts|We will confirm the January payment dates once the calendar is published}}.
Regards, AP`),
  m("validation", "15", "2026-12-22T09:05:00+09:00", "佐藤", "お見積りの件", `
From: 高橋 <takahashi@partner.example>

佐藤様
お世話になっております。{{q due=2026-12-25|お見積書を 12 月 25 日までにお送りいただけますでしょうか}}。
{{w who=高橋|納期については社内で確認し、改めてご連絡いたします}}。
{{x|年末年始は 12 月 29 日から 1 月 4 日までお休みをいただきます}}。
高橋`),
  m("holdout_ood", "16", "2026-12-22T10:50:00+08:00", "林晓", "一封很长的抱怨", `
From: 钱女士 <qian@family.example>

我上周六来看放映，等了四十分钟。{{x|椅子硬，风也大}}，我婆婆差点感冒。你们去年不是这样的。
{{x|我朋友说别家都有毯子}}。算了，这些我就是说说。
真正要说的是：{{q|我那两张票的钱请退给我}}，订单号 7731。
还有，{{q|下次能不能提前把开场时间说清楚，给我个答复}}。
{{x|我以后还来不来再说吧}}。`),
  m("holdout_ood", "17", "2026-12-22T11:15:00+08:00", "林晓", "Re: 上次说的那件事", `
From: 阿青 <aqing@riverside.example>

{{x|不用管了，我自己弄好了}}。
对了，{{q dup=ph|照片你传到共享盘了吗？还等着呢}}。
{{w who=阿青|横幅的尺寸我量完晚点告诉你}}。`, { ph: { title: "把活动照片传到共享盘" } }),
  m("holdout_ood", "18", "2026-12-22T13:20:00+08:00", "Dana", "Your thesis defense committee", `
From: Prof. Ito <ito@university.example>

Dear Dana,
Thank you for agreeing to be the external reader. {{q due=2027-01-08|Please return the signed form by January 8}} and {{q due=2027-01-15|your comments by January 15}}.
{{w who=Ito|The room will be announced; I will write when I have it}}.
{{x|Travel costs are reimbursed by the faculty office automatically.}}
Sincerely, Ito`),
  m("holdout_ood", "19", "2026-12-22T14:02:00+08:00", "林晓", "【提醒】您预约的体检", `
From: 体检中心 <notice@clinic.example>

林晓女士，您预约了 {{q due=2026-12-29|12 月 29 日上午 8 点的体检}}，请空腹，带身份证。
{{x|如已完成请忽略}}。{{x|关注公众号领取优惠券}}。`),
  m("holdout_ood", "20", "2026-12-22T18:45:00+08:00", "林晓", "Re: 合同（只抄送你）", `
From: 陈默 <chenmo@riverside.example>
To: 小孟
Cc: 林晓

小孟，{{x|合同扫描件麻烦你今天传到系统里}}，林晓只是抄送。
{{x|付款那边我来跟}}。`),
];
