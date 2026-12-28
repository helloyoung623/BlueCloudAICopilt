import { forwardRef, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, HTMLAttributes } from "react";
import { createPortal } from "react-dom";

type OperationMenuProps = HTMLAttributes<HTMLDivElement> & {
  anchor: HTMLElement | null;
  submenu?: boolean;
  // 子面板与锚点的垂直对齐：默认顶部对齐；连接器子菜单按设计稿底边对齐
  submenuAlign?: "top" | "bottom";
  gap?: number;
  // "start"：面板左上角对锚点左下角；"end"：面板右上角对锚点右下角；
  // "auto"：优先 start，右侧视口放不下时自动退为 end（Figma 9883:63692 筛选面板定位规则）
  align?: "start" | "end" | "auto";
  // 强制在锚点下方展开（不自动翻到上方），用于长列表日期面板等场景
  forceBelow?: boolean;
  // 固定向上展开：输入区的引用溢出面板始终位于触发器上方。
  forceAbove?: boolean;
  // 面板最大高度，超出则滚动（设计稿 DropdownMenu 最长 480px）
  maxHeight?: number;
  // 入场动画：淡入 + 从锚点方向推入（keyframes 见 styles/index.css）。
  // 默认关闭——hover 触发的菜单要瞬时响应，只有点击展开的浮层才值得这段过渡。
  animateIn?: boolean;
  portalContainer?: HTMLElement | null;
};

export function getSubmenuPlacement(
  anchor: Pick<DOMRect, "left" | "top" | "bottom">,
  parent: Pick<DOMRect, "left" | "right">,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
  align: "top" | "bottom" = "top",
) {
  const padding = 8;
  const gap = 4;
  const availableHeight = Math.max(0, viewportHeight - padding * 2);
  const top = align === "bottom" ? anchor.bottom - height : anchor.top;
  if (parent.right + gap + width <= viewportWidth - padding) {
    return { side: "right", left: parent.right + gap, top, availableHeight };
  }
  if (parent.left - gap - width >= padding) {
    return { side: "left", left: parent.left - gap - width, top, availableHeight };
  }
  const above = Math.max(0, anchor.top - gap - padding);
  if (height <= above) {
    return { side: "top", left: anchor.left, top: anchor.top - gap - height, availableHeight: above };
  }
  const below = Math.max(0, viewportHeight - anchor.bottom - gap - padding);
  return { side: "bottom", left: anchor.left, top: anchor.bottom + gap, availableHeight: below };
}

