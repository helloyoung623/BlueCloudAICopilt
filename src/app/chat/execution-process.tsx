import { useEffect, useRef, useState, type ReactNode } from "react";
import { motion, useReducedMotion } from "motion/react";
import { RadarArcLoader } from "../components/radar-arc-loader";
import svgProgress from "@/imports/渐进式ReAct/svg-x4n03n8we0";
import type { AgentRound, LocalDeletionStage, ProcessPreset, ProcessVariant, ToolKind } from "./types";
import { useLocale } from "../i18n";

// 用时和工具组折叠入口的统一 hover 反馈：
// 文字与 chevron 一起从 0.38 加深到正文色 0.88，和下方正文文案保持一致。
// 用 button 自身的 :hover 而非 group-hover：group-hover 要求目标元素是 .group 的后代，
// 而这里 button 本身就是 hover 目标，用 group-hover 不会命中。
// Chevron 的 fill-opacity 是 SVG presentation attribute，CSS 声明可覆盖它。
const DISCLOSURE_LABEL_CLASS = "text-[14px] leading-[22px] tracking-[0.014px] whitespace-nowrap font-normal";
const DISCLOSURE_TRIGGER_CLASS = "flex self-start items-center text-left text-[rgba(0,0,0,0.38)] transition-colors hover:text-[rgba(0,0,0,0.88)] [&_path]:transition-[fill-opacity] hover:[&_path]:[fill-opacity:0.88]";

