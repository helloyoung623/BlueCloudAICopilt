import { useLocale } from "../i18n";
import { formatListTime, parseListTime } from "../chat/message-time";

// Figma 9650:46400 / 1132:19398「Outlook 选择面板」邮件列表。
// 输入框附件面板与「选择文件」弹窗的 Outlook 页签共用这套数据与行样式，
// 行形态由面板宽度决定（< 640px 无头像、正文换行），不在数据里写死。
// 输入面板（798px）与「选择文件」弹窗列表区（672px）共用此阈值，确保两处响应规则一致。
export const OUTLOOK_NARROW_BREAKPOINT = 640;

// 邮箱下拉（Figma 9650:46402：「收件箱」Text Button）：
// 收件箱看「发件人」、发件箱看「收件人」。这份口径同时决定筛选面板里那一组的标题，
// 两处必须共用同一个 mailbox 值，开关才和列表口径一致。
export type Mailbox = "inbox" | "outbox";
export const OUTLOOK_MAILBOXES: { value: Mailbox; label: string }[] = [
  { value: "inbox", label: "收件箱" },
  { value: "outbox", label: "发件箱" },
];

export type OutlookEmail = {
  id: string;
  sender: string;
  /** 发件箱专用：收件人（收件箱邮件留空） */
  recipient?: string;
  avatar: string;
  avatarBg: string;
  avatarColor: string;
  title: string;
  body: string;
  time: string;
};

// 演示邮件用「相对今天」的时间：显示走列表分级格式（当日 HH:mm / 跨日 MM-DD HH:mm / 跨年 YYYY-MM-DD HH:mm），
// 但「近 7 天 / 近 30 天」筛选在演示环境里能真的筛出内容，不会因为写死日期变成空列表。
function stamp(daysAgo: number, hour: number, minute: number) {
  const today = new Date();
  const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysAgo, hour, minute);
  return formatListTime(date.getTime());
}

// 头像配色（与设计稿一致：浅底 + 同色系字）
const TEAL = { avatarBg: "var(--bc-color-base-cyan-soft)", avatarColor: "#12c2c2" };
const GREEN = { avatarBg: "var(--bc-color-base-green-soft)", avatarColor: "#22c45e" };
const RED = { avatarBg: "var(--bc-color-base-red-soft)", avatarColor: "#f1222e" };
const YELLOW = { avatarBg: "var(--bc-color-base-yellow-soft)", avatarColor: "#d9b40c" };
const INDIGO = { avatarBg: "#eef2ff", avatarColor: "#4f46e5" };
const PINK = { avatarBg: "#fdf2f8", avatarColor: "#db2777" };
const ORANGE = { avatarBg: "var(--bc-color-base-orange-soft)", avatarColor: "#ea580c" };

