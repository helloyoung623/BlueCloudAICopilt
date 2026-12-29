import { ThinkingLoader } from "./thinking-loader";
import { Children, useEffect, useRef, useState, type ReactNode } from "react";
import { motion, useReducedMotion } from "motion/react";
import { RadarArcLoader } from "./radar-arc-loader";
import svgProgress from "@/imports/渐进式ReAct/svg-x4n03n8we0";
import TOOL_ICONS from "../../../server/tool-icons.json";
import { useLocale } from "../i18n";

// 执行过程里一种步骤图标的语义键；界面只用它选图标，不显示 type 文字。
export type ToolKind = "clock" | "search" | "read" | "extract" | "analyze" | "generate" | "check" | "summarize" | "execute" | "fail" | "chevron"
  | "memory" | "clarify" | "terminal" | "think" | "skill" | "react-read" | "react-analyze" | "react-generate" | "react-check" | "react-summarize" | "react-execute" | "react-fail" | "react-cancel";

// 已注册工具以实际调用名为准。旧事件和扩展工具保留其显式图标。
const toolIcons = new Map(Object.entries(TOOL_ICONS));
const aliases = new Map<string, ToolKind>([["time", "clock"], ["calculate", "react-analyze"], ["tool", "execute"]]);
export function toolIcon(name: unknown, fallback: unknown = ""): ToolKind {
  const icon = toolIcons.get(typeof name === "string" ? name : "") ?? (typeof fallback === "string" ? fallback : "");
  if (Object.prototype.hasOwnProperty.call(REACT_ICONS, icon) || ["clock", "search", "read", "extract", "analyze", "generate", "check", "summarize", "execute", "fail"].includes(icon)) {
    return icon as ToolKind;
  }
  return aliases.get(icon) ?? "execute";
}

export type AgentStage = {
  summary?: string;
  title?: string;
  actions: { label: string; icon: ToolKind }[];
  /** 当前阶段第一个执行中的动作索引。省略表示所有动作均已结束。 */
  pendingFrom?: number;
  after?: ReactNode;
  sourceRound?: number;
  drawingGroup?: boolean;
};

export type AgentProcessProps = {
  stages: AgentStage[];
  running: boolean;
  stopped?: boolean;
  instant?: boolean;
  durationMs?: number;
  intro?: ReactNode;
  onClosed?: () => void;
  holdOpen?: boolean;
  /** 真实聊天只在终态缩短积压的展示节奏，不影响仍在执行的过程。 */
  accelerateOnCompletion?: boolean;
  onVisibleStageAction?: (round: number) => void;
};

export const PROCESS_LAYOUT = "flex w-full max-w-[768px] flex-col gap-[var(--bc-space-s3)] text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)] [overflow-wrap:anywhere]";
export const PROCESS_ANSWER_SPACING = "mt-[var(--bc-space-s3)]";

// 用时和工具组折叠入口的统一 hover 反馈：
// 文字与 chevron 一起从 0.38 加深到正文色 0.88，和下方正文文案保持一致。
// 用 button 自身的 :hover 而非 group-hover：group-hover 要求目标元素是 .group 的后代，
// 而这里 button 本身就是 hover 目标，用 group-hover 不会命中。
// Chevron 的 fill-opacity 是 SVG presentation attribute，CSS 声明可覆盖它。
const DISCLOSURE_LABEL_CLASS = "text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] whitespace-nowrap font-normal";
const DISCLOSURE_TRIGGER_CLASS = "flex self-start items-center text-left text-[color:var(--bc-content-tertiary)] transition-colors hover:text-[color:var(--bc-content-primary)] [&_path]:transition-[fill-opacity] hover:[&_path]:[fill-opacity:0.88]";