const REACT_ICONS: Partial<Record<ToolKind, string>> = {
  memory: "/assets/react-memory.svg", clarify: "/assets/react-clarify.svg", terminal: "/assets/react-terminal.svg",
  think: "/assets/react-think.svg", skill: "/assets/react-skill.svg", "react-read": "/assets/react-read.svg",
  "react-analyze": "/assets/react-analyze.svg", "react-generate": "/assets/react-generate.svg",
  "react-check": "/assets/react-check.svg", "react-summarize": "/assets/react-summarize.svg",
  "react-execute": "/assets/react-execute.svg", "react-fail": "/assets/react-fail.svg",
};
export function TaskIcon({ type, expanded = false }: { type: ToolKind; expanded?: boolean }) {
  const wrap = (content: React.ReactNode) => <span className="relative size-[16px] shrink-0 overflow-hidden">{content}</span>;
  const reactSrc = REACT_ICONS[type];
  // 外部 SVG 的 path 不继承按钮样式，在图片层控制透明度，与内联图标保持一致。
  if (reactSrc) return wrap(<img src={reactSrc} alt="" className="absolute inset-0 size-[16px] opacity-[0.38] transition-opacity group-hover/stage:opacity-[0.88]" />);
  if (type === "search") return wrap(<svg className="absolute inset-[4.16%_7.02%_7.02%_8.33%]" viewBox="0 0 13.543 14.2102" fill="none" preserveAspectRatio="none"><path d={svgProgress.p3b5d3c00} fill="black" fillOpacity="0.38"/><path d={svgProgress.p313b1700} fill="black" fillOpacity="0.38"/></svg>);
  if (type === "read") return wrap(<svg className="absolute inset-0 size-[16px]" viewBox="0 0 16 16" fill="none" preserveAspectRatio="none"><path d="M8.00027 4.66659C9.45956 4.66666 10.7208 5.45135 11.568 6.15356C12.001 6.51248 12.35 6.86963 12.5908 7.13729C12.7116 7.27155 12.8065 7.38476 12.872 7.46541C12.9047 7.50563 12.9303 7.53807 12.9482 7.56112C12.957 7.57251 12.9639 7.58175 12.969 7.58846C12.9716 7.59184 12.9739 7.5948 12.9755 7.59692L12.9775 7.59953L12.9788 7.60083C12.9788 7.60083 12.9724 7.60585 12.4443 7.99992C12.9724 8.39398 12.9788 8.39901 12.9788 8.39901L12.9775 8.40031L12.9755 8.40291C12.9739 8.40504 12.9716 8.408 12.969 8.41138C12.9639 8.41809 12.957 8.42733 12.9482 8.43872C12.9303 8.46177 12.9047 8.49421 12.872 8.53442C12.8065 8.61508 12.7116 8.72828 12.5908 8.86255C12.35 9.13021 12.001 9.48735 11.568 9.84627C10.7208 10.5485 9.45956 11.3332 8.00027 11.3333C6.54088 11.3333 5.27913 10.5485 4.43191 9.84627C3.9989 9.48734 3.6499 9.13019 3.40913 8.86255C3.28834 8.72829 3.19401 8.61508 3.12853 8.53442C3.09581 8.49413 3.07029 8.46181 3.05235 8.43872C3.04339 8.42719 3.03601 8.41813 3.03087 8.41138C3.0283 8.408 3.02596 8.40504 3.02436 8.40291L3.02241 8.40031L3.02176 8.39966L3.55561 7.99992L3.02176 7.60083L3.02241 7.59953L3.02436 7.59692C3.02596 7.5948 3.0283 7.59184 3.03087 7.58846C3.03601 7.5817 3.04339 7.57265 3.05235 7.56112C3.07029 7.53803 3.09581 7.5057 3.12853 7.46541C3.19401 7.38476 3.28834 7.27155 3.40913 7.13729C3.6499 6.86965 3.9989 6.51249 4.43191 6.15356C5.27913 5.45131 6.54088 4.66659 8.00027 4.66659ZM8.00027 5.99992C7.00512 5.99992 6.04416 6.54857 5.28282 7.17961C4.92706 7.47449 4.63505 7.77126 4.42735 7.99992C4.63505 8.22858 4.92706 8.52535 5.28282 8.82023C6.04416 9.45127 7.00512 9.99992 8.00027 9.99992C8.99529 9.99984 9.95581 9.45118 10.7171 8.82023C11.0728 8.52539 11.3649 8.22857 11.5725 7.99992C11.3649 7.77127 11.0728 7.47445 10.7171 7.17961C9.95581 6.54866 8.99529 6 8.00027 5.99992ZM3.55561 7.99992L3.0211 8.39836C2.84489 8.16196 2.84489 7.83788 3.0211 7.60148L3.55561 7.99992ZM12.9788 7.60083C13.1551 7.83727 13.1551 8.16257 12.9788 8.39901L12.4443 7.99992L12.9788 7.60083Z" fill="black" fillOpacity="0.38"/><path d="M8.44428 8.00011C8.44428 7.75473 8.24563 7.55557 8.00027 7.55545C7.75482 7.55545 7.55561 7.75466 7.55561 8.00011C7.55573 8.24547 7.75489 8.44412 8.00027 8.44412C8.24555 8.44401 8.44416 8.2454 8.44428 8.00011ZM9.77762 8.00011C9.7775 8.98178 8.98193 9.77734 8.00027 9.77746C7.01851 9.77746 6.22239 8.98185 6.22228 8.00011C6.22228 7.01828 7.01844 6.22212 8.00027 6.22212C8.98201 6.22224 9.77762 7.01835 9.77762 8.00011Z" fill="black" fillOpacity="0.38"/><path d="M1.3335 9.49992H2.66683V13.3333H6.50016V14.6666H2.60042C1.90086 14.6666 1.3335 14.0992 1.3335 13.3997V9.49992ZM1.3335 2.60018C1.3335 1.90062 1.90086 1.33325 2.60042 1.33325H6.50016V2.66659H2.66683V6.49992H1.3335V2.60018ZM14.6668 13.3997C14.6668 14.0992 14.0995 14.6666 13.3999 14.6666H9.50016V13.3333H13.3335V9.49992H14.6668V13.3997ZM14.6668 6.49992H13.3335V2.66659H9.50016V1.33325H13.3999C14.0995 1.33325 14.6668 1.90062 14.6668 2.60018V6.49992Z" fill="black" fillOpacity="0.38"/></svg>);
  if (type === "extract") return wrap(<><svg className="absolute inset-[8.33%_16.67%_12.5%_8.33%]" viewBox="0 0 12 12.667" fill="none" preserveAspectRatio="none"><path d={svgProgress.p31938000} fill="black" fillOpacity="0.38"/></svg><svg className="absolute inset-[63.33%_12.5%_9.17%_58.33%]" viewBox="0 0 4.66667 4.39974" fill="none" preserveAspectRatio="none"><path d={svgProgress.p1528fd00} fill="black" fillOpacity="0.38"/></svg></>);
  if (type === "analyze") return wrap(<svg className="absolute inset-[12.5%_8.33%_8.33%]" viewBox="0 0 13.3334 12.6667" fill="none" preserveAspectRatio="none"><path d={svgProgress.p39797f00} fill="black" fillOpacity="0.38"/><path d={svgProgress.p3d6ffbf0} fill="black" fillOpacity="0.38"/></svg>);
  if (type === "generate") return wrap(<svg className="absolute inset-[8.33%_12.5%]" viewBox="0 0 12 13.3333" fill="none" preserveAspectRatio="none"><path d={svgProgress.p21d54700} fill="black" fillOpacity="0.38"/></svg>);
  if (type === "check") return wrap(<svg className="absolute left-[1.67px] top-px h-[14.243px] w-[12.667px]" viewBox="0 0 12.6667 14.2427" fill="none" preserveAspectRatio="none">{[svgProgress.p2e680a00,svgProgress.pce82500,svgProgress.p2a4faf00,svgProgress.p2dfb8000,svgProgress.p375f7200,svgProgress.p14ac9ef0].map((d,i)=><path key={i} d={d} fill="black" fillOpacity="0.38"/>)}</svg>);
  if (type === "summarize") return wrap(<svg className="absolute left-0 top-1/2 h-[11.314px] w-[15.98px] -translate-y-1/2" viewBox="0 0 15.9804 11.3137" fill="none" preserveAspectRatio="none"><path d={svgProgress.p1305b900} fill="black" fillOpacity="0.38"/><path d={svgProgress.p3d125080} fill="black" fillOpacity="0.38"/><path d={svgProgress.p3fde1480} fill="black" fillOpacity="0.38"/></svg>);
  if (type === "execute") return wrap(<svg className="absolute inset-[12.5%_9.65%_4.14%_4.17%]" viewBox="0 0 13.7892 13.3381" fill="none" preserveAspectRatio="none"><path d={svgProgress.p2a822e00} fill="black" fillOpacity="0.38"/></svg>);
  if (type === "fail") return wrap(<svg className="absolute inset-[17.59%]" viewBox="0 0 10.371 10.371" fill="none" preserveAspectRatio="none"><path d={svgProgress.p16dcd200} fill="#FC5926"/></svg>);
  // 图标容器按 Figma layout_e4b6f33f 为 16×16；inset 百分比据此计算，
  // 若把高度设成文字行高 22px 会让百分比失准、箭头视觉上偏上。
  return expanded ? <span className="relative block size-[16px] shrink-0"><svg className="absolute inset-[33.8%_23.48%_33.79%_23.48%]" viewBox="0 0 8.48533 5.18533" fill="none" preserveAspectRatio="none"><path d={svgProgress.p33898580} fill="black" fillOpacity="0.38"/></svg></span> : <span className="relative block size-[16px] shrink-0"><svg className="absolute inset-[23.48%_33.8%_23.48%_33.79%]" viewBox="0 0 5.18533 8.48533" fill="none" preserveAspectRatio="none"><path d={svgProgress.p13a1fe00} fill="black" fillOpacity="0.38"/></svg></span>;
}