export const OUTLOOK_EMAILS: OutlookEmail[] = [
  { id: "zhang-wei-q4", sender: "张伟", avatar: "张", ...TEAL, title: "Q4 销售数据汇总及分析报告", body: "各位好，Q4 销售数据已经整理完毕，整体同比增长 12.5%，详细数据请见附件，有问题随时沟通。", time: stamp(0, 22, 23) },
  { id: "he-junjie-walkthrough", sender: "何俊杰", avatar: "何", ...PINK, title: "Re: 蓝云 AI 助手 V2.0 版本设计走查、交互细节确认与下周灰度发布计划安排（含附件，请查收）", body: "大家好，附件是蓝云 AI 助手 V2.0 版本的最新设计走查记录，包含交互细节的确认结论与下周灰度发布的详细计划，请产品、设计、研发三方负责人于本周五前完成审阅并回复意见，谢谢配合。", time: stamp(0, 10, 32) },
  { id: "lin-siyuan-schedule", sender: "林思远", avatar: "林", ...ORANGE, title: "【重要】关于调整本周五产品迭代评审时间、参会人员名单及会议材料提交截止日期的补充说明", body: "因部分同事时间冲突，原定于本周五下午的产品迭代评审会调整至周六上午十点，参会人员名单与材料提交截止日期同步顺延，请相关人员留意最新日历邀请并按更新后的时间准备。", time: stamp(0, 9, 15) },
  { id: "li-na-review", sender: "李娜", avatar: "李", ...GREEN, title: "关于下周产品评审会的安排", body: "评审会定于下周三下午 2 点在 3 号会议室举行，请各项目组提前准备好演示材料。", time: stamp(1, 18, 47) },
  { id: "wang-qiang-contract", sender: "王强", avatar: "王", ...RED, title: "合同审批流程已提交，麻烦跟进", body: "世纪互联合作协议已进入法务审批环节，预计本周五完成，麻烦王总审阅。", time: stamp(1, 15, 12) },
  { id: "chen-xiaomei-budget", sender: "陈晓梅", avatar: "陈", ...YELLOW, title: "2026 年预算调整方案征求意见", body: "按财务部要求，各部门需在本周五前反馈预算调整意见，逾期视为无异议。", time: stamp(2, 17, 30) },
  { id: "liu-yang-weekly", sender: "刘洋", avatar: "刘", ...TEAL, title: "智能助手项目周报（第 6 周）", body: "本周完成归档页面开发与可撤销 toast 联调，下周进行整体回归测试。", time: stamp(2, 11, 20) },
  { id: "zhang-wei-contract-draft", sender: "张伟", avatar: "张", ...TEAL, title: "补充协议草案（第二版）", body: "按法务意见补充了数据合规条款，第二版草案见附件，请确认后再走盖章流程。", time: stamp(3, 16, 42) },
  { id: "zhao-lei-visit", sender: "赵磊", avatar: "赵", ...TEAL, title: "客户拜访安排确认", body: "已与世纪互联确认拜访时间为下周四上午，会议邀请已发出，请查收日历。", time: stamp(4, 16, 5) },
  { id: "sun-xiaolin-supply-chain", sender: "孙晓琳", avatar: "孙", ...INDIGO, title: "关于 2026 年第四季度全球供应链优化方案及区域仓储履约效率提升专项评审会议的通知与安排", body: "各位同事好，为进一步提升四季度全球供应链的响应速度与区域仓储的履约效率，公司决定召开专项评审会议，请各区域负责人提前准备相关数据与材料，会议纪要及议程详见附件，如有时间冲突请尽早反馈。", time: stamp(6, 9, 41) },
  { id: "zhou-jie-training", sender: "周洁", avatar: "周", ...TEAL, title: "新员工入职培训材料更新", body: "附件为最新版培训材料，请各部门负责人转发给近期入职的同事。", time: stamp(9, 9, 41) },
  { id: "wu-min-server", sender: "吴敏", avatar: "吴", ...TEAL, title: "服务器迁移窗口通知", body: "本周六 22:00-24:00 进行服务器迁移，期间服务可能短暂中断，请提前做好准备。", time: stamp(14, 19, 8) },
  { id: "zheng-hao-design", sender: "郑浩", avatar: "郑", ...TEAL, title: "设计评审反馈汇总", body: "针对 V2.0 设计稿的评审意见已汇总到文档，详见附件，预计下周三前完成修改。", time: stamp(21, 14, 26) },
];