const REACT_ICONS: Partial<Record<ToolKind, string>> = {
  memory: "/assets/react-memory.svg", clarify: "/assets/react-clarify.svg", terminal: "/assets/react-terminal.svg",
  think: "/assets/react-think.svg", skill: "/assets/react-skill.svg", "react-read": "/assets/react-read.svg",
  "react-analyze": "/assets/react-analyze.svg", "react-generate": "/assets/react-generate.svg",
  "react-check": "/assets/react-check.svg", "react-summarize": "/assets/react-summarize.svg",
  "react-execute": "/assets/react-execute.svg", "react-fail": "/assets/react-fail.svg", "react-cancel": "/assets/react-cancel.svg",
};
export function TaskIcon({ type, expanded = false }: { type: ToolKind; expanded?: boolean }) {
  const wrap = (content: React.ReactNode) => <span data-tool-icon={type} className="relative size-[16px] shrink-0 overflow-hidden">{content}</span>;
  if (type === "clock") return wrap(<svg viewBox="0 0 16 16" className="size-[16px]" fill="none">
    <path d="M8 1.33a6.67 6.67 0 1 0 0 13.34A6.67 6.67 0 0 0 8 1.33Zm0 1.34a5.33 5.33 0 1 1 0 10.66A5.33 5.33 0 0 1 8 2.67ZM7.33 4.67h1.34V8h2.66v1.33h-4Z" fill="black" fillOpacity="0.38" fillRule="evenodd" />
  </svg>);
  const reactSrc = REACT_ICONS[type];
  // Figma 9140:34485 already contains Gray15 at 38% opacity. Do not apply
  // the generic external icon opacity a second time.
  if (type === "react-cancel" && reactSrc) return wrap(<img src={reactSrc} alt="" className="absolute inset-0 size-[16px]" />);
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

export function ToolLoading({ text }: { text: string }) {
  // w-fit + self-start：作为 flex-col 子项时不能被拉伸到整行宽，
  // 否则 background-size:100% 会跟着变成整行宽度，扫光要扫完整行才循环，看起来像静止灰字。
  return <span className="tool-loading inline-block w-fit self-start text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)]">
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
export function runningActionText(label: string) {
  const action = label.includes("；") ? label.split("；").slice(1).join("；").trim() : label;
  return /^(正在|已)/.test(action) || action === "等待你的回答" ? action : `正在${action}`;
}

type Action = AgentStage["actions"][number];
const failed = (action: Action) => action.icon === "fail" || action.icon === "react-fail" || action.icon === "react-cancel";

function completedLabel(action: Action) {
  return failed(action) ? action.label : action.label.replace(/^(正在|已经|已)/, "");
}

function stageTitle({ title, actions }: AgentStage) {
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

export function hasMeasuredProcessDuration(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
export function durationLabel(elapsed: number, english: boolean) {
  const seconds = Math.max(1, Math.round(elapsed / 1000));
  const minutes = Math.floor(seconds / 60);
  const time = [minutes && `${minutes}${english ? "m" : " 分钟"}`, seconds % 60 && `${seconds % 60}${english ? "s" : " 秒"}`].filter(Boolean).join(" ");
  return english ? `Worked for ${time}` : `用时 ${time}`;
}

export function ToolRows({ stage, live, stopped }: { stage: AgentStage; live?: boolean; stopped?: boolean }) {
  const { t } = useLocale();
  return <div className="flex flex-col gap-[var(--bc-space-s3)]">
    {stage.actions.map((action, i) => {
      const pending = i >= (stage.pendingFrom ?? stage.actions.length);
      const loading = live && pending && !failed(action);
      return <div key={i} className="flex items-start gap-[var(--bc-space-s2)] text-[color:var(--bc-content-secondary)]">
        <span className="mt-[3px] flex shrink-0">{loading ? <RadarArcLoader /> : <TaskIcon type={action.icon} />}</span>
        {loading ? <ToolLoading text={t(runningActionText(action.label))} />
          : <span className="min-w-0 [overflow-wrap:anywhere]">{t(stopped && pending ? action.label : completedLabel(action))}</span>}
      </div>;
    })}
  </div>;
}

export function StageRecord({ stage, stopped }: { stage: AgentStage; stopped: boolean }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const { actions } = stage;
  const title = actions.length > 1 ? stageTitle(stage) : "";
  const selected = actions.find(failed) ?? actions.find(action => completedLabel(action) === title) ?? actions[0];
  return <div className="flex flex-col gap-[var(--bc-space-s3)]">
    {stage.summary && <p>{t(stage.summary)}</p>}
    {actions.length === 0 ? null : actions.length === 1 ? <ToolRows stage={stage} stopped={stopped} /> : <>
      <button type="button" aria-expanded={open} onClick={() => setOpen(v => !v)}
        className={`${stage.drawingGroup ? DISCLOSURE_TRIGGER_CLASS.replace("text-[color:var(--bc-content-tertiary)]", "text-[color:var(--bc-content-secondary)]") : DISCLOSURE_TRIGGER_CLASS} group/stage gap-[var(--bc-space-s2)] max-w-full`}>
        <TaskIcon type={selected.icon} />
        <span className="min-w-0 text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] font-normal [overflow-wrap:anywhere]">{t(stopped && !failed(selected) ? "已停止生成" : title)}</span>
        <span aria-hidden className={`flex shrink-0 ${open ? "opacity-100" : "opacity-0 group-hover/stage:opacity-100 group-focus-visible/stage:opacity-100"}`}>
          <TaskIcon type="chevron" expanded={open} />
        </span>
      </button>
      {open && <ToolRows stage={stage} stopped={stopped} />}
    </>}
    {stage.after}
  </div>;
}


/** 每次任务用独立的 key。只传已发生的动作，历史记录传 instant。 */
export function AgentProcess({ stages, running, stopped = false, instant = false, durationMs, intro, onClosed, holdOpen = false, accelerateOnCompletion = false, onVisibleStageAction }: AgentProcessProps) {
  const active = running && !stopped;
  const records = stopped ? stages.filter(stage => stage.summary?.trim() || stage.actions.length) : stages;
  const hasIntro = stopped && Children.toArray(intro).some(node => typeof node !== "string" || node.trim());
  const empty = records.length === 0 && !hasIntro;
  const { t } = useLocale();
  const closed = useRef(onClosed);
  closed.current = onClosed;
  useEffect(() => {
    if (empty && !active) closed.current?.();
  }, [empty, active]);
  if (empty && stopped) return <div className={PROCESS_LAYOUT} data-process-phase="closed">
    <span role="status" className={`${DISCLOSURE_LABEL_CLASS} text-[color:var(--bc-content-tertiary)]`}>{t("已停止生成")}</span>
  </div>;
  if (empty) return active ? <div className={PROCESS_LAYOUT}>{intro}<ThinkingLoader /></div> : null;
  return <StageTimeline stages={records} running={active} stopped={stopped} instant={instant}
    durationMs={durationMs} intro={intro} onClosed={onClosed} holdOpen={holdOpen} accelerateOnCompletion={accelerateOnCompletion} onVisibleStageAction={onVisibleStageAction} />;
}

// 动画只推进展示游标，流式数据继续进入消息。下一段和正文均等实际收起动画结束后再挂载。
function StageTimeline({ stages, running, instant, stopped, durationMs, intro, onClosed, holdOpen, accelerateOnCompletion, onVisibleStageAction }: {
  stages: AgentStage[]; running: boolean; instant: boolean; stopped: boolean;
  durationMs?: number; intro?: ReactNode; onClosed?: () => void; holdOpen: boolean; accelerateOnCompletion: boolean; onVisibleStageAction?: (round: number) => void;
}) {
  const { t, locale } = useLocale();
  const reduced = useReducedMotion();
  const skip = instant || !!reduced || stopped;
  const [index, setIndex] = useState(0);
  const [typed, setTyped] = useState(false);
  const [shown, setShown] = useState(0);
  const [phase, setPhase] = useState<"live" | "fold" | "pause" | "finish" | "closed">("live");
  const [open, setOpen] = useState(false);
  const [completionPace, setCompletionPace] = useState(1);
  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;
  const current = skip ? stages.length - 1 : Math.min(index, stages.length - 1);
  const stage = stages[current] ?? { actions: [] };
  const count = stage.actions.length;
  const ready = skip || typed || !stage.summary;
  const next = current < stages.length - 1;
  const closed = !holdOpen && (skip ? !running : phase === "closed");

  useEffect(() => {
    if (!closed && !stopped && !instant && onVisibleStageAction) {
      // 只有已实际提交到行里的操作才通知业务，非计划占位；减少动效时历史行也是真实渲染。
      const visible = stages.slice(0, current).filter(item=>item.actions.length);
      if (ready && (skip ? count : shown) > 0) visible.push(stage);
      for(const item of visible) if(item.sourceRound !== undefined) onVisibleStageAction(item.sourceRound);
    }
  }, [closed, stopped, instant, onVisibleStageAction, stages, current, ready, skip, shown, count, stage]);
  useEffect(() => {
    if (closed) onClosedRef.current?.();
  }, [closed]);
  // 正文已经可用时，不必让密集工具的历史动画按实时速度继续排队。
  // 根据真实剩余阶段估算原展示耗时；短流程照旧，密集积压统一快速逐字、逐行及折叠。
  // 缩短后的节奏只在本次收尾使用，不改记录本身，也保留最后 200ms 的收起过渡。
  useEffect(() => {
    if (!accelerateOnCompletion || running || holdOpen || skip || phase === "finish" || phase === "closed" || completionPace !== 1) return;
    const estimate = stages.slice(current).reduce((ms, item, offset) => {
      const chars = offset === 0 && ready ? 0 : (item.summary?.length ?? 0);
      const actions = offset === 0 ? Math.max(0, item.actions.length - shown) : item.actions.length;
      return ms + chars * 24 + actions * 180 + 240 + (offset < stages.length - current - 1 ? 100 + (item.actions.length > 1 ? 200 : 0) : 0);
    }, 0);
    if (estimate > 2500) setCompletionPace(Math.max(0.02, 650 / estimate));
  }, [accelerateOnCompletion, running, holdOpen, skip, phase, completionPace, stages, current, ready, shown]);
  useEffect(() => {
    if (skip || phase !== "live" || !ready) return;
    const reveal = shown < count;
    if (!reveal && !next && (running || holdOpen)) return;
    const timer = window.setTimeout(() => {
      if (reveal) setShown(n => n + 1);
      else if (next) setPhase(count > 1 ? "fold" : "pause");
      else setPhase("finish");
    }, Math.max(8, (reveal ? 180 : 240) * completionPace));
    return () => window.clearTimeout(timer);
  }, [skip, phase, ready, shown, count, next, running, holdOpen, completionPace]);
  useEffect(() => {
    if (skip || phase !== "pause") return;
    const timer = window.setTimeout(() => {
      setIndex(i => i + 1);
      setTyped(false);
      setShown(0);
      setPhase("live");
    }, Math.max(8, 100 * completionPace));
    return () => window.clearTimeout(timer);
  }, [skip, phase, completionPace]);
  const label = stopped ? t("已停止生成") : !hasMeasuredProcessDuration(durationMs) ? t("执行过程") : durationLabel(durationMs, locale === "en");
  const history = closed ? stages : stages.slice(0, current + (phase === "pause" ? 1 : 0));
  const finishing = phase === "finish";
  const folding = phase === "fold";
  return <div className={PROCESS_LAYOUT} data-process-phase={closed ? "closed" : holdOpen && !running && !stopped ? "waiting" : phase}>
    {closed && <ProcessDisclosure label={label} expanded={open} onToggle={() => setOpen(v => !v)} />}
    {(!closed || open) && <motion.div initial={false} animate={{ height: finishing ? 22 : "auto", opacity: finishing ? 0 : 1 }}
      transition={{ duration: 0.2 }} onAnimationComplete={() => { if (finishing) setPhase("closed"); }}
      className="flex flex-col gap-[var(--bc-space-s3)] overflow-hidden">
      {intro}
      {history.map((record, i) => <StageRecord key={i} stage={record} stopped={stopped && i === stages.length - 1} />)}
      {!closed && phase !== "pause" && <div key={`live-${current}`} className="flex flex-col gap-[var(--bc-space-s3)]">
        {stage.summary && <p><Typewriter instant={skip} text={t(stage.summary)} speed={24} step={Math.ceil(1 / completionPace)} onDone={() => setTyped(true)} /></p>}
        {ready && !(stage.after && count === 0 && !running) && <motion.div initial={false} animate={{ height: folding ? 22 : "auto", opacity: folding ? 0 : 1 }}
          transition={{ duration: folding ? Math.max(0.016, 0.2 * completionPace) : 0.2 }} onAnimationComplete={() => { if (folding) setPhase("pause"); }} className="overflow-hidden">
          <ToolRows stage={{ ...stage, actions: stage.actions.slice(0, skip ? count : shown) }} live={running && !next} />
          {running && !next && (skip || shown === count) && (stage.pendingFrom ?? stage.actions.length) >= count &&
            <div className={count ? "mt-[var(--bc-space-s3)]" : ""}><ThinkingLoader /></div>}
        </motion.div>}
        {ready && (skip || shown >= count) && stage.after}
      </div>}
    </motion.div>}
  </div>;
}

export function Typewriter({ text, speed = 30, step = 1, className, onDone, instant = false }: { text: string; speed?: number; step?: number; className?: string; onDone?: () => void; instant?: boolean }) {
  // instant=true：历史消息直接完整显示，不重播打字动画（重新进入会话/切换任务时用）
  const [count, setCount] = useState(instant ? text.length : 0);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  // 快进只增大后续字符推进量，不因终态变速重新播放已显示文字。
  const stepRef = useRef(step);
  stepRef.current = step;
  useEffect(() => {
    if (instant) {
      setCount(text.length);
      onDoneRef.current?.();
      return;
    }
    setCount(0);
    let i = 0;
    const id = window.setInterval(() => {
      i = Math.min(text.length, i + stepRef.current);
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

export function ProcessDisclosure({ label, expanded, onToggle }: { label: string; expanded: boolean; onToggle: () => void }) {
  return (
    <button type="button" aria-expanded={expanded} onClick={onToggle} className={`${DISCLOSURE_TRIGGER_CLASS} gap-[var(--bc-space-s1)]`}>
      <span className={DISCLOSURE_LABEL_CLASS}>{label}</span>
      <TaskIcon type="chevron" expanded={expanded} />
    </button>
  );
}