function ToolLoading({ text }: { text: string }) {
  // w-fit + self-start：作为 flex-col 子项时不能被拉伸到整行宽，
  // 否则 background-size:100% 会跟着变成整行宽度，扫光要扫完整行才循环，看起来像静止灰字。
  return <span className="tool-loading inline-block w-fit self-start text-[14px] leading-[22px]">
    <style>{`
      .tool-loading{
        color: transparent;
        background-image:
          radial-gradient(closest-side circle at 50% 50%, rgba(0,0,0,0.88) 0%, rgba(0,0,0,0.88) 45%, rgba(0,0,0,0.28) 100%),
          linear-gradient(rgba(0,0,0,0.28), rgba(0,0,0,0.28));
        background-size: 64px 100%, 100% 100%;
        background-repeat: no-repeat, no-repeat;
        background-position: -64px 0, 0 0;
        -webkit-background-clip: text;
        background-clip: text;
        animation: toolScan 1.8s linear infinite;
      }
      @keyframes toolScan{
        from{ background-position: -64px 0, 0 0; }
        to{ background-position: calc(100% + 64px) 0, 0 0; }
      }
    `}</style>
    {text}
  </span>;
}

// 动作执行中的文案：规范要求 text 用自带动词的短句（加载目标网页中的关键信息），
// 执行中由界面补「正在」；已经带时态的文案不再重复加。
function runningActionText(label: string) {
  const action = label.includes("；") ? label.split("；").slice(1).join("；").trim() : label;
  return /^(正在|已)/.test(action) ? action : `正在${action}`;
}

// 服务端下发的 icon 可能是 Figma ReAct 名称，也可能是旧的分类名；
// 统一收敛成 UI 用的 ToolKind。plan.summary 与 tool.call 共用，避免两处映射不一致。
const REACT_ICON_KINDS: ToolKind[] = ["memory", "clarify", "terminal", "think", "skill", "react-read", "react-analyze", "react-generate", "react-check", "react-summarize", "react-execute", "react-fail"];
const LEGACY_ICON_MAP: Record<string, ToolKind> = { time: "search", calculate: "execute", tool: "execute", search: "search", read: "read" };
function toToolKind(rawIcon: string): ToolKind {
  return REACT_ICON_KINDS.includes(rawIcon as ToolKind) ? (rawIcon as ToolKind) : (LEGACY_ICON_MAP[rawIcon] ?? "execute");
}