// 发件箱：我发出的邮件，行首显示的人是「收件人」（与 Outlook 已发送一致），
// 所以筛选面板里的那一组跟着变成「收件人」。
export const OUTLOOK_SENT_EMAILS: OutlookEmail[] = [
  { id: "sent-zhang-wei-reply", sender: "我", recipient: "张伟", avatar: "张", ...TEAL, title: "Re: Q4 销售数据汇总及分析报告", body: "数据已看过，同比口径按新区域拆分那版更准确，附件里的明细麻烦再补一列环比。", time: stamp(0, 21, 5) },
  { id: "sent-li-na-agenda", sender: "我", recipient: "李娜", avatar: "李", ...GREEN, title: "评审会材料（初稿）", body: "评审要用的方案初稿放在附件里了，会前麻烦帮忙确认一下演示顺序。", time: stamp(0, 14, 28) },
  { id: "sent-chen-total", sender: "我", recipient: "陈总", avatar: "陈", ...YELLOW, title: "本周项目进展同步", body: "本周完成归档与可撤销 toast，下周进入整体回归；风险项与人力缺口已列在附件第二页。", time: stamp(1, 19, 12) },
  { id: "sent-wang-qiang-contract", sender: "我", recipient: "王强", avatar: "王", ...RED, title: "合同用印材料已提交", body: "用印材料与审批单已提交法务，附件为扫描件，后续进度我会跟进反馈。", time: stamp(2, 10, 36) },
  { id: "sent-zhao-lei-visit", sender: "我", recipient: "赵磊", avatar: "赵", ...TEAL, title: "客户拜访议程确认", body: "下周四上午的拜访议程见附件，客户侧希望加一段数据安全说明，麻烦提前准备。", time: stamp(3, 17, 50) },
  { id: "sent-liu-yang-weekly", sender: "我", recipient: "刘洋", avatar: "刘", ...TEAL, title: "周报补充：灰度发布节奏", body: "周报里灰度节奏那一段按今天评审结论做了调整，麻烦合并进最终版。", time: stamp(5, 11, 18) },
  { id: "sent-he-junjie-design", sender: "我", recipient: "何俊杰", avatar: "何", ...PINK, title: "设计走查遗留项清单", body: "走查遗留的 6 个交互细节已整理在附件，其中 3 个需要本周内确认。", time: stamp(8, 15, 44) },
  { id: "sent-lin-siyuan-material", sender: "我", recipient: "林思远", avatar: "林", ...ORANGE, title: "评审材料截止时间确认", body: "材料提交截止时间按周六上午十点倒排，我这边今晚先发第一版。", time: stamp(12, 9, 2) },
  { id: "sent-sun-xiaolin-data", sender: "我", recipient: "孙晓琳", avatar: "孙", ...INDIGO, title: "供应链专项会议数据（区域口径）", body: "区域仓储履约数据按最新口径更新在附件，缺的两个大区明早补。", time: stamp(18, 20, 7) },
  { id: "sent-wu-min-window", sender: "我", recipient: "吴敏", avatar: "吴", ...TEAL, title: "Re: 服务器迁移窗口通知", body: "迁移窗口没问题，我这边会安排同事在窗口期值守监控。", time: stamp(27, 10, 24) },
];

// 行首显示的人：收件箱=发件人，发件箱=收件人。筛选面板的「发件人 / 收件人」也用这个口径。
export const emailPersonName = (email: OutlookEmail, mailbox: Mailbox = "inbox") =>
  mailbox === "outbox" ? email.recipient ?? email.sender : email.sender;

export const mailboxEmails = (mailbox: Mailbox) => mailbox === "outbox" ? OUTLOOK_SENT_EMAILS : OUTLOOK_EMAILS;

// 「发件人 / 收件人」筛选可选的人（按出现顺序去重）
export function emailPeople(mailbox: Mailbox) {
  const names = mailboxEmails(mailbox).map(email => emailPersonName(email, mailbox));
  return Array.from(new Set(names));
}

// 附件名直接用邮件标题：卡片上显示的就是用户能认出的那句主题，
// 不再拼「Outlook-发件人-内部id」——id 是列表内部标识，不该出现在文件名里。
// 标题里的 \ / : * ? " < > | 是文件系统保留字符，替换成空格后压掉连续空白；超长按 80 字截断。
export const emailFileName = (email: OutlookEmail) => {
  const cleaned = email.title
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return `${cleaned || "邮件"}.eml`;
};

export const emailBlob = (email: OutlookEmail, mailbox: Mailbox = "inbox") => new Blob(
  [mailbox === "outbox"
    ? `From: 我 <demo@example.invalid>\r\nTo: ${email.recipient ?? ""} <team@example.invalid>\r\nSubject: ${email.title}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${email.body}\r\n`
    : `From: ${email.sender} <demo@example.invalid>\r\nTo: team@example.invalid\r\nSubject: ${email.title}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${email.body}\r\n`],
  { type: "message/rfc822" },
);

// 列表分级时间（HH:mm / MM-DD HH:mm / YYYY-MM-DD HH:mm）→ Date，供时间筛选使用。
export function emailDate(time: string) {
  const parsed = parseListTime(time);
  return parsed === undefined ? new Date() : new Date(parsed);
}

// 搜索命中发件人 / 收件人 / 标题 / 正文
export const emailSearchText = (email: OutlookEmail) => `${email.sender} ${email.recipient ?? ""} ${email.title} ${email.body}`;

// Figma 9650:46400「CheckBox Icon」：16x16 容器，内为 12x12 描边方框
function EmailCheckbox({ checked }: { checked: boolean }) {
  return (
    <img
      src={checked ? "/assets/checkbox-checked.svg" : "/assets/checkbox-unchecked.svg"}
      alt=""
      width={16}
      height={16}
      className="block size-[16px] shrink-0"
      aria-hidden
    />
  );
}

