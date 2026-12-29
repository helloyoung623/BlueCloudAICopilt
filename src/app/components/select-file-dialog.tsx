import { downloadCloudProjectFile } from "../projects/cloud-project-files";
import { useEffect, useRef, useState } from "react";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "./ui/dialog";
import { OperationMenu } from "./operation-menu";
import { FILE_FORMATS, FilterResetRow, formatByExtension, matchFileFilters } from "./file-filter";
import type { FileFormat, TimeFilter } from "./file-filter";
import { OUTLOOK_EMAILS, OUTLOOK_NARROW_BREAKPOINT, OutlookEmailList, emailBlob, emailDate, emailFileName, emailSearchText } from "./outlook-emails";
import type { OutlookEmail } from "./outlook-emails";
import { CloudFileList, collectCloudFiles, ONE_DRIVE_ROOT, SHAREPOINT_ROOT, CLOUD_KIND_FILTERS, cloudIcon } from "./cloud-file-list";
import type { CloudEntry, CloudFileKind } from "./cloud-file-list";
import { formatFileSize } from "./attachment-tray";
import type { PickedFile, ProjectFiles } from "../projects/types";
import { useLocale } from "../i18n";
import { useDemoMode } from "../demo-mode";
import { formatListTime } from "../chat/message-time";

// 点击「上传文件」下拉里的云来源（Figma 9484:51165）后弹出的「选择文件」（Figma 9553:41101）
// 结构：标题 / 云来源页签 / 搜索 + 筛选 / 可多选列表 / 已选数量 + 取消 + 确定
// Outlook 页签与输入框附件面板的 Outlook 完全一致（邮件列表，见 ./outlook-emails）
export type CloudSourceTab = "Outlook" | "OneDrive" | "SharePoint" | "产物";

export const CLOUD_SOURCE_TABS: CloudSourceTab[] = ["Outlook", "OneDrive", "SharePoint", "产物"];

const at = (daysAgo: number, hour: number, minute: number) => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, hour, minute);
};
// 列表记录类时间走分级格式：当日 HH:mm / 跨日 MM-DD HH:mm / 跨年 YYYY-MM-DD HH:mm
const stamp = (date: Date) => formatListTime(date.getTime());
const sizeText = (size: number) => size >= 1024 * 1024 ? `${Math.round(size / (1024 * 1024))} MB` : `${Math.max(1, Math.round(size / 1024))} KB`;

const EXCEL_ICON = "/assets/select-file-excel.svg";
const PPT_ICON = "/assets/select-file-ppt.svg";
const WORD_ICON = "/assets/attachment-word.svg";
const mb = (value: number) => Math.round(value * 1024 * 1024);
const kb = (value: number) => Math.round(value * 1024);

// 仅「产物」页签保留扁平文件列表；OneDrive / SharePoint 改走共享云盘树（与输入框附件面板一致）。
const ARTIFACT_FILES: CloudEntry[] = [
  { id: "artifact-draft", name: "项目方案初稿.DOCX", kind: "file", icon: WORD_ICON, meta: `${sizeText(kb(320))} · ${stamp(at(1, 9, 30))}`, size: kb(320) },
  { id: "artifact-breakdown", name: "需求拆解清单.XLSX", kind: "file", icon: EXCEL_ICON, meta: `${sizeText(kb(180))} · ${stamp(at(3, 14, 6))}`, size: kb(180) },
  { id: "artifact-compare", name: "竞品对比分析.PPTX", kind: "file", icon: PPT_ICON, meta: `${sizeText(mb(3.4))} · ${stamp(at(5, 18, 42))}`, size: mb(3.4) },
  { id: "artifact-review", name: "复盘报告.PPTX", kind: "file", icon: PPT_ICON, meta: `${sizeText(mb(2.2))} · ${stamp(at(9, 10, 18))}`, size: mb(2.2) },
];

const TIME_OPTIONS: { label: string; value: TimeFilter }[] = [
  { label: "全部时间", value: null },
  { label: "近 7 天", value: { kind: "recent", days: 7 } },
  { label: "近 30 天", value: { kind: "recent", days: 30 } },
];