// 执行意图规范（过程透明度）里的 12 种 type 与 Figma 10083:64848 的 12 个图标一一对应。
// 界面上只靠图标区分类型，文案绝不能出现 type 本身。
const INTENT_ICON: Record<string, ToolKind> = {
  read: "react-read", memory: "memory", clarify: "clarify", run: "terminal", think: "think",
  skill: "skill", analyze: "react-analyze", generate: "react-generate", verify: "react-check",
  summarize: "react-summarize", execute: "react-execute", error: "react-fail",
};
function intentIcon(type: unknown): ToolKind {
  const key = typeof type === "string" ? type.trim() : "";
  return INTENT_ICON[key] ?? toToolKind(key);
}

type Action = AgentRound["actions"][number];
const failed = (action: Action) => action.icon === "fail" || action.icon === "react-fail";

function completedLabel(action: Action) {
  return failed(action) ? action.label : action.label.replace(/^(正在|已经|已)/, "");
}

function stageTitle({ title, actions }: AgentRound) {
  const failure = actions.find(failed);
  if (failure) return failure.label;
  if (title?.startsWith("已")) return title.replace(/^已经?/, "");
  // 常规自检不改变工具组的主题，展开时仍保留检查记录。
  if (actions.length > 1 && actions.at(-1)?.label === "检查回答和工具状态") {
    actions = actions.slice(0, -1);
    if (actions.length === 1) return completedLabel(actions[0]);
  }
  if (actions.length > 1 && actions.every(a => /^计算/.test(a.label))) return `计算 ${actions.length} 个算式`;
  const result = [...actions].reverse().find(a => /^(创建|生成|导出|发送|构建|核对任务条件)/.test(a.label));
  if (result) return completedLabel(result);
  const cities = actions.map(a => /^获取(.+?)天气$/.exec(a.label)?.[1]).filter(Boolean);
  if (cities.length === actions.length && cities.length <= 3) return `获取${cities.join("和")}天气`;
  if (actions.every(a => /^(检索|搜索)/.test(a.label))) return `搜索 ${actions.length} 次`;
  if (actions.every(a => /^读取/.test(a.label))) return `读取 ${actions.length} 项资料`;
  if (actions.every(a => a.icon === "terminal" && /^运行/.test(a.label))) return `运行 ${actions.length} 条命令`;
  if (title && !/^(执行步骤|任务执行|执行过程)$/.test(title)) {
    return /^(未|完成)/.test(title) ? title : `完成${title.replace(/^正在/, "")}`;
  }
  return `${completedLabel(actions[0])}等 ${actions.length} 项操作`;
}

// 旧记录和静态演示缺计时数据，用步骤数生成固定示例值，切换会话或刷新时不跳变。
function durationLabel(ms: number | undefined, english: boolean, steps: number) {
  const elapsed = ms ?? (3 + steps * 2) * 1000;
  const seconds = Math.max(1, Math.round(elapsed / 1000));
  const minutes = Math.floor(seconds / 60);
  const time = [minutes && `${minutes}${english ? "m" : " 分钟"}`, seconds % 60 && `${seconds % 60}${english ? "s" : " 秒"}`].filter(Boolean).join(" ");
  return english ? `Worked for ${time}` : `用时 ${time}`;
}

// 没有新说明的连续调用仍属上一阶段。只取已经发生的操作，不把计划中的槽位算作完成。
function visibleStages(rounds: AgentRound[]) {
  const stages: AgentRound[] = [];
  for (const round of rounds) {
    const prev = stages.at(-1);
    const actions = round.actions.slice(0, round.progress.shown);
    if (prev && !round.summary.trim() && round.round === undefined) {
      const offset = prev.actions.length;
      prev.actions.push(...actions);
      prev.progress = { shown: prev.actions.length, batchStart: offset + round.progress.batchStart };
    } else {
      stages.push({ ...round, actions });
    }
    // 画布的每次操作与普通工具轮次共用同一套逐条展示、折叠和历史回放。
    for (const group of round.drawing ?? []) {
      // 模块共用页面的编排说明。旧记录中的逐图旁白也不再重播。
      const shown = group.actions.length;
      const subject = `「${group.title}」`;
      const withdrawn = group.actions.at(-1)?.label.startsWith("撤回");
      const actions = group.actions.map((action, index) => {
        if (index || action.label.includes(subject)) return action;
        const label = action.label === "设置模块位置和尺寸"
          ? `设置${subject}的位置和尺寸`
          : `在${subject}中${action.label}`;
        return { ...action, label };
      });
      stages.push({
        summary: "",
        title: withdrawn ? `已撤回${subject}` : `已绘制${subject}`,
        actions,
        progress: { shown, batchStart: group.done ? shown : Math.max(0, shown - 1) },
      });
    }
  }
  return stages;
}

