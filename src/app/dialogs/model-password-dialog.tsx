import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "../components/ui/dialog";
import { useLocale } from "../i18n";
import "./model-password-dialog.css";

// 六格密码输入（Figma 之外的交互参照 lucianlabs #406 的验证码样式，2026-12-04 用户指定）：
// 字母或数字弹入、以 8×8px 圆点掩码、光标自动前进、粘贴一次填满、错误抖动清空、正确时六格合并成一个勾。
// 打开任意一个模型开关都要过一次这里；关闭不需要。
const LENGTH = 6;
const NON_PASSWORD_CHAR = /[^A-Za-z0-9]/g;
const emptyDigits = () => Array<string>(LENGTH).fill("");

// status 只表达「正在校验 / 已通过」，输错的抖动和提示单独用 invalid / error 表达：
// 否则 700ms 后要退回 idle 才能重输，红框和「密码错误」会跟着一起消失。
type Status = "idle" | "checking" | "success";

function reducedMotion() {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}
const wait = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

export function ModelPasswordDialog({ open, onOpenChange, onUnlock, onUnlocked, closeImmediatelyOnSuccess = false }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUnlock: (code: string) => Promise<{ ok: boolean; error?: string }>;
  // 验证成功后、弹窗退出动画结束且内容卸载时才回调，供调用方安排后续动效
  onUnlocked?: () => void;
  // Login hands off to the page loading toast after verified credentials.
  // Other callers retain the existing successful check animation.
  closeImmediatelyOnSuccess?: boolean;
}) {
  const { t, locale } = useLocale();
  // 桌面原生密码输入语义：macOS Chromium 会在真实 password 字段关闭原生输入法。
  // 保留移动设备原来的 text 输入（软键盘/自动填充），掩码仍由现有圆点负责。
  const [desktopPasswordInput] = useState(() => typeof window !== "undefined"
    && window.matchMedia("(hover: hover) and (pointer: fine)").matches
    && !/Android|iPhone|iPad|iPod/i.test(window.navigator.userAgent));
  const [digits, setDigits] = useState<string[]>(emptyDigits);
  const [status, setStatus] = useState<Status>("idle");
  const [invalid, setInvalid] = useState(false);
  const [message, setMessage] = useState("");
  // IME 组字中间值只供真实输入框维持原生组合，不写入密码、更不抢走焦点。
  const [compositionDraft, setCompositionDraft] = useState<{ index: number; value: string } | null>(null);
  const composingIndex = useRef<number | null>(null);
  const endedComposition = useRef<{ index: number; value: string } | null>(null);
  const inputs = useRef<Array<HTMLInputElement | null>>([]);
  // 输入 / 校验是异步的，回调里拿 state 会读到旧值，统一走 ref 镜像
  const digitsRef = useRef<string[]>(emptyDigits());
  const statusRef = useRef<Status>("idle");
  const aliveRef = useRef(true);
  const submissionRef = useRef(0);
  const unlockedRef = useRef(false);

  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  // 每次打开都从零开始：密码不缓存，关闭即作废。
  // 聚焦交给 Dialog 的 onOpenAutoFocus 同步完成（Radix 默认会先聚焦右上角关闭按钮，
  // 用 setTimeout 补一次会在用户已经开始打字时把焦点抢回第 1 格）。
  useEffect(() => {
    submissionRef.current += 1;
    composingIndex.current = null;
    endedComposition.current = null;
    setCompositionDraft(null);
    if (!open) return;
    unlockedRef.current = false;
    digitsRef.current = emptyDigits();
    setDigits(emptyDigits());
    statusRef.current = "idle";
    setStatus("idle");
    setInvalid(false);
    setMessage("");
  }, [open]);

  const submit = async (code: string) => {
    if (statusRef.current !== "idle") return;
    statusRef.current = "checking";
    setStatus("checking");
    const submission = ++submissionRef.current;
    const startedAt = Date.now();
    const result = await onUnlock(code);
    if (result.ok && closeImmediatelyOnSuccess) {
      if (!aliveRef.current || submissionRef.current !== submission) return;
      unlockedRef.current = true;
      onOpenChange(false);
      return;
    }
    // 校验再快也让「波纹」走完一整拍，否则看起来像没反应就出结果
    const minDelay = reducedMotion() ? 200 : 700;
    const elapsed = Date.now() - startedAt;
    if (elapsed < minDelay) await wait(minDelay - elapsed);
    if (!aliveRef.current || submissionRef.current !== submission) return;

    if (result.ok) {
      unlockedRef.current = true;
      statusRef.current = "success";
      setStatus("success");
      await wait(reducedMotion() ? 500 : 900);
      if (!aliveRef.current || submissionRef.current !== submission) return;
      onOpenChange(false);
      return;
    }

    // 输错：先抖一下 + 红框，700ms 后清空格子回到可输入状态；
    // 「密码错误」这句话留着，直到用户重新敲一个数字才消失。
    statusRef.current = "idle";
    setStatus("idle");
    setInvalid(true);
    setMessage(result.error ?? t("密码错误，请重新输入"));
    await wait(reducedMotion() ? 300 : 700);
    if (!aliveRef.current || submissionRef.current !== submission) return;
    digitsRef.current = emptyDigits();
    setDigits(emptyDigits());
    setInvalid(false);
    inputs.current[0]?.focus({ preventScroll: true });
  };

  const commit = (next: string[], focusAt: number) => {
    digitsRef.current = next;
    setDigits(next);
    if (focusAt >= LENGTH) inputs.current[LENGTH - 1]?.blur();
    else inputs.current[focusAt]?.focus({ preventScroll: true });
    if (next.every(Boolean)) void submit(next.join(""));
  };

  const typeInto = (index: number, raw: string) => {
    if (statusRef.current !== "idle") return;
    if (message) setMessage("");
    if (invalid) setInvalid(false);
    const cleaned = raw.replace(NON_PASSWORD_CHAR, "");
    const next = [...digitsRef.current];
    if (!cleaned) {
      next[index] = "";
      commit(next, index);
      return;
    }
    // 已经填过的格子再输入时，浏览器会把新旧字符拼在一起，取最后一个才是刚敲下的
    next[index] = cleaned.slice(-1);
    commit(next, index + 1);
  };

  const fillFrom = (index: number, text: string) => {
    if (statusRef.current !== "idle") return;
    const chars = text.replace(NON_PASSWORD_CHAR, "").split("");
    if (!chars.length) return;
    const next = [...digitsRef.current];
    let start = chars.length >= LENGTH ? 0 : index;
    let cursor = start;
    for (const char of chars) {
      if (cursor >= LENGTH) break;
      next[cursor] = char;
      cursor += 1;
    }
    setMessage("");
    commit(next, cursor);
  };

  const rowClass = [
    "mpd-row",
    // 红框跟着错误提示走（不清空到一半就消失），抖动只在失败那一拍
    message && "is-err",
    invalid && "is-shake",
    status === "checking" && "is-busy",
    status === "success" && "is-merge",
  ].filter(Boolean).join(" ");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        onCloseAutoFocus={() => {
          // Radix 在退出动画结束、内容卸载后才触发这里；只有验证成功才通知调用方。
          // 这样页面翻转不会和弹窗（绿色对勾 / 淡出）重叠。
          if (!unlockedRef.current) return;
          unlockedRef.current = false;
          onUnlocked?.();
        }}
        onOpenAutoFocus={event => {
          // 默认会聚焦到 DOM 里第一个可聚焦元素（右上角关闭按钮），这里改成第一格
          event.preventDefault();
          inputs.current[0]?.focus({ preventScroll: true });
        }}
        className="w-[340px] max-w-[calc(100%-32px)] gap-[var(--bc-space-none)] overflow-hidden rounded-[var(--bc-radius-r4)] border-0 bg-[var(--bc-bg-gray-container)] p-[var(--bc-space-none)] shadow-[0_0_12px_rgba(0,0,0,0.08)] sm:max-w-[calc(100%-32px)] [&>button]:hidden"
      >
        <div className="mpd relative flex flex-col px-[var(--bc-space-s6)] pb-[var(--bc-space-s6)] pt-[var(--bc-space-s4)]">
          {/* 弹窗外框与「重命名」弹窗一致：480 宽、16px 标题、右上角唯一的关闭按钮，不带底部按钮 */}
          <div className="relative h-[24px] w-full">
            <DialogTitle className="text-[length:var(--bc-font-size-default-s3)] font-medium leading-[var(--bc-line-height-default-h3)] tracking-[0.001em] text-[color:var(--bc-content-primary)]">
              {t("输入密码")}
            </DialogTitle>
            <DialogClose asChild>
              <button
                type="button"
                aria-label={t("关闭输入密码弹窗")}
                className="absolute right-0 top-0 flex size-[24px] cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] hover:bg-[var(--bc-bg-gray-hover)]"
              >
                <img src="/assets/f802d.svg" alt="" className="size-[16px]" />
              </button>
            </DialogClose>
          </div>
          <div className="mpd-wrap mt-[var(--bc-space-s6)]">
            <div className={rowClass} role="group" aria-label={t("6 位密码")}>
              {digits.map((digit, index) => (
                <div
                  key={index}
                  className={`mpd-box ${digit ? "is-fill" : ""}`}
                  style={{
                    "--i": index,
                    "--mx": `${(2.5 - index) * 50}px`,
                    "--d": Math.abs(2.5 - index) * 2,
                  } as CSSProperties}
                >
                  <input
                    ref={node => { inputs.current[index] = node; }}
                    className="mpd-input"
                    type={desktopPasswordInput ? "password" : "text"}
                    inputMode="text"
                    autoComplete={index === 0 ? "one-time-code" : "off"}
                    maxLength={1}
                    value={compositionDraft?.index === index ? compositionDraft.value : digit}
                    aria-label={locale === "en" ? `Character ${index + 1}` : `第 ${index + 1} 位`}
                    onCompositionStart={event => {
                      if (statusRef.current !== "idle") return;
                      composingIndex.current = index;
                      endedComposition.current = null;
                      setCompositionDraft({ index, value: event.currentTarget.value });
                    }}
                    onCompositionEnd={event => {
                      if (composingIndex.current !== index) return;
                      composingIndex.current = null;
                      endedComposition.current = { index, value: event.currentTarget.value };
                      setCompositionDraft(null);
                      // 取消组合或确认非 ASCII 字符不清空原格，也不跳到下一格。
                      if (/^[A-Za-z0-9]+$/.test(event.data)) typeInto(index, event.data);
                    }}
                    onChange={event => {
                      if (statusRef.current !== "idle") return;
                      if (composingIndex.current === index || (event.nativeEvent as InputEvent).isComposing) {
                        setCompositionDraft({ index, value: event.currentTarget.value });
                        return;
                      }
                      // 某些浏览器在 compositionend 后还会派发同一最终 input。
                      // 只忽略这次组合的重复通知，不影响非焦点格的其他输入（如自动填充）。
                      if (endedComposition.current?.index === index) {
                        const duplicate = endedComposition.current.value === event.currentTarget.value;
                        endedComposition.current = null;
                        if (duplicate) return;
                      }
                      typeInto(index, event.currentTarget.value);
                    }}
                    onFocus={event => {
                      if (endedComposition.current?.index === index) endedComposition.current = null;
                      event.target.select();
                    }}
                    onPaste={event => {
                      const text = event.clipboardData?.getData("text");
                      if (!text) return;
                      event.preventDefault();
                      composingIndex.current = null;
                      endedComposition.current = null;
                      setCompositionDraft(null);
                      fillFrom(index, text);
                    }}
                    onKeyDown={event => {
                      if (statusRef.current !== "idle" || composingIndex.current === index || event.nativeEvent.isComposing) return;
                      if (endedComposition.current?.index === index) endedComposition.current = null;
                      if (event.key === "Backspace") {
                        event.preventDefault();
                        const next = [...digitsRef.current];
                        if (next[index]) {
                          next[index] = "";
                          commit(next, index);
                        } else if (index > 0) {
                          next[index - 1] = "";
                          commit(next, index - 1);
                        }
                        return;
                      }
                      if (event.key === "ArrowLeft" && index > 0) {
                        event.preventDefault();
                        inputs.current[index - 1]?.focus({ preventScroll: true });
                      }
                      if (event.key === "ArrowRight" && index < LENGTH - 1) {
                        event.preventDefault();
                        inputs.current[index + 1]?.focus({ preventScroll: true });
                      }
                    }}
                  />
                  {digit && <span key={digit} className="mpd-dot is-pop" aria-hidden="true" />}
                </div>
              ))}
            </div>
            {/* 正确时六格向中间合并、留一枚勾 */}
            <svg className="mpd-check" viewBox="0 0 60 60" aria-hidden="true">
              <circle cx="30" cy="30" r="30" />
              <path d="M18 30.5l8 8L42.5 22" />
            </svg>
          </div>

          {/* 提示文字浮在底部留白里，不撑高弹窗：标题到输入区、输入区到弹窗底都是 24px */}
          <p
            role="status"
            className={`absolute inset-x-[24px] bottom-[4px] text-center text-[length:var(--bc-font-size-default-s1)] leading-[var(--bc-line-height-default-h1)] tracking-[0.012px] ${message ? "text-[#d93a55]" : "text-[color:var(--bc-content-tertiary)]"}`}
          >
            {message}
          </p>
          <span className="mpd-live" aria-live="polite">
            {status === "success" ? t("已验证") : message}
          </span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