/* 邮件区域布局规则（与设计稿一致）：
   1. 标题 max-width 480px，超出省略号；
   2. 正文占标题外的剩余宽度（flex-1），超出省略号；
   3. 面板宽 < 640px：隐藏头像、正文换行（1132:19398 三行版）；>= 640px 带头像、标题正文同行（9650:46400）。 */
export function OutlookEmailList({ emails, isSelected, onToggle, narrow, mailbox = "inbox", className = "" }: {
  emails: OutlookEmail[];
  isSelected: (email: OutlookEmail) => boolean;
  onToggle: (email: OutlookEmail) => void;
  narrow: boolean;
  /** 收件箱显示发件人，发件箱显示收件人 */
  mailbox?: Mailbox;
  className?: string;
}) {
  const { t } = useLocale();

  // 行间距 4px：Figma 10534:55188 列表容器 column gap=4。
  // 没有间距时，相邻两行同时选中（#F2F2F2 圆角块）会拼成一条长条，看起来像一整块。
  return (
    <div className={`flex flex-col gap-[var(--bc-space-s1)] ${className}`}>
      {emails.map(email => {
        const selected = isSelected(email);
        const name = emailPersonName(email, mailbox);
        // 整行是一块可点区域：hover #F7F7F7、选中 #F2F2F2、圆角 8，和云盘 / 项目文件行同一套反馈。
        // 高度用 min-h + padding 撑开，不写死 h-64 / h-48 —— 字号或正文换行时文字不会被行底裁掉。
        const rowClass = `flex w-full shrink-0 cursor-pointer items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] py-[var(--bc-space-s2)] text-left font-normal outline-none transition-colors duration-150 focus-visible:ring-1 focus-visible:ring-[#1c61f1] ${selected ? "bg-[var(--bc-bg-gray-selected)]" : "hover:bg-[var(--bc-bg-gray-hover)]"}`;
        return narrow ? (
          <button
            key={email.id}
            type="button"
            aria-pressed={selected}
            onClick={() => onToggle(email)}
            className={`${rowClass} flex-col !items-stretch gap-[var(--bc-space-s1)]`}
          >
            <span className="flex min-w-0 items-center gap-[var(--bc-space-s2)]">
              <EmailCheckbox checked={selected} />
              <span className="min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] font-medium leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">{name}</span>
              <span className="shrink-0 text-[length:var(--bc-font-size-default-s1)] leading-[var(--bc-line-height-default-h1)] tracking-[0.012px] text-[color:var(--bc-content-secondary)]">{email.time}</span>
            </span>
            <span className="flex min-w-0 pl-[var(--bc-space-s6)]">
              <span className="max-w-[480px] min-w-0 truncate text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">{email.title}</span>
            </span>
            <span className="flex min-w-0 pl-[var(--bc-space-s6)]">
              <span className="min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-secondary)]">{email.body}</span>
            </span>
          </button>
        ) : (
          <button
            key={email.id}
            type="button"
            aria-pressed={selected}
            onClick={() => onToggle(email)}
            className={`${rowClass} min-h-[64px]`}
          >
            <EmailCheckbox checked={selected} />
            <span className="flex size-[48px] shrink-0 items-center justify-center rounded-[var(--bc-radius-full)] text-[length:var(--bc-font-size-default-s4)] font-normal leading-[var(--bc-line-height-default-h4)]" style={{ background: email.avatarBg, color: email.avatarColor }}>{email.avatar}</span>
            <span className="flex min-w-0 flex-1 flex-col gap-[var(--bc-space-s1)] py-[2px]">
              <span className="flex min-w-0 items-baseline gap-[var(--bc-space-s3)]">
                <span className="min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] font-medium leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">{name}</span>
                <span className="shrink-0 text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-secondary)]">{email.time}</span>
              </span>
              <span className="flex min-w-0 items-baseline gap-[var(--bc-space-s2)]">
                <span className="max-w-[480px] min-w-0 truncate text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">{email.title}</span>
                <span className="min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-secondary)]">{email.body}</span>
              </span>
            </span>
          </button>
        );
      })}
      {!emails.length && <p className="py-[40px] text-center text-[length:var(--bc-font-size-default-s2)] text-[color:var(--bc-content-tertiary)]">{t("没有匹配的邮件")}</p>}
    </div>
  );
}