function ToolRows({ stage, live, stopped }: { stage: AgentRound; live?: boolean; stopped?: boolean }) {
  const { t } = useLocale();
  return <div className="flex flex-col gap-[12px]">
    {stage.actions.map((action, i) => {
      const pending = i >= stage.progress.batchStart;
      const loading = live && pending && !failed(action);
      return <div key={i} className="flex items-start gap-[8px] text-black/55">
        <span className="mt-[3px] flex shrink-0">{loading ? <RadarArcLoader /> : <TaskIcon type={action.icon} />}</span>
        {loading ? <ToolLoading text={t(runningActionText(action.label))} />
          : <span className="min-w-0 [overflow-wrap:anywhere]">{t(stopped && pending ? action.label : completedLabel(action))}</span>}
      </div>;
    })}
  </div>;
}

function StageRecord({ stage, stopped }: { stage: AgentRound; stopped: boolean }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const { actions } = stage;
  const selected = actions.find(failed) ?? actions.find(a => a.icon === "search" || a.icon === "generate" || a.icon === "react-generate") ?? actions[0];
  return <div className="flex flex-col gap-[12px]">
    {stage.summary && <p>{t(stage.summary)}</p>}
    {actions.length <= 1 ? <ToolRows stage={stage} stopped={stopped} /> : <>
      <button type="button" aria-expanded={open} onClick={() => setOpen(v => !v)}
        className={`${DISCLOSURE_TRIGGER_CLASS} group/stage gap-[8px] max-w-full`}>
        <TaskIcon type={selected.icon} />
        <span className="min-w-0 text-[14px] leading-[22px] font-normal [overflow-wrap:anywhere]">{t(stopped && !failed(selected) ? "已停止生成" : stageTitle(stage))}</span>
        <span aria-hidden className="flex shrink-0 opacity-0 group-hover/stage:opacity-100 group-focus-visible/stage:opacity-100">
          <TaskIcon type="chevron" expanded={open} />
        </span>
      </button>
      {open && <div className="ml-[7px] border-l border-black/10 pl-[16px]"><ToolRows stage={stage} stopped={stopped} /></div>}
    </>}
  </div>;
}

// 等待用户确认的过程态：引导文案先逐字打完，等待态行再出现；
// 卡片由 ChatView 在更晚一点（错帧）挂出，形成「回复 → 工具行 → 确认卡」的先后层次。
function WaitingIntentProcess({ intentBlocks, waitingIntent, instant = false }: {
  intentBlocks?: ReactNode[];
  waitingIntent: { intro: string; pending: boolean };
  instant?: boolean;
}) {
  const reduced = useReducedMotion();
  const skip = instant || !!reduced;
  const [introDone, setIntroDone] = useState(skip);
  useEffect(() => { if (skip) setIntroDone(true); }, [skip]);
  return <div data-testid="process-waiting-intent" data-process-phase="waiting" className="flex w-full max-w-[768px] flex-col gap-[12px] text-[14px] leading-[22px] text-black/85 [overflow-wrap:anywhere]">
    {intentBlocks}
    <p className="whitespace-pre-wrap"><Typewriter instant={skip} text={waitingIntent.intro} speed={24} onDone={() => setIntroDone(true)} /></p>
    {waitingIntent.pending && introDone && <div role="status">
      <ToolRows live stage={{ summary: "", actions: [{ label: "正在等待确认", icon: "react-check" }], progress: { shown: 1, batchStart: 0 } }} />
    </div>}
  </div>;
}