export function SelectFileDialog({ initialTab, projectFiles, onClose, onConfirm }: {
  initialTab: CloudSourceTab;
  /** 真实产物：真实模式下只展示项目里已有的产物，不为示例数据让路。 */
  projectFiles?: ProjectFiles;
  onClose: () => void;
  onConfirm: (files: PickedFile[], source: CloudSourceTab) => void;
}) {
  const { t, locale } = useLocale();
  const { isDemoMode } = useDemoMode();
  const [tab, setTab] = useState<CloudSourceTab>(initialTab);
  const [query, setQuery] = useState("");
  const [queryFocused, setQueryFocused] = useState(false);
  const [formats, setFormats] = useState<FileFormat[]>([]);
  const [cloudKind, setCloudKind] = useState<CloudFileKind>("all");
  const [timeFilter, setTimeFilter] = useState<TimeFilter>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filterAnchor, setFilterAnchor] = useState<HTMLButtonElement | null>(null);
  const filterMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!filterAnchor) return;
    const close = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      if (filterAnchor.contains(event.target) || filterMenuRef.current?.contains(event.target)) return;
      setFilterAnchor(null);
    };
    // Esc 只收起筛选菜单，不关闭整个「选择文件」弹窗
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setFilterAnchor(null);
    };
    document.addEventListener("pointerdown", close);
    window.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", escape, true);
    };
  }, [filterAnchor]);

  // 列表宽度 < 断点时邮件行走窄版（无头像、正文换行），与输入框附件面板同一判定
  const [narrow, setNarrow] = useState(false);
  // 弹窗内容走 Portal，首次 effect 时 ref 还是 null，故用 callback ref 拿节点后再 observe
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null);
  const isOutlook = tab === "Outlook";

  useEffect(() => {
    if (!listEl) return;
    const update = () => setNarrow(listEl.clientWidth < OUTLOOK_NARROW_BREAKPOINT);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(listEl);
    return () => observer.disconnect();
  }, [listEl]);

  const isCloudTree = tab === "OneDrive" || tab === "SharePoint";
  // 真实模式没有 Outlook / OneDrive / SharePoint / 产物的示例数据，四组示例只在演示模式出现。
  // 这里只控制展示与提交的数据集，不触碰任何 localStorage 中已有的真实数据。
  const cloudRoot: CloudEntry[] = isDemoMode ? (tab === "OneDrive" ? ONE_DRIVE_ROOT : SHAREPOINT_ROOT) : [];
  const outlookEmails = isDemoMode ? OUTLOOK_EMAILS : [];
  // 产物页签：演示模式用示例；真实模式只用项目里已有的真实产物，绝不回退到 ARTIFACT_FILES。
  type ArtifactEntry = CloudEntry & { modified?: number };
  const realArtifactEntries: ArtifactEntry[] = (projectFiles?.artifacts ?? []).map(file => ({
    id: `real-artifact-${file.id}`,
    name: file.name,
    kind: "file",
    icon: cloudIcon(file.name),
    meta: `${formatFileSize(file.blob ? file.blob.size : file.size)} · ${formatListTime(file.createdAt)}`,
    size: file.blob ? file.blob.size : file.size,
    modified: file.createdAt,
  }));
  // 真实产物要连同内容一起交出去：id → 原始文件（blob / url），确认时按 id 取。
  const realArtifactById = new Map((projectFiles?.artifacts ?? []).map(file => [`real-artifact-${file.id}`, file]));
  const artifactFiles: ArtifactEntry[] = isDemoMode ? ARTIFACT_FILES : realArtifactEntries;

  // 产物页签：扁平文件列表，沿用格式/时间筛选
  const visibleArtifacts = isOutlook || isCloudTree ? [] : artifactFiles.filter(entry =>
    matchFileFilters(
      { name: entry.name, format: formatByExtension(entry.name), modified: entry.modified ? new Date(entry.modified) : new Date() },
      { query, formats, timeFilter },
    ),
  );

  // 邮件：搜索命中发件人/标题/正文，时间筛选按邮件时间；格式筛选对邮件不适用
  const visibleEmails = outlookEmails.filter(email => {
    if (query.trim() && !emailSearchText(email).toLowerCase().includes(query.trim().toLowerCase())) return false;
    return matchFileFilters({ name: email.title, format: "其他", modified: emailDate(email.time) }, { formats: [], timeFilter });
  });

  const toggle = (id: string) => setSelected(current => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  // 云盘树：整行选中，计数与提交都按「条目下的文件数」累加（文件夹/站点含其全部后代文件）
  const cloudFileCount = (entry: CloudEntry) => entry.kind === "file" ? 1 : collectCloudFiles(entry).length;
  const cloudEntryById = new Map<string, CloudEntry>();
  const indexCloud = (entries: CloudEntry[]) => entries.forEach(entry => { cloudEntryById.set(entry.id, entry); if (entry.children) indexCloud(entry.children); });
  indexCloud(cloudRoot);

  const selectedCount = isOutlook
    ? outlookEmails.filter(email => selected.has(email.id)).length
    : isCloudTree
      ? Array.from(selected).reduce((total, id) => {
          const entry = cloudEntryById.get(id);
          return total + (entry && !entry.disabled ? cloudFileCount(entry) : 0);
        }, 0)
      : visibleArtifacts.filter(entry => selected.has(entry.id)).length;

  const confirm = async () => {
    // 提交的是「文件 + 内容」：邮件带真实 .eml Blob，真实产物带原 Blob 或有效 URL。
    // 只有拿不到内容的条目才退化成 name + size（真实模式下由上层明确提示，不谎报成功）。
    const files: PickedFile[] = isOutlook
      ? outlookEmails.filter(email => selected.has(email.id)).map(email => {
          const blob = emailBlob(email);
          return { name: emailFileName(email), size: blob.size, blob };
        })
      : isCloudTree
        ? Array.from(selected).flatMap(id => {
            const entry = cloudEntryById.get(id);
            if (!entry || entry.disabled) return [];
            return collectCloudFiles(entry).filter(file => !file.disabled).map(file => ({ name: file.name, size: file.size ?? 0 }));
          })
        : await Promise.all(visibleArtifacts.filter(entry => selected.has(entry.id)).map(async entry => {
            const real = realArtifactById.get(entry.id);
            if (real?.blob) return { name: real.name, size: real.blob.size, blob: real.blob };
            if (real?.cloudContent) { const blob=await downloadCloudProjectFile(real.id); if(blob) return {name:real.name,size:blob.size,blob}; }
            if (real?.url) return { name: real.name, size: real.size, url: real.url };
            return { name: entry.name, size: entry.size ?? 0 };
          }));
    if (!files.length) return;
    onConfirm(files, tab);
    onClose();
  };

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent aria-describedby={undefined} className="flex max-h-[calc(100dvh-32px)] w-[720px] max-w-[calc(100%-32px)] flex-col gap-[var(--bc-space-none)] overflow-hidden rounded-[var(--bc-radius-r4)] border-0 bg-[var(--bc-bg-gray-container)] p-[var(--bc-space-none)] shadow-[0_0_12px_rgba(0,0,0,0.08)] sm:max-w-[calc(100%-32px)] [&>button]:hidden">
        <div className="relative shrink-0 px-[var(--bc-space-s6)] py-[var(--bc-space-s4)]">
          <DialogTitle className="text-[length:var(--bc-font-size-default-s3)] font-medium leading-[var(--bc-line-height-default-h3)] tracking-[0.016px] text-[color:var(--bc-content-primary)]">{t("选择文件")}</DialogTitle>
          <DialogClose asChild>
            <button type="button" aria-label={t("关闭选择文件弹窗")} className="absolute right-[24px] top-[16px] flex size-[24px] items-center justify-center rounded-[var(--bc-radius-r2)] outline-none hover:bg-[var(--bc-bg-gray-hover)]">
              <img src="/assets/f802d.svg" alt="" />
            </button>
          </DialogClose>
        </div>

        <div className="min-h-0 px-[var(--bc-space-s6)]">
          <div className="flex h-[420px] min-h-0 flex-col gap-[var(--bc-space-s4)]">
            {/* 云来源页签：整行 48 高（含底部 1px 分隔线），选中项 2px 蓝线压住分隔线 */}
            <div role="tablist" aria-label={t("文件来源")} className="flex h-[48px] shrink-0 items-end gap-[var(--bc-space-s6)] border-b border-[var(--bc-line-gray-default)]">
              {CLOUD_SOURCE_TABS.map(item => (
                <button key={item} type="button" role="tab" aria-selected={tab === item} onClick={() => { setTab(item); setSelected(new Set()); setQuery(""); setCloudKind("all"); setFormats([]); setTimeFilter(null); }} className={`relative flex h-full shrink-0 cursor-pointer items-center text-[length:var(--bc-font-size-default-s3)] leading-[var(--bc-line-height-default-h3)] tracking-[0.016px] transition-colors ${tab === item ? "text-[color:var(--bc-content-color-default)]" : "text-[color:var(--bc-content-secondary)] hover:text-[color:var(--bc-content-primary)]"}`}>
                  <span className={tab === item ? "font-medium" : "font-normal"}>{t(item)}</span>
                  {tab === item && <span aria-hidden className="absolute inset-x-0 bottom-[-1px] h-[2px] bg-[var(--bc-line-color-default)]" />}
                </button>
              ))}
            </div>

            <div className="flex shrink-0 items-center gap-[var(--bc-space-s3)]">
              <label className="flex h-[32px] min-w-0 flex-1 items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] bg-[var(--bc-bg-gray-default)] pl-[var(--bc-space-s2)] pr-[var(--bc-space-s4)]">
                <img src={queryFocused ? "/assets/search-dialog-search.svg" : "/assets/search-dialog-search-default.svg"} alt="" className="size-[16px] shrink-0" />
                <input
                  aria-label={t("搜索文件名称")}
                  placeholder={t("搜索")}
                  value={query}
                  onChange={event => setQuery(event.target.value)}
                  onFocus={() => setQueryFocused(true)}
                  onBlur={() => setQueryFocused(false)}
                  className="min-w-0 flex-1 bg-transparent text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] outline-none placeholder:text-[color:var(--bc-content-quaternary)]"
                />
                {query && (
                  <button type="button" aria-label={t("清空搜索")} onMouseDown={event => event.preventDefault()} onClick={() => setQuery("")} className="flex size-[16px] shrink-0 cursor-pointer items-center justify-center">
                    <img src="/assets/f802d.svg" alt="" className="size-[12px]" />
                  </button>
                )}
              </label>
              <button type="button" aria-label={t("筛选")} aria-haspopup="menu" aria-expanded={Boolean(filterAnchor)} onClick={event => setFilterAnchor(current => current ? null : event.currentTarget)} className={`flex size-[32px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] hover:bg-[var(--bc-bg-gray-hover)] ${formats.length || timeFilter || cloudKind !== "all" ? "bg-[var(--bc-bg-color-low-selected)]" : ""}`}>
                <img src="/assets/project-filter.svg" alt="" className="size-[20px]" />
              </button>
            </div>

            <div ref={setListEl} className="min-h-0 flex-1 overflow-y-auto">
              {!isDemoMode && (isOutlook || isCloudTree || !visibleArtifacts.length) ? (
                <div role="status" className="flex h-full flex-col items-center justify-center py-[var(--bc-space-s6)]">
                  <img src="/assets/c0d09.png" alt="" className="-mb-[34px] w-[200px] max-w-full object-contain" />
                  <p className="pb-[var(--bc-space-s4)] text-center text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-tertiary)]">
                    {t(isOutlook ? "暂无邮件" : tab === "SharePoint" ? "暂无站点" : "暂无文件")}
                  </p>
                </div>
              ) : isOutlook ? (
                <OutlookEmailList
                  emails={visibleEmails}
                  isSelected={email => selected.has(email.id)}
                  onToggle={email => toggle(email.id)}
                  narrow={narrow}
                />
              ) : isCloudTree ? (
                <CloudFileList
                  source={tab as "OneDrive" | "SharePoint"}
                  query={query}
                  kind={cloudKind}
                  isSelected={entry => selected.has(entry.id)}
                  onToggle={entry => toggle(entry.id)}
                  onOpenFile={entry => toggle(entry.id)}
                />
              ) : (
              <div className="flex flex-col gap-[var(--bc-space-s1)]">
              {visibleArtifacts.length ? visibleArtifacts.map(entry => {
                const checked = selected.has(entry.id);
                return (
                  <button key={entry.id} type="button" role="checkbox" aria-checked={checked} disabled={entry.disabled} onClick={() => toggle(entry.id)} className={`flex w-full shrink-0 items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] py-[var(--bc-space-s2)] text-left transition-colors disabled:cursor-not-allowed ${checked ? "bg-[var(--bc-bg-gray-selected)]" : entry.disabled ? "" : "hover:bg-[var(--bc-bg-gray-hover)]"}`}>
                    <img src={checked ? "/assets/checkbox-checked.svg" : "/assets/checkbox-unchecked.svg"} alt="" className={`size-[16px] shrink-0 ${entry.disabled ? "opacity-0" : ""}`} />
                    <span className="flex size-[32px] shrink-0 items-center justify-center">
                      <img src={entry.icon} alt="" className="size-[32px] shrink-0 object-contain" />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className={`truncate text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] ${entry.disabled ? "text-[color:var(--bc-content-quaternary)]" : "text-[color:var(--bc-content-primary)]"}`}>{entry.name}</span>
                      <span className={`truncate text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] tracking-[0.012px] ${entry.disabled ? "text-[color:var(--bc-content-quaternary)]" : "text-[color:var(--bc-content-secondary)]"}`}>{entry.meta}</span>
                    </span>
                  </button>
                );
              }) : <p role="status" className="px-[var(--bc-space-s2)] py-[var(--bc-space-s6)] text-center text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-tertiary)]">{t("没有匹配的文件")}</p>}
              </div>
              )}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center justify-between gap-[var(--bc-space-s6)] px-[var(--bc-space-s6)] py-[var(--bc-space-s6)]">
          <span aria-live="polite" className="text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">{locale === "en" ? `${selectedCount} ${t("已选择文件")}` : `已选择${selectedCount}个文件`}</span>
          <div className="flex shrink-0 items-center gap-[var(--bc-space-s6)]">
            <DialogClose asChild>
              <button type="button" className="rounded-[var(--bc-radius-r2)] px-[var(--bc-space-s1)] py-[calc((28px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-secondary)] hover:bg-[var(--bc-bg-gray-hover)]">{t("取消")}</button>
            </DialogClose>
            <button type="button" disabled={selectedCount === 0} onClick={confirm} className="rounded-[var(--bc-radius-r2)] bg-[var(--bc-bg-color-full-default)] px-[var(--bc-space-s4)] py-[calc((32px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-fixed-white-primary)] hover:bg-[var(--bc-bg-color-full-hover)] active:bg-[var(--bc-bg-color-full-pressed)] disabled:bg-[var(--bc-bg-color-full-disabled)] disabled:text-[color:var(--bc-content-fixed-white-secondary)]">{t("确定")}</button>
          </div>
        </div>

        {filterAnchor && (
          <OperationMenu ref={filterMenuRef} anchor={filterAnchor} gap={8} align="end" role="menu" aria-label={t("筛选文件")} className="w-[168px] rounded-[var(--bc-radius-r4)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] px-[var(--bc-space-s2)] py-[var(--bc-space-s1)] shadow-[0_0_12px_rgba(0,0,0,0.08)]">
            <div className="flex flex-col py-[var(--bc-space-s1)]">
              {/* 云盘页签（OneDrive/SharePoint）与输入框一样按类型筛选；产物按格式；邮件只看时间 */}
              {isCloudTree && CLOUD_KIND_FILTERS.map(filter => {
                const on = cloudKind === filter.value;
                return (
                  <button key={filter.value} type="button" role="menuitemradio" aria-checked={on} onClick={() => { setCloudKind(filter.value); setFilterAnchor(null); }} className={`flex w-full cursor-pointer rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] py-[var(--bc-space-s2)] text-left text-[length:var(--bc-font-size-default-s2)] font-normal hover:bg-[var(--bc-bg-gray-hover)] ${on ? "text-[color:var(--bc-content-color-default)]" : "text-[color:var(--bc-content-primary)]"}`}>
                    {t(filter.label)}
                  </button>
                );
              })}
              {!isOutlook && !isCloudTree && FILE_FORMATS.map(format => {
                const on = formats.includes(format);
                return (
                  <button key={format} type="button" role="menuitemcheckbox" aria-checked={on} onClick={() => setFormats(current => on ? current.filter(item => item !== format) : [...current, format])} className="flex w-full cursor-pointer items-center justify-between rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] py-[calc((44px_-_var(--bc-line-height-default-h2))_/_2)] text-left text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)]">
                    {t(format)}{on && <img src="/assets/ecd73.svg" alt="" />}
                  </button>
                );
              })}
              <span aria-hidden className={`my-[var(--bc-space-s1)] h-[1px] bg-[var(--bc-line-gray-light)] ${isOutlook || isCloudTree ? "hidden" : ""}`} />
              {!isCloudTree && TIME_OPTIONS.map(option => {
                const recentDays = timeFilter?.kind === "recent" ? timeFilter.days : null;
                const on = option.value === null ? timeFilter === null : option.value.kind === "recent" && recentDays === option.value.days;
                return (
                  <button key={option.label} type="button" role="menuitemradio" aria-checked={on} onClick={() => setTimeFilter(option.value)} className="flex w-full cursor-pointer items-center justify-between rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] py-[calc((44px_-_var(--bc-line-height-default-h2))_/_2)] text-left text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)]">
                    {option.label}{on && <img src="/assets/ecd73.svg" alt="" />}
                  </button>
                );
              })}
              {/* Figma 9773:69397：非默认筛选生效时出现重置入口；搜索词有独立清空按钮，不计入 */}
              {(formats.length > 0 || timeFilter !== null || cloudKind !== "all") && (
                <FilterResetRow onReset={() => { setFormats([]); setTimeFilter(null); setCloudKind("all"); }} />
              )}
            </div>
          </OperationMenu>
        )}
      </DialogContent>
    </Dialog>
  );
}
