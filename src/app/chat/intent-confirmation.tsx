import { useRef, useState } from "react";
import type { IntentAnswer, IntentAnswerRound, IntentConfirmation, IntentQuestion, Message } from "./types";
import { isOtherOption } from "./intent-options.mjs";
import { TaskIcon } from "./execution-process";
import { useLocale } from "../i18n";

const blankAnswer = (): IntentAnswer => ({ values: [], other: "", otherSelected: false, text: "", skipped: false });
const exceedsOptionLimit = (question: IntentConfirmation["questions"][number]) => {
  if (question.type === "text") return false;
  const regular = question.options.filter(option => !isOtherOption(option));
  return regular.length + Number(question.allowOther || regular.length !== question.options.length) > 5;
};

function isAnswered(group: IntentConfirmation, index: number): boolean {
  const question = group.questions[index];
  const answer = group.answers[question.id];
  if (!answer) return false;
  if (answer.skipped) return true;
  if (question.type === "text") return Boolean(answer.text.trim());
  return answer.values.some(value => !isOtherOption(value)) || (answer.otherSelected && Boolean(answer.other.trim()));
}

// 一条执行过程上归属的意图确认回答记录：新数据按轮次存在 answeredIntents，
// 旧历史只存了单轮的 answeredIntent / intentIntro，这里统一成同一种结构。
export function intentRoundsOf(message: Message): IntentAnswerRound[] {
  if (message.answeredIntents?.length) return message.answeredIntents;
  if (message.answeredIntent) return [{ intro: message.intentIntro || "", group: message.answeredIntent }];
  return [];
}

export function formatIntentAnswers(group: IntentConfirmation): string {
  return group.questions.map(question => {
    const answer = group.answers[question.id];
    const value = answer?.skipped ? "已跳过" : question.type === "text" ? answer?.text.trim()
      : [...(answer?.values ?? []).filter(value => !isOtherOption(value)), ...(answer?.otherSelected && answer.other.trim() ? [answer.other.trim()] : [])].join("、");
    return `${question.title}\n${value || "已跳过"}`;
  }).join("\n\n");
}

// 已回答问题的展示文案（「用户已回答问题」详情卡）：
// 选择题多个选项用「；」分隔，文本题保留原换行；跳过或没答出有效内容的题显示为跳过。
export function intentAnswerText(question: IntentQuestion, answer: IntentAnswer | undefined): { skipped: boolean; text: string } {
  if (!answer || answer.skipped) return { skipped: true, text: "" };
  if (question.type === "text") {
    const text = answer.text.trim();
    return text ? { skipped: false, text } : { skipped: true, text: "" };
  }
  const values = [
    ...answer.values.filter(value => !isOtherOption(value)),
    ...(answer.otherSelected && answer.other.trim() ? [answer.other.trim()] : []),
  ];
  return values.length ? { skipped: false, text: values.join("；") } : { skipped: true, text: "" };
}