// 动画只推进展示游标，流式数据继续进入消息。下一段和正文均等实际收起动画结束后再挂载。
function StageTimeline({ rounds, running, instant, stopped, durationMs, intentBlocks, onClosed }: {
  rounds: AgentRound[]; running: boolean; instant: boolean; stopped: boolean;
  durationMs?: number; intentBlocks?: ReactNode[]; onClosed?: () => void;
}) {
  const { t, locale } = useLocale();
  const stages = visibleStages(rounds);
  const reduced = useReducedMotion();
  const skip = instant || !!reduced || stopped;
  const [index, setIndex] = useState(0);
  const [typed, setTyped] = useState(false);
  const [shown, setShown] = useState(0);
  const [phase, setPhase] = useState<"live" | "fold" | "pause" | "finish" | "closed">("live");
  const [open, setOpen] = useState(false);
  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;
  const current = skip ? stages.length - 1 : index;
  const stage = stages[current];
  const count = stage.actions.length;
  const ready = skip || typed || !stage.summary;
  const next = current < stages.length - 1;
  const closed = skip ? !running : phase === "closed";

  useEffect(() => {
    if (closed) onClosedRef.current?.();
  }, [closed]);
  useEffect(() => {
    if (skip || phase !== "live" || !ready) return;
    const reveal = shown < count;
    if (!reveal && !next && running) return;
    const timer = window.setTimeout(() => {
      if (reveal) setShown(n => n + 1);
      else if (next) setPhase(count > 1 ? "fold" : "pause");
      else setPhase("finish");
    }, reveal ? 180 : 240);
    return () => window.clearTimeout(timer);
  }, [skip, phase, ready, shown, count, next, running]);
  useEffect(() => {
    if (skip || phase !== "pause") return;
    const timer = window.setTimeout(() => {
      setIndex(i => i + 1);
      setTyped(false);
      setShown(0);
      setPhase("live");
    }, 100);
    return () => window.clearTimeout(timer);
  }, [skip, phase]);
  const steps = stages.reduce((sum, item) => sum + item.actions.length, 0);
  const label = stopped ? t("已停止生成") : durationLabel(durationMs, locale === "en", steps);
  const history = closed ? stages : stages.slice(0, current + (phase === "pause" ? 1 : 0));
  const finishing = phase === "finish";
  const folding = phase === "fold";
  return <div className="flex w-full max-w-[768px] flex-col gap-[12px] text-[14px] leading-[22px] text-black/85 [overflow-wrap:anywhere]" data-process-phase={closed ? "closed" : phase}>
    {closed && <ProcessDisclosure label={label} expanded={open} onToggle={() => setOpen(v => !v)} />}
    {(!closed || open) && <motion.div initial={false} animate={{ height: finishing ? 22 : "auto", opacity: finishing ? 0 : 1 }}
      transition={{ duration: 0.2 }} onAnimationComplete={() => { if (finishing) setPhase("closed"); }}
      className="flex flex-col gap-[12px] overflow-hidden">
      {intentBlocks}
      {history.map((record, i) => <StageRecord key={i} stage={record} stopped={stopped && i === stages.length - 1} />)}
      {!closed && phase !== "pause" && <div key={`live-${current}`} className="flex flex-col gap-[12px]">
        {stage.summary && <p><Typewriter instant={skip} text={t(stage.summary)} speed={24} onDone={() => setTyped(true)} /></p>}
        {ready && <motion.div initial={false} animate={{ height: folding ? 22 : "auto", opacity: folding ? 0 : 1 }}
          transition={{ duration: 0.2 }} onAnimationComplete={() => { if (folding) setPhase("pause"); }} className="overflow-hidden">
          <ToolRows stage={{ ...stage, actions: stage.actions.slice(0, skip ? count : shown) }} live={running && !next} />
          {running && !next && (skip || shown === count) && stage.progress.batchStart >= count &&
            <div className={count ? "mt-[12px]" : ""}><ToolLoading text={t("正在思考")} /></div>}
        </motion.div>}
      </div>}
    </motion.div>}
  </div>;
}

function Typewriter({ text, speed = 30, className, onDone, instant = false }: { text: string; speed?: number; className?: string; onDone?: () => void; instant?: boolean }) {
  // instant=true：历史消息直接完整显示，不重播打字动画（重新进入会话/切换任务时用）
  const [count, setCount] = useState(instant ? text.length : 0);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  useEffect(() => {
    if (instant) {
      setCount(text.length);
      onDoneRef.current?.();
      return;
    }
    setCount(0);
    let i = 0;
    const id = window.setInterval(() => {
      i += 1;
      setCount(i);
      if (i >= text.length) {
        window.clearInterval(id);
        onDoneRef.current?.();
      }
    }, speed);
    return () => window.clearInterval(id);
  }, [text, speed, instant]);
  return <span className={className}>{text.slice(0, count)}</span>;
}

