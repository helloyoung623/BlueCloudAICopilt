import * as React from "react";
import { RippleEngine, type RippleState } from "./ripple-engine";

export type { RippleState };

const SAYS: Record<RippleState, string> = {
  idle: "Ready",
  listening: "Listening",
  thinking: "Thinking",
  searching: "Searching",
  speaking: "Speaking",
  done: "Done",
  error: "Something went wrong",
};

export type RippleProps = Omit<React.HTMLAttributes<HTMLSpanElement>, "children"> & {
  /** 助手在做什么，默认 thinking */
  state?: RippleState;
  /** 像素。原组件为 20（贴文字）和 64（头像）调过参，其他尺寸取较近的一档 */
  size?: number;
  /** 动画速度，1 为正常 */
  speed?: number;
  /** 定住不动 */
  paused?: boolean;
  /** listening：声音电平 0–1，不传就自己编 */
  level?: number;
  /** 读屏听到的内容，默认是状态词 */
  label?: string;
  /** 点阵球的颜色，默认浅色主题下的柔灰 */
  color?: string;
  /** 拿到引擎句柄（诊断「球不动」这类只在真浏览器里复现的问题用） */
  onEngine?: (engine: RippleEngine) => void;
};

/**
 * Ripple（Fabric Kit）：一颗 1-bit 点阵球，表面像布料一样起伏。
 * 点画在 canvas 上、用元素自身的 color 着色，所以换颜色只要改 color。
 */
export function Ripple({
  state = "thinking",
  size = 64,
  speed = 1,
  paused = false,
  level,
  label,
  color = "#737373",
  className = "",
  style,
  onEngine,
  ...props
}: RippleProps) {
  const root = React.useRef<HTMLSpanElement>(null);
  const engine = React.useRef<RippleEngine | null>(null);

  // 只在挂载时建一次引擎（Strict Mode 双挂载也能干净重来），后续变更走 set
  React.useLayoutEffect(() => {
    if (!root.current) return;
    const instance = new RippleEngine(root.current, { state, size, speed, paused, level });
    engine.current = instance;
    onEngine?.(instance);
    return () => {
      engine.current = null;
      instance.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  React.useLayoutEffect(() => {
    engine.current?.set({ state, size, speed, paused });
  }, [state, size, speed, paused]);

  React.useLayoutEffect(() => {
    engine.current?.set({ level });
  }, [level]);

  return (
    <span
      ref={root}
      role="img"
      aria-label={props["aria-hidden"] ? undefined : (label ?? SAYS[state])}
      className={`inline-block flex-none align-middle ${className}`}
      style={{ width: size, height: size, color, ...style }}
      {...props}
    >
      <canvas aria-hidden className="block" />
    </span>
  );
}