export const OperationMenu = forwardRef<HTMLDivElement, OperationMenuProps>(
  ({ anchor, submenu = false, submenuAlign = "top", gap = 0, align = "start", forceBelow = false, forceAbove = false, maxHeight, animateIn = false, portalContainer, children, style, onMouseDown, ...props }, forwardedRef) => {
    const menuRef = useRef<HTMLDivElement | null>(null);
    const [position, setPosition] = useState<CSSProperties>({ visibility: "hidden" });

    useLayoutEffect(() => {
      if (!anchor || !menuRef.current) return;
      const menu = menuRef.current;
      const update = () => {
        const rect = anchor.getBoundingClientRect();
        const padding = 8;
        const viewportHeight = window.innerHeight;
        const below = Math.max(0, viewportHeight - rect.bottom - padding - gap);
        const above = Math.max(0, rect.top - padding - gap);
        const height = menu.scrollHeight + menu.offsetHeight - menu.clientHeight;
        // forceBelow 时始终向下展开，即使空间不足也保持下方并通过 maxHeight 滚动。
        // 下方放不下时，只有上方空间更大才翻上去：否则翻到的上方可能更小，
        // 菜单会被压成一条可滚动的窄条（多分组筛选菜单在矮视口下就会这样）。
        const opensAbove = forceAbove || (!forceBelow && height > below && above > below);
        const width = Math.min(menu.offsetWidth, window.innerWidth - padding * 2);
        const parent = anchor.closest("[data-operation-menu]");
        const placement = submenu
          ? getSubmenuPlacement(rect, parent?.getBoundingClientRect() ?? rect, width, height, window.innerWidth, viewportHeight, submenuAlign)
          : null;
        const available = placement?.availableHeight ?? (opensAbove ? above : below);
        // 应用 maxHeight 上限：取可用空间与指定上限的较小值
        const cappedAvailable = maxHeight != null ? Math.min(available, maxHeight) : available;
        const renderedHeight = Math.min(height, cappedAvailable);
        const top = placement?.top ?? (opensAbove ? rect.top - gap - renderedHeight : rect.bottom + gap);
        // auto：面板左上角优先对锚点左下角；右侧视口空间不足时退为右上角对右下角
        const resolvedAlign = align === "auto" ? (rect.left + width <= window.innerWidth - padding ? "start" : "end") : align;
        setPosition({
          position: "fixed",
          left: Math.max(padding, Math.min(placement?.left ?? (resolvedAlign === "end" ? rect.right - width : rect.left), window.innerWidth - width - padding)),
          top: Math.max(padding, Math.min(top, viewportHeight - renderedHeight - padding)),
          maxWidth: window.innerWidth - padding * 2,
          maxHeight: cappedAvailable,
          overflowY: height > cappedAvailable ? "auto" : undefined,
          pointerEvents: "auto",
          visibility: "visible",
        });
      };
      update();
      const observer = new ResizeObserver(update);
      observer.observe(menu);
      observer.observe(anchor);
      window.addEventListener("resize", update);
      window.addEventListener("scroll", update, true);
      // 锚点可能因为不触发 window resize/scroll 的布局变化而移动（如拖动侧栏宽度、
      // 容器展开/收起），此时 fixed 面板会留在原地脱节。打开期间逐帧跟踪锚点与
      // 父面板的位置，有位移就重算。
      let lastSignature = "";
      const signatureOf = () => {
        const rect = anchor.getBoundingClientRect();
        const parentRect = submenu ? anchor.closest("[data-operation-menu]")?.getBoundingClientRect() : null;
        const parentKey = parentRect
          ? `${parentRect.left},${parentRect.top},${parentRect.right},${parentRect.bottom}`
          : "";
        return `${rect.left},${rect.top},${rect.right},${rect.bottom},${window.innerWidth},${window.innerHeight}|${parentKey}`;
      };
      lastSignature = signatureOf();
      let frame = requestAnimationFrame(function tick() {
        const next = signatureOf();
        if (next !== lastSignature) {
          lastSignature = next;
          update();
          lastSignature = signatureOf();
        }
        frame = requestAnimationFrame(tick);
      });
      return () => {
        cancelAnimationFrame(frame);
        observer.disconnect();
        window.removeEventListener("resize", update);
        window.removeEventListener("scroll", update, true);
      };
    }, [anchor, submenu, submenuAlign, gap, align, forceBelow, forceAbove, maxHeight]);

    return createPortal(
      <div
        {...props}
        data-operation-menu=""
        data-operation-submenu={submenu || undefined}
        // 定位算完（visibility 转 visible）这一帧才挂 data-enter，动画才会从可见的第一帧开始，
        // 否则首次渲染的 visibility:hidden 帧会把动画前半段吃掉。
        data-enter={animateIn && position.visibility === "visible" ? "" : undefined}
        ref={node => {
          menuRef.current = node;
          if (typeof forwardedRef === "function") forwardedRef(node);
          else if (forwardedRef) forwardedRef.current = node;
        }}
        style={{ ...style, ...position, zIndex: 400 }}
        onMouseDown={event => {
          event.stopPropagation();
          onMouseDown?.(event);
        }}
      >
        {children}
      </div>,
      portalContainer ?? document.body,
    );
  },
);
OperationMenu.displayName = "OperationMenu";