const PROCESS_PRESETS: Record<ProcessVariant, ProcessPreset> = {
  requirement: {
    summary: "这份演示要讲给谁听、重点讲什么，会影响页数和风格。",
    running: "正在梳理制作需求",
    title: "需求梳理",
    actions: [
      { label: "读取项目背景与参考资料", icon: "react-read" },
      { label: "拆解受众与表达重点", icon: "react-analyze" },
      { label: "拟定页数与风格建议", icon: "react-generate" },
      { label: "汇总待确认的需求清单", icon: "react-summarize" },
    ],
  },
  outline: {
    summary: "按确认的需求排出大纲，看看每一页该讲什么。",
    running: "正在编排大纲结构",
    title: "大纲编排",
    actions: [
      { label: "载入已确认的需求", icon: "react-read" },
      { label: "拆解叙事层级与重点", icon: "react-analyze" },
      { label: "编排页面顺序与标题", icon: "react-generate" },
      { label: "核对大纲的完整与均衡", icon: "react-check" },
      { label: "输出可确认的大纲", icon: "react-summarize" },
    ],
  },
  ppt: {
    summary: "大纲已确认，接下来逐页补充正文、图表和配图。",
    running: "正在生成页面内容",
    title: "页面生成",
    actions: [
      { label: "载入已确认的大纲", icon: "react-read" },
      { label: "撰写每页正文内容", icon: "react-generate" },
      { label: "匹配版式与配图方案", icon: "react-analyze" },
      { label: "渲染页面与图表", icon: "react-execute" },
      { label: "检查排版与内容一致性", icon: "react-check" },
      { label: "输出可预览文件", icon: "react-summarize" },
    ],
  },
};

function ProcessDisclosure({ label, expanded, onToggle }: { label: string; expanded: boolean; onToggle: () => void }) {
  return (
    <button type="button" aria-expanded={expanded} onClick={onToggle} className={`${DISCLOSURE_TRIGGER_CLASS} gap-[4px]`}>
      <span className={DISCLOSURE_LABEL_CLASS}>{label}</span>
      <TaskIcon type="chevron" expanded={expanded} />
    </button>
  );
}

function LocalDeletionProcess({ stage, stopped, durationMs, summary, instant = false }: { stage: LocalDeletionStage; stopped: boolean; durationMs?: number; summary?: string; instant?: boolean }) {
  const { t, locale } = useLocale();
  const reduced = useReducedMotion();
  const [expanded, setExpanded] = useState(false);
  const completed = !stopped && (stage === "deleted" || stage === "kept" || stage === "simulated");
  const active = !stopped && (stage === "identify" || stage === "check" || stage === "waiting");
  const status = stopped ? "已停止，未执行删除" : {
    identify: "正在识别删除请求",
    check: "正在核对删除目标",
    waiting: "正在等待删除审批",
    "needs-target": "需要明确删除目标",
    deleted: "执行删除",
    kept: "拒绝删除",
    simulated: "允许删除（演示）",
    failed: "未执行删除",
  }[stage];

  return (
    <div aria-label={t("删除审批")} data-testid="local-deletion-process"
      data-deletion-stage={stopped ? "stopped" : stage}
      className="flex w-full max-w-[768px] flex-col gap-[12px]">
      {completed && <ProcessDisclosure label={durationLabel(durationMs, locale === "en", 1)} expanded={expanded} onToggle={() => setExpanded(value => !value)} />}
      {active ? (
        <div className="flex flex-col gap-[12px] text-[14px] leading-[22px] text-black/85">
          <p><Typewriter instant={instant || !!reduced} text={t(summary || "正在处理删除请求")} speed={24} /></p>
          <ToolRows live stage={{ summary: "", actions: [{ label: status, icon: "react-check" }], progress: { shown: 1, batchStart: 0 } }} />
        </div>
      ) : (!completed || expanded) && (
        <div role="status" className="flex items-center gap-[8px] text-[14px] leading-[22px] text-[rgba(0,0,0,0.60)]">
          <TaskIcon type={stopped || stage === "failed" ? "react-fail" : stage === "needs-target" ? "clarify" : "react-check"} />
          {t(status)}
        </div>
      )}
    </div>
  );
}