// 确认完成后，执行过程里保留一条「用户已回答问题」记录（Figma 11308:85080）：
// 平时只露出一行图标 + 文案，hover/聚焦时右侧才出现展开箭头；点击展开浅灰底的回答详情卡，
// 卡片与文案左对齐（缩进 24px = 图标 16 + 间距 8），宽度撑满对话内容列。
// variant="process" 时作为 Agent 执行过程里的一步，颜色/交互与过程步骤行保持一致。
export function IntentAnsweredQuestions({ group, variant = "standalone" }: { group: IntentConfirmation; variant?: "standalone" | "process" }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const inProcess = variant === "process";
  const answers = group.questions.map(question => ({ question, answer: intentAnswerText(question, group.answers[question.id]) }));
  return (
    <section aria-label={t("用户已回答问题")} data-testid="intent-answered" data-intent-answered-variant={variant} className="flex w-full flex-col">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(value => !value)}
        className={`group flex w-fit max-w-full items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r2)] text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--bc-line-color-default)] ${inProcess ? "text-[color:var(--bc-content-secondary)] transition-colors hover:text-[color:var(--bc-content-primary)] [&_path]:transition-[fill-opacity] hover:[&_path]:[fill-opacity:0.88]" : ""}`}
      >
        <img src="/assets/react-question.svg" alt="" className={`size-[16px] shrink-0 opacity-[0.38] ${inProcess ? "transition-opacity group-hover:opacity-[0.88] group-focus-visible:opacity-[0.88]" : ""}`} />
        <span className={`whitespace-nowrap text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] ${inProcess ? "" : "text-[color:var(--bc-content-primary)]"}`}>{t("用户已回答问题")}</span>
        <span aria-hidden className={`flex shrink-0 transition-[opacity,transform] ${open ? "rotate-90 opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"}`}>
          <TaskIcon type="chevron" expanded={false} />
        </span>
      </button>
      {open && (
        <div data-testid="intent-answer-detail" className="mt-[var(--bc-space-s2)] ml-[var(--bc-space-s6)] flex flex-col gap-[var(--bc-space-s4)] rounded-[var(--bc-radius-r4)] bg-[var(--bc-bg-gray-default)] px-[var(--bc-space-s4)] py-[var(--bc-space-s3)]">
          {answers.map(({ question, answer }) => (
            <div key={question.id} className="flex flex-col gap-[var(--bc-space-s1)]">
              <p className="text-[length:var(--bc-font-size-default-s2)] font-medium leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)] [overflow-wrap:anywhere]">{question.title}</p>
              {answer.skipped
                ? <p className="text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-tertiary)]">{t("跳过")}</p>
                : <p className="whitespace-pre-wrap text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)] [overflow-wrap:anywhere]">{answer.text}</p>}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function IntentConfirmationCard({ group, onChange, onSubmit, onCancel }: {
  group: IntentConfirmation;
  onChange: (group: IntentConfirmation) => void;
  onSubmit: (group: IntentConfirmation) => Promise<void>;
  onCancel: () => void;
}) {
  const submitted = useRef(false);
  const composing = useRef(false);
  const otherInput = useRef<HTMLInputElement>(null);
  if (group.questions.length > 4 || group.questions.some(exceedsOptionLimit)) {
    return <section aria-label="确认问题" data-testid="intent-confirmation" className="w-full rounded-[var(--bc-radius-r5)] border border-[var(--bc-line-gray-default)] bg-white p-[var(--bc-space-s4)]">
      <p role="alert" className="text-[length:var(--bc-font-size-default-s2)] text-[color:var(--bc-content-primary)]">此问题组超出数量限制，无法显示。请关闭后重新发起请求。</p>
      <button type="button" onClick={onCancel} className="mt-[var(--bc-space-s3)] rounded-[var(--bc-radius-r3)] border border-[var(--bc-line-gray-default)] px-[var(--bc-space-s4)] py-[5px] text-[length:var(--bc-font-size-default-s2)] font-normal">关闭</button>
    </section>;
  }
  const question = group.questions[group.current];
  const savedAnswer = group.answers[question.id] ?? blankAnswer();
  const answer = { ...savedAnswer, values: savedAnswer.values.filter(value => !isOtherOption(value)), otherSelected: savedAnswer.otherSelected && Boolean(savedAnswer.other.trim()) };
  const multi = group.questions.length > 1;
  const showSkip = multi && group.current < group.questions.length - 1;
  const actionLabel = showSkip ? "下一题" : "提交";
  const options = question.options.filter(option => !isOtherOption(option));
  const allowOther = question.allowOther || options.length !== question.options.length;
  const withAnswer = (next: IntentAnswer): IntentConfirmation => ({
    ...group, answers: { ...group.answers, [question.id]: next },
  });
  const finishOrAdvance = (next: IntentConfirmation) => {
    const unanswered = next.questions.findIndex((_, index) => !isAnswered(next, index));
    if (unanswered < 0) {
      if (!submitted.current) {
        submitted.current = true;
        void onSubmit(next).finally(() => { submitted.current = false; });
      }
      return;
    }
    onChange({ ...next, current: unanswered });
  };
  const selectSingle = (value: string) => {
    const next = withAnswer({ ...blankAnswer(), values: [value] });
    finishOrAdvance(next);
  };
  const answerValid = answer.skipped || (question.type === "text"
    ? Boolean(answer.text.trim())
    : answer.values.length > 0 || (answer.otherSelected && Boolean(answer.other.trim())));
  return (
    <section
      aria-label="确认问题" data-testid="intent-confirmation"
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={() => { composing.current = false; }}
      onKeyDown={event => {
        // Only the final question gains a submit shortcut; previous questions keep their existing navigation.
        if (showSkip || event.defaultPrevented || event.key !== "Enter" || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey
          || composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        // Let focused buttons (including options, back, close and submit) retain their native Enter action.
        if (!(event.target instanceof HTMLElement) || !event.currentTarget.contains(event.target) || event.target.closest("button")) return;
        event.preventDefault();
        if (answerValid && !event.repeat) finishOrAdvance(withAnswer({ ...answer, skipped: false }));
      }}
      className="w-full overflow-hidden rounded-[var(--bc-radius-r5)] border border-[var(--bc-line-gray-default)] bg-[var(--bc-bg-gray-container)] shadow-[0_0_12px_rgba(24,24,24,0.08)]"
    >
      <header className="flex items-center gap-[var(--bc-space-s2)] p-[var(--bc-space-s4)]">
        <h2 className="min-w-0 flex-1 text-[length:var(--bc-font-size-default-s3)] font-medium leading-[var(--bc-line-height-default-h3)] text-[color:var(--bc-content-primary)]">{question.title}</h2>
        {multi && <div className="flex items-center gap-[var(--bc-space-s1)]" aria-label="问题进度">
          <button type="button" aria-label="上一个问题" disabled={group.current === 0} onClick={() => onChange({ ...group, current: group.current - 1 })} className="rounded-[var(--bc-radius-r2)] p-[var(--bc-space-s1)] hover:bg-[var(--bc-bg-gray-hover)]"><img src={group.current === 0 ? "/assets/question-up.svg" : "/assets/question-up-active.svg"} alt="" /></button>
          <span className="text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)]">{group.current + 1}/{group.questions.length}</span>
          <button type="button" aria-label="下一个问题" disabled={group.current === group.questions.length - 1} onClick={() => onChange({ ...group, current: group.current + 1 })} className="rounded-[var(--bc-radius-r2)] p-[var(--bc-space-s1)] hover:bg-[var(--bc-bg-gray-hover)]"><img src={group.current === group.questions.length - 1 ? "/assets/question-down-disabled.svg" : "/assets/question-down.svg"} alt="" /></button>
        </div>}
        <button type="button" aria-label="关闭确认问题" onClick={onCancel} className="rounded-[var(--bc-radius-r2)] p-[var(--bc-space-s1)] hover:bg-[var(--bc-bg-gray-hover)]"><img src="/assets/question-close.svg" alt="" /></button>
      </header>
      {question.type === "text" ? (
        <div className="px-[var(--bc-space-s4)]"><textarea key={question.id} autoFocus aria-label="请输入回答" placeholder="请输入" value={answer.text} maxLength={2000} onChange={event => onChange(withAnswer({ ...answer, text: event.target.value, skipped: false }))} className="min-h-[72px] w-full rounded-[var(--bc-radius-r3)] border border-[var(--bc-line-gray-default)] p-[var(--bc-space-s2)] text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] outline-none focus:border-[var(--bc-line-color-default)]" /></div>
      ) : (
        <div className={`flex flex-col gap-[var(--bc-space-s1)] px-[var(--bc-space-s2)] ${!showSkip && question.type === "single" ? "pb-[var(--bc-space-s2)]" : ""}`}>
          {options.map((option, index) => question.type === "single" ? (
            <button type="button" key={option} data-question-option={index} aria-pressed={answer.values.includes(option)} onClick={() => selectSingle(option)} className={`group flex min-h-[48px] w-full items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] p-[var(--bc-space-s2)] text-left text-[length:var(--bc-font-size-default-s2)] font-normal text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)] focus-visible:bg-[var(--bc-bg-gray-hover)] ${answer.values.includes(option) ? "bg-[var(--bc-bg-gray-selected)]" : ""}`}>
              <span className="w-[16px] text-center font-['TCloudNumber:Regular'] text-[color:var(--bc-content-tertiary)]">{index + 1}</span><span className="min-w-0 flex-1">{option}</span>
              <img src={multi ? "/assets/question-next.svg" : "/assets/question-enter.svg"} alt="" className="invisible group-hover:visible group-focus-visible:visible" />
            </button>
          ) : (
            <label key={option} className="flex min-h-[48px] cursor-pointer items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] p-[var(--bc-space-s2)] text-[length:var(--bc-font-size-default-s2)] font-normal text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)]">
              <span className="relative shrink-0">
                <input type="checkbox" checked={answer.values.includes(option)} onChange={event => onChange(withAnswer({ ...answer, skipped: false, values: event.target.checked ? [...answer.values, option] : answer.values.filter(item => item !== option) }))} className="peer absolute inset-0 size-[16px] cursor-pointer opacity-0" />
                <img src={answer.values.includes(option) ? "/assets/question-checkbox-checked.svg" : "/assets/question-checkbox.svg"} alt="" className="peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-[var(--bc-line-color-default)]" />
              </span>
              {option}
            </label>
          ))}
          {allowOther && <div onClick={() => otherInput.current?.focus()} className="flex min-h-[48px] cursor-text items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] p-[var(--bc-space-s2)] text-[length:var(--bc-font-size-default-s2)] font-normal hover:bg-[var(--bc-bg-gray-hover)] focus-within:bg-[var(--bc-bg-gray-hover)]">
            {question.type === "single" ? <span className="w-[16px] text-center font-['TCloudNumber:Regular'] text-[color:var(--bc-content-tertiary)]">{options.length + 1}</span> : <button type="button" aria-label="输入其他" onClick={() => otherInput.current?.focus()} className="shrink-0 rounded-[var(--bc-radius-r1)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--bc-line-color-default)]">
              <img src={answer.otherSelected && answer.other.trim() ? "/assets/question-checkbox-checked.svg" : "/assets/question-checkbox.svg"} alt="" />
            </button>}
            <input ref={otherInput} aria-label="其他" placeholder="其他…" value={answer.other} maxLength={2000} onChange={event => onChange(withAnswer({ ...answer, values: question.type === "single" ? [] : answer.values, other: event.target.value, otherSelected: Boolean(event.target.value.trim()), skipped: false }))} className="min-w-0 flex-1 bg-transparent text-[length:var(--bc-font-size-default-s2)] font-normal text-[color:var(--bc-content-primary)] outline-none placeholder:text-[color:var(--bc-content-quaternary)]" />
            {question.type === "single" && Boolean(answer.other.trim()) && <button type="button" onClick={event => { event.stopPropagation(); finishOrAdvance(withAnswer({ ...answer, skipped: false })); }} className="rounded-[var(--bc-radius-r3)] bg-[var(--bc-bg-color-full-default)] px-[var(--bc-space-s4)] py-[calc((32px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-fixed-white-primary)] hover:bg-[var(--bc-bg-color-full-hover)]">{actionLabel}</button>}
          </div>}
        </div>
      )}
      {(showSkip || question.type !== "single") && <div className={`flex justify-end gap-[var(--bc-space-s3)] px-[var(--bc-space-s4)] pb-[var(--bc-space-s4)] ${question.type === "single" ? "pt-[var(--bc-space-s3)]" : "pt-[var(--bc-space-s2)]"}`}>
        {showSkip && <button type="button" onClick={() => finishOrAdvance(withAnswer({ ...blankAnswer(), skipped: true }))} className="rounded-[var(--bc-radius-r3)] border border-[var(--bc-line-gray-default)] px-[var(--bc-space-s4)] py-[5px] text-[length:var(--bc-font-size-default-s2)] font-normal hover:bg-[var(--bc-bg-gray-hover)]">跳过</button>}
        {question.type !== "single" && <button type="button" disabled={!answerValid} onClick={() => finishOrAdvance(withAnswer({ ...answer, skipped: false }))} className="rounded-[var(--bc-radius-r3)] bg-[var(--bc-bg-color-full-default)] px-[var(--bc-space-s4)] py-[5px] text-[length:var(--bc-font-size-default-s2)] font-normal text-[color:var(--bc-content-fixed-white-primary)] hover:bg-[var(--bc-bg-color-full-hover)] disabled:bg-[var(--bc-bg-color-full-disabled)] disabled:text-[color:var(--bc-content-fixed-white-secondary)]">{actionLabel}</button>}
      </div>}
    </section>
  );
}
