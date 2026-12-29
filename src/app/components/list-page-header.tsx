import { useEffect, useRef, useState } from "react";
import { useLocale } from "../i18n";

// 列表页共享组件（项目页 / 自动化任务页 / 资料库页复用同一套 Figma 组件、响应式规则与交互）
// Figma 9187:44647 / 9532:10168 / 9598:39360「Search Input」「Icon Button」

// 响应式搜索组件：
// ≥800px：256x32 搜索框常驻（放大镜 black 0.26 → #1C61F1 激活态，输入后出清空按钮）
// <800px：收起为 32x32 搜索按钮（hover #F2F2F2 / pressed #DCDCDC），点击展开输入框；
//         清空且失焦自动收起，点击 ✕ 清空时阻止 blur 误收起
// forceNarrow：宿主容器变窄（如自动化任务页展开详情后列表列变窄）时强制走紧凑形态，
// 不依赖视口宽度，避免整行放不下溢出到右侧面板下面
export function ListPageSearch({ value, onValueChange, placeholder, ariaLabel, narrowPlaceholder = "搜索", forceNarrow = false }: {
  value: string;
  onValueChange: (value: string) => void;
  placeholder: string;
  ariaLabel: string;
  narrowPlaceholder?: string;
  forceNarrow?: boolean;
}) {
  const { t } = useLocale();
  const [focused, setFocused] = useState(false);
  const [open, setOpen] = useState(false);
  // 兜底：展开状态下内容被清空且输入框已失焦（如失焦后点击 ✕ 清空，onBlur 已错过）→ 自动收起。
  // 用 document.activeElement 实时判断，避免 autoFocus 与 focused 状态不同步时误收起
  const narrowSearchInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open && !value && document.activeElement !== narrowSearchInputRef.current) {
      setOpen(false);
    }
  }, [open, value]);
  const searchIcon = focused ? "/assets/search-dialog-search.svg" : "/assets/search-dialog-search-default.svg";
  return (
    <>
      {/* 常规 256 宽；空间不足时（如自动化详情展开后列表列变窄）允许收缩到 160，避免整行溢出被右侧详情栏盖住 */}
      <div className={`ml-auto h-[32px] w-[256px] min-w-[160px] shrink items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r2)] bg-[var(--bc-bg-gray-default)] pl-[var(--bc-space-s2)] pr-[var(--bc-space-s4)] ${forceNarrow ? "hidden" : "hidden min-[800px]:flex"}`}>
        <img src={searchIcon} alt="" className="size-[16px] shrink-0" />
        <input
          value={value}
          onChange={event => onValueChange(event.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder={placeholder}
          aria-label={ariaLabel}
          className="min-w-0 flex-1 bg-transparent font-normal text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] outline-none placeholder:text-[color:var(--bc-content-quaternary)]"
        />
        {value && (
          <button
            type="button"
            aria-label={t("清空搜索")}
            onClick={() => onValueChange("")}
            className="flex size-[16px] shrink-0 cursor-pointer items-center justify-center"
          >
            <img src="/assets/f802d.svg" alt="" className="size-[12px]" />
          </button>
        )}
      </div>
      <div className={`flex min-w-0 flex-1 items-center justify-end gap-[var(--bc-space-s3)] ${forceNarrow ? "" : "min-[800px]:hidden"}`}>
        {open ? (
          <div className="flex h-[32px] min-w-0 flex-1 items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r2)] bg-[var(--bc-bg-gray-default)] pl-[var(--bc-space-s2)] pr-[var(--bc-space-s2)]">
            <img src={searchIcon} alt="" className="size-[16px] shrink-0" />
            <input
              ref={narrowSearchInputRef}
              autoFocus
              value={value}
              onChange={event => onValueChange(event.target.value)}
              onFocus={() => setFocused(true)}
              onBlur={() => {
                setFocused(false);
                if (!value) setOpen(false);
              }}
              placeholder={narrowPlaceholder}
              aria-label={ariaLabel}
              className="min-w-0 flex-1 bg-transparent font-normal text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] outline-none placeholder:text-[color:var(--bc-content-quaternary)]"
            />
            {value && (
              <button
                type="button"
                aria-label={t("清空搜索")}
                onMouseDown={event => event.preventDefault()}
                onClick={() => onValueChange("")}
                className="flex size-[16px] shrink-0 cursor-pointer items-center justify-center"
              >
                <img src="/assets/f802d.svg" alt="" className="size-[12px]" />
              </button>
            )}
          </div>
        ) : (
          <button
            type="button"
            aria-label={ariaLabel}
            onClick={() => setOpen(true)}
            className="flex size-[32px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] hover:bg-[var(--bc-bg-gray-hover)] active:bg-[var(--bc-bg-gray-pressed)]"
          >
            <img src="/assets/project-search-btn.svg" alt="" className="size-[20px]" />
          </button>
        )}
      </div>
    </>
  );
}

// 列表页页头：标题 20px/28 Medium + 共享搜索 + 操作按钮插槽（响应式由插槽内按钮自行控制）
export function ListPageHeader({ title, query, onQueryChange, searchPlaceholder, searchAriaLabel, narrowSearchPlaceholder, pbClass = "pb-[var(--bc-space-s4)]", compactSearch = false, children }: {
  title: string;
  query: string;
  onQueryChange: (value: string) => void;
  searchPlaceholder: string;
  searchAriaLabel: string;
  narrowSearchPlaceholder?: string;
  // 标题行与下方内容的间距：自动化任务页按 Figma 9937:57105 需要更大间距
  pbClass?: string;
  // 容器变窄时强制搜索框走紧凑形态（自动化页展开详情时列表列变窄）
  compactSearch?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <header className={`flex shrink-0 items-center gap-[var(--bc-space-s3)] pl-[var(--bc-space-none)] pr-[var(--bc-space-none)] pt-[var(--bc-space-none)] ${pbClass}`}>
      <h1 className="min-w-fit shrink-0 text-[length:var(--bc-font-size-default-s4)] font-medium leading-[var(--bc-line-height-default-h4)] tracking-[0.02px] text-[color:var(--bc-content-primary)]">
        {title}
      </h1>
      <ListPageSearch
        value={query}
        onValueChange={onQueryChange}
        placeholder={searchPlaceholder}
        ariaLabel={searchAriaLabel}
        narrowPlaceholder={narrowSearchPlaceholder}
        forceNarrow={compactSearch}
      />
      {children}
    </header>
  );
}