function ExecutionProcess({ running, stopped = false, waitingApproval = false, waitingConfirmation = false, processStatus, localDeletionStage, instant = false, progress, controlled = false, summary, rounds, durationMs, intentBlocks, waitingIntent, onProgress, variant = "requirement", preset: customPreset, onGoalDone }: { running: boolean; stopped?: boolean; waitingApproval?: boolean; waitingConfirmation?: boolean; processStatus?: "failed" | "executed" | "unknown"; localDeletionStage?: LocalDeletionStage; instant?: boolean; progress?: { shown: number; batchStart: number }; controlled?: boolean; summary?: string; rounds?: AgentRound[]; durationMs?: number; intentBlocks?: ReactNode[]; waitingIntent?: { intro: string; pending: boolean }; onProgress?: (p: { shown: number; batchStart: number }) => void; variant?: ProcessVariant; preset?: ProcessPreset; onGoalDone?: () => void }) {
  const { t } = useLocale();
  const preset = customPreset ?? PROCESS_PRESETS[variant];
  const total = preset.actions.length;
  const [shown, setShown] = useState(progress?.shown ?? 0);
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  const onDoneRef = useRef(onGoalDone);
  onDoneRef.current = onGoalDone;

  // 仅本地演示按计时器推进。真实请求的步骤完全来自事件流。
  useEffect(() => {
    if (!running || controlled || instant || localDeletionStage || shown >= total) return;
    const timer = window.setTimeout(() => {
      setShown(shown + 1);
      onProgressRef.current?.({ shown: shown + 1, batchStart: shown });
    }, shown ? 900 + Math.floor(Math.random() * 700) : 320);
    return () => window.clearTimeout(timer);
  }, [running, controlled, instant, localDeletionStage, shown, total]);

  const approval = !!(localDeletionStage || waitingApproval || waitingConfirmation || processStatus);
  useEffect(() => {
    if (approval && !running) onDoneRef.current?.();
  }, [approval, running]);

  if (localDeletionStage) return <LocalDeletionProcess stage={localDeletionStage} stopped={stopped} durationMs={durationMs} summary={summary} instant={instant} />;
  // 同一任务的 Agent 流程中途再发起一轮意图确认：前面已回答的记录、这轮引导文案与等待态
  // 全部收在过程里，不铺成过程外的独立消息；回答后继续沿用这条过程，最终收起成「用时 X 秒」。
  if (waitingIntent) {
    return <WaitingIntentProcess intentBlocks={intentBlocks} waitingIntent={waitingIntent} instant={instant} />;
  }
  if (waitingApproval || waitingConfirmation) {
    return <div role="status" className="text-[14px] leading-[22px]">
      <ToolRows live stage={{ summary: "", actions: [{ label: waitingConfirmation ? "正在等待确认" : "正在等待审批", icon: "react-check" }], progress: { shown: 1, batchStart: 0 } }} />
    </div>;
  }
  if (processStatus) {
    const label = processStatus === "unknown"
        ? "删除结果未知，已禁止重试"
        : processStatus === "executed"
          ? "删除已执行，但后续处理失败"
          : "审批恢复失败，删除未执行且不可重试";
    return <div role="status" aria-live="polite" className="w-full max-w-[768px] text-[14px] leading-[22px] text-[rgba(0,0,0,0.6)]">{t(label)}</div>;
  }

  if (controlled && running && !rounds?.length && !summary && !progress?.shown) {
    if (intentBlocks?.length) return (
      <div className="flex w-full max-w-[768px] flex-col gap-[12px] text-[14px] leading-[22px] text-black/85">
        {intentBlocks}
        <ToolLoading text={t(customPreset?.running ?? "正在思考")} />
      </div>
    );
    return <ToolLoading text={t(customPreset?.running ?? "正在思考")} />;
  }

  // 旧资料库只存了 preset，缺少 rounds。和实时记录走同一个展示组件。
  const actions = controlled && !customPreset ? [] : preset.actions;
  const liveProgress = controlled || instant ? progress : { shown, batchStart: Math.max(0, shown - 1) };
  const records = rounds?.length ? rounds : [{
    summary: summary ?? (controlled && !customPreset ? "" : preset.summary ?? preset.goal ?? preset.running),
    title: preset.title,
    actions,
    progress: (running || stopped) && liveProgress ? liveProgress : { shown: actions.length, batchStart: actions.length },
  }];
  return <StageTimeline rounds={records} running={running} instant={instant} stopped={stopped}
    durationMs={durationMs} intentBlocks={intentBlocks} onClosed={onGoalDone} />;
}

function MergedProcess({ presets, durationMs }: { presets: ProcessPreset[]; durationMs?: number }) {
  const rounds = presets.map(preset => ({
    summary: preset.summary ?? preset.running,
    title: preset.title,
    actions: preset.actions,
    progress: { shown: preset.actions.length, batchStart: preset.actions.length },
  }));
  return <StageTimeline rounds={rounds} running={false} instant stopped={false} durationMs={durationMs} />;
}

export { ExecutionProcess, MergedProcess, PROCESS_PRESETS, Typewriter, intentIcon, toToolKind, runningActionText };
