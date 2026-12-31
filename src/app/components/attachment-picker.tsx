import { MenuIcon } from "./ui/menu-icon";
import { cloudConversationAccount } from "../chat/cloud-conversations";
import { selectionCurrent } from "../chat/materials";
import { getDemoMode } from "../mode-data";
import { downloadCloudProjectFile } from "../projects/cloud-project-files";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { toast } from "../toast";
import { MAX_ATTACHMENTS, formatFileSize, getAttachmentIcon, makeVirtualFile, stampFileMeta } from "./attachment-tray";
import type { ChatAttachment } from "./attachment-tray";
import { OperationMenu } from "./operation-menu";
import { CLOUD_FORMATS, EMPTY_UPLOADER_FILTER, FileFilterButton, formatByExtension, matchFileFilters } from "./file-filter";
import type { FileFormat, TimeFilter, UploaderFilter } from "./file-filter";
import { OUTLOOK_MAILBOXES, OUTLOOK_NARROW_BREAKPOINT, OutlookEmailList, emailBlob, emailDate, emailFileName, emailPeople, emailPersonName, emailSearchText, mailboxEmails } from "./outlook-emails";
import type { Mailbox, OutlookEmail } from "./outlook-emails";
import { PopoverContent } from "./ui/popover";
import type { ProjectFiles } from "../projects/types";
import { useLocale } from "../i18n";
import { useDemoMode } from "../demo-mode";
import { formatListTime, parseListTime } from "../chat/message-time";

export type AttachmentSource = "Outlook" | "OneDrive" | "SharePoint" | "项目资料" | "产物";
// 一层列表的搜索 + 筛选状态；按作用域保存，离开时销毁。
// people：「发件人 / 收件人」这组（与项目来源的「上传人」共用同一套筛选判定与交互）。
type ScopeState = { query: string; formats: FileFormat[]; timeFilter: TimeFilter; people: UploaderFilter };
const EMPTY_SCOPE: ScopeState = { query: "", formats: [], timeFilter: null, people: EMPTY_UPLOADER_FILTER };

// 邮件数据与行样式见 ./outlook-emails（与「选择文件」弹窗的 Outlook 页签共用）
const SOURCE_BADGE: Partial<Record<AttachmentSource, string>> = {
  OneDrive: "/assets/badge-onedrive.svg",
  SharePoint: "/assets/badge-sharepoint.svg",
};
const OUTLOOK_BADGE = "/assets/badge-outlook.svg";

function examplePdf(title: string) {
  const stream = `BT /F1 18 Tf 48 780 Td (${title}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let content = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(content.length);
    content += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = content.length;
  content += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  content += offsets.slice(1).map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  return new Blob([`${content}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`], { type: "application/pdf" });
}

type FileKind = "image" | "document" | "email";
type ExampleFile = { name: string; kind: FileKind; extension: string; metaLabel?: string; cloudId?: string } & (
  { url: string; size: number; blob?: never } | { blob: Blob; url?: never; size?: never }
);

export const EXAMPLE_FILES: ExampleFile[] = [
  { name: "项目现场照片.jpeg", kind: "image", extension: "jpeg", url: "/assets/attachment-example.jpeg", size: 61385 },
  { name: "项目方案与实施计划.pdf", kind: "document", extension: "pdf", blob: examplePdf("Example project plan") },
  { name: "项目资料索引.html", kind: "document", extension: "html", blob: new Blob(["<!doctype html><meta charset=\"utf-8\"><title>Example index</title><h1>Example project files</h1>"], { type: "text/html" }) },
  { name: "项目进展通知.eml", kind: "email", extension: "eml", blob: new Blob(["From: demo@example.invalid\r\nTo: team@example.invalid\r\nSubject: Example project update\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nThis is a local example attachment.\r\n"], { type: "message/rfc822" }) },
  { name: "项目交付说明.pdf", kind: "document", extension: "pdf", blob: examplePdf("Example delivery notes") },
];


// ============ 云盘来源列表 ============
// 数据与云盘树组件见 ./cloud-file-list（与「选择文件」弹窗的 OneDrive / SharePoint 页签共用）。
// 云盘树：checkbox16 + 图标32 + 名称14/0.88 + 元信息12/0.6，行间 gap4、hover #F7F7F7、选中底 #F2F2F2；
// 文件夹/站点可进入并显示面包屑；产物无文件夹，元信息额外带「任务名称 · 」前缀。
import {
  CloudFileList as SharedCloudFileList,
  ONE_DRIVE_ROOT,
  SHAREPOINT_ROOT,
  cloudIcon,
  demoFile,
  makeDemoArtifacts,
  sortDisabledLast,
  CLOUD_FOLDER_ICON,
  CLOUD_SITE_ICON,
  DEMO_STAMP,
  DEMO_SIZE_STAMP,
} from "./cloud-file-list";
import type { CloudEntry as BaseCloudEntry } from "./cloud-file-list";

// 输入框侧条目额外携带真实文件（可能来自项目产物/资料），供加入附件时使用
// modified：真实创建时间（有则用，无则从 meta 里的日期解析），供「更新时间」筛选使用
type CloudEntry = BaseCloudEntry & { real?: ExampleFile; modified?: number };

const CLOUD_UNCHECKED = "/assets/checkbox-unchecked.svg";
const CLOUD_CHECKED = "/assets/checkbox-checked.svg";

// 条目在「格式」筛选里的归类：文件夹/站点归为「文件夹」，文件按扩展名分文档/表格/其他
function cloudEntryFormat(entry: CloudEntry): FileFormat {
  return entry.kind === "file" ? formatByExtension(entry.name) : "文件夹";
}
// 更新时间筛选的基准时间：优先真实 modified 时间戳，其次从 meta 文本的分级时间反解析
function cloudEntryModified(entry: CloudEntry): Date {
  if (entry.modified) return new Date(entry.modified);
  const parsed = parseListTime(entry.meta);
  return parsed === undefined ? new Date(0) : new Date(parsed);
}


const stampOf = (time: number) => formatListTime(time);

// 产物无文件夹（Figma 9622:48317）：无项目上下文时用示例文件，元信息带「任务名称 · 」
const DEMO_ARTIFACT_ENTRIES: CloudEntry[] = [
  demoFile("ar-1", "名称超出的部分\"…\"表示.PDF", "/assets/attachment-pdf.svg", `任务名称 · ${DEMO_SIZE_STAMP}`),
  demoFile("ar-2", "文件的名称表示.XLSX", "/assets/select-file-excel.svg", `任务名称 · ${DEMO_SIZE_STAMP}`),
  demoFile("ar-3", "文件名称.PPTX", "/assets/select-file-ppt.svg", `任务名称任务名称任务名称任务名称任务名称… · ${DEMO_SIZE_STAMP}`),
  // 追加模拟产物（凑够 20~30 条，元信息带「任务名称 · 」前缀）
  ...makeDemoArtifacts("ar-more", 21),
  // 不可选归档项：由列表排序规则自动排到最后
  demoFile("ar-disabled-1", "归档_历史版本.PPTX", "/assets/select-file-other.svg", `任务名称 · ${DEMO_SIZE_STAMP}`, true),
  demoFile("ar-disabled-2", "归档_只读副本.XLSX", "/assets/select-file-other.svg", `任务名称 · ${DEMO_SIZE_STAMP}`, true),
];

function PickerImage({ file }: { file: ExampleFile }) {
  const [preview, setPreview] = useState(file.url);
  useEffect(() => {
    if (!file.blob) {
      setPreview(file.url);
      return;
    }
    const url = URL.createObjectURL(file.blob);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file.blob, file.url]);
  return <img src={preview} alt="" className="size-[32px] shrink-0 rounded-[var(--bc-radius-4)] object-cover" />;
}

export function AttachmentPicker({ source, hasProject, projectId, draftId, projectFiles, onSourceChange, attachments, onAddFiles, onRemove, onClose }: {
  source: AttachmentSource;
  hasProject: boolean;
  projectId?: number;
  draftId?: number | null;
  projectFiles?: ProjectFiles;
  onSourceChange: (source: AttachmentSource) => void;
  attachments: ChatAttachment[];
  onAddFiles: (files: File[]) => void;
  onRemove: (id: string) => void;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const { isDemoMode } = useDemoMode();
  // 搜索与筛选属于「当前这一层列表」，按 scope 存放而不是 tab 级全局变量：
  // scope key = OneDrive / 项目资料 / 产物 / Outlook:收件箱 / Outlook:发件箱，
  // SharePoint 为 sp:root 或 sp:${站点id}。
  // 进入站点 → 新空作用域；返回站点列表 → 销毁站点作用域并清空站点层搜索；站点 A/B 互不串。
  // OneDrive / 产物 / 项目资料的搜索筛选按产品决策保留，切回 tab 时不丢失。
  // 收件箱 / 发件箱各自独立作用域：漏斗里那组条件在收件箱是「发件人」、在发件箱是「收件人」，
  // 分开存才不会把「收件箱筛了张伟」当成「发件箱筛了收件人张伟」。
  const [scopes, setScopes] = useState<Record<string, ScopeState>>({});
  const [queryFocused, setQueryFocused] = useState(false);
  const [mailbox, setMailbox] = useState<Mailbox>("inbox");
  const [mailboxOpen, setMailboxOpen] = useState(false);
  const [fullFilterOpen, setFullFilterOpen] = useState(false);
  const [pendingName, setPendingName] = useState<string | null>(null);
  // Figma 9650:46400（宽，带头像）/ 1132:19398（窄，无头像+正文换行）：
  // 以面板实际宽度为准，< OUTLOOK_NARROW_BREAKPOINT 切窄版布局。
  const [panelNarrow, setPanelNarrow] = useState(false);
  const [panelEl, setPanelEl] = useState<HTMLDivElement | null>(null);
  // 云盘层级导航：面包屑路径（每级是 folder/site），空数组 = 根级
  const [cloudTrail, setCloudTrail] = useState<CloudEntry[]>([]);
  const pendingRef = useRef(false);
  // 每次离开草稿都使旧下载失效，即使随后回到相同会话。
  const epoch = useRef(0);
  const renderedOwner = cloudConversationAccount();
  useLayoutEffect(() => () => { epoch.current++; }, [projectId, draftId, isDemoMode, renderedOwner]);
  const mailboxRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const id = useId();
  const isCloudTree = source === "OneDrive" || source === "SharePoint";
  const currentSite = source === "SharePoint" ? cloudTrail[0] : undefined;
  const scopeKey = currentSite ? `sp:${currentSite.id}` : source === "SharePoint" ? "sp:root" : source === "Outlook" ? `Outlook:${mailbox}` : source;
  const scope = scopes[scopeKey] ?? EMPTY_SCOPE;
  const { query, formats, timeFilter, people } = scope;
  const isInbox = mailbox === "inbox";
  // 漏斗里「人」这一组的标题跟着邮箱走：收件箱筛发件人、发件箱筛收件人，两者互斥、不会同时出现
  const peopleLabel = isInbox ? "发件人" : "收件人";

  const updateScope = useCallback((key: string, patch: Partial<ScopeState>) => {
    setScopes(prev => ({ ...prev, [key]: { ...EMPTY_SCOPE, ...prev[key], ...patch } }));
  }, []);
  const clearScope = useCallback((key: string) => {
    setScopes(prev => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);
  const setQuery = useCallback((value: string) => updateScope(scopeKey, { query: value }), [scopeKey, updateScope]);
  const setFormats = useCallback((value: FileFormat[]) => updateScope(scopeKey, { formats: value }), [scopeKey, updateScope]);
  const setTimeFilter = useCallback((value: TimeFilter) => updateScope(scopeKey, { timeFilter: value }), [scopeKey, updateScope]);
  const setPeople = useCallback((value: UploaderFilter | ((prev: UploaderFilter) => UploaderFilter)) => {
    updateScope(scopeKey, { people: typeof value === "function" ? value(scopes[scopeKey]?.people ?? EMPTY_UPLOADER_FILTER) : value });
  }, [scopeKey, scopes, updateScope]);

  // 层级导航统一走这里：离开站点时销毁该站点作用域，返回站点列表时清空站点层搜索，
  // 已勾选文件（App 层 attachments）不参与，天然跨层保留。
  const navigateTrail = (nextTrail: CloudEntry[]) => {
    if (currentSite && currentSite.id !== nextTrail[0]?.id) clearScope(`sp:${currentSite.id}`);
    if (source === "SharePoint" && !currentSite && nextTrail[0]) clearScope(`sp:${nextTrail[0].id}`);
    if (!nextTrail.length && source === "SharePoint") updateScope("sp:root", { query: "" });
    setCloudTrail(nextTrail);
    setFullFilterOpen(false);
  };
  const changeTab = (tab: AttachmentSource) => {
    if (source === "SharePoint") {
      if (currentSite) clearScope(`sp:${currentSite.id}`);
      updateScope("sp:root", { query: "" });
    }
    setCloudTrail([]);
    setFullFilterOpen(false);
    setMailboxOpen(false);
    onSourceChange(tab);
  };
  const projectRecords = source === "项目资料" ? projectFiles?.sources.filter(file => file.status === "enabled") : source === "产物" ? projectFiles?.artifacts : undefined;
  const availableFiles: ExampleFile[] = projectRecords ? projectRecords.map(file => {
    const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
    const kind = ["jpg", "jpeg", "png"].includes(extension) ? "image" : ["eml", "msg"].includes(extension) ? "email" : "document";
    return file.blob
      ? { name: file.name, kind, extension, blob: file.blob }
      : { name: file.name, kind, extension, url: file.url, size: file.size, ...(file.cloudContent ? {cloudId:file.id}: {}) };
  }) : (isDemoMode ? EXAMPLE_FILES : []);
  // 所有页签共用资料库/项目同一套筛选判定：格式（含文件夹 / 邮件无此维度）+ 更新时间 + 搜索词，
  // 邮件额外多一组「发件人 / 收件人」。
  const showFormats = source !== "Outlook";

  // 面板宽度 < 断点 → 窄版：隐藏头像、正文换行。
  // 面板走 Portal 渲染，故用 callback ref 拿到节点后再 observe（挂载时 panelRef 仍为 null）。
  useLayoutEffect(() => {
    if (!panelEl) return;
    const update = () => setPanelNarrow(panelEl.clientWidth < OUTLOOK_NARROW_BREAKPOINT);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(panelEl);
    return () => observer.disconnect();
  }, [panelEl]);

  // 勾选身份用「来源 + 条目 id」而不是文件名：不同站点的同名文件互不覆盖，
  // 切换作用域/被筛选隐藏也不影响底部已选汇总。
  const entryOrigin = (entry: CloudEntry) => `${source}:${entry.id}`;

  const selectFile = async (item: typeof EXAMPLE_FILES[number], origin: string) => {
    const name = item.name;
    const selected = attachments.find(attachment => attachment.origin === origin);
    if (selected) {
      onRemove(selected.id);
      return;
    }
    if (pendingRef.current) return;
    if (attachments.length >= MAX_ATTACHMENTS) {
      toast.error(`最多上传 ${MAX_ATTACHMENTS} 个文件`);
      return;
    }
    const clicked = { demo: isDemoMode, owner: renderedOwner, projectId, draftId, epoch: epoch.current };
    const current = () => selectionCurrent(clicked, {
      demo: getDemoMode(), owner: cloudConversationAccount(), projectId, draftId, epoch: epoch.current,
    });
    if (!current()) return;
    pendingRef.current = true;
    setPendingName(name);
    try {
      let blob = item.blob;
      if (!blob && item.cloudId) { blob=await downloadCloudProjectFile(item.cloudId) ?? undefined; if(!blob) throw Error("云端文件暂不可用，请重试"); }
      if (item.url) {
        const response = await fetch(item.url);
        if (!response.ok) throw new Error(`示例文件读取失败 (${response.status})`);
        blob = await response.blob();
      }
      if (!blob) throw new Error("示例文件内容不存在");
      if (!current()) return;
      const file = new File([blob], name, { type: blob.type });
      const badge = SOURCE_BADGE[source];
      const projectScope = projectId !== undefined && (source === "项目资料" || source === "产物")
        ? { projectId, demo: clicked.demo, owner: clicked.owner, origin } : undefined;
      onAddFiles([stampFileMeta(file, { ...(badge ? { badge } : {}), origin, projectScope })]);
    } catch (error) {
      if (current()) toast.error(error instanceof Error ? error.message : "无法读取示例文件，请重试");
    } finally {
      pendingRef.current = false;
      setPendingName(null);
    }
  };

  const selectEmail = (email: OutlookEmail) => {
    const name = emailFileName(email);
    const origin = `Outlook:${email.id}`;
    const selected = attachments.find(attachment => attachment.origin === origin);
    if (selected) {
      onRemove(selected.id);
      return;
    }
    if (attachments.length >= MAX_ATTACHMENTS) {
      toast.error(`最多上传 ${MAX_ATTACHMENTS} 个文件`);
      return;
    }
    // 设计稿 9935:55306：邮件角标为 Outlook，副标题显示「对方」（收件箱=发件人，发件箱=收件人）
    onAddFiles([stampFileMeta(new File([emailBlob(email, mailbox)], name, { type: "message/rfc822" }), {
      badge: OUTLOOK_BADGE,
      subtitle: emailPersonName(email, mailbox),
      origin,
    })]);
  };

  // 邮件列表：搜索（发件人 / 收件人 / 标题 / 正文）+ 更新时间 + 「发件人 / 收件人」筛选。
  // 邮件没有格式维度，所以 formats 不参与；人名筛选与项目来源的上传人同一份判定（多选 + 摘要行）。
  // 真实模式下只有「项目资料」/「产物」可能有真实数据； Outlook / OneDrive / SharePoint
  // 没有接入服务端，一律显示明确的未接入提示，但绝不影响真实项目文件与真实产物。
  const realSourceAvailable = source === "项目资料"
    ? Boolean(projectFiles?.sources.some(file => file.status === "enabled"))
    : source === "产物" ? Boolean(projectFiles?.artifacts.length) : false;
  const showUnconnected = !isDemoMode && !realSourceAvailable;

  const visibleEmails = isDemoMode ? mailboxEmails(mailbox).filter(email => {
    if (query.trim() && !emailSearchText(email).toLowerCase().includes(query.trim().toLowerCase())) return false;
    if (people.members.length > 0 && !people.members.includes(emailPersonName(email, mailbox))) return false;
    return matchFileFilters(
      { name: email.title, format: "其他", modified: emailDate(email.time) },
      { formats: [], timeFilter },
    );
  }) : [];

  // 云盘列表：OneDrive / SharePoint 的层级 mock 只在演示模式出现；产物优先真实 artifacts，
  // 项目资料沿用真实项目文件；真实模式没有数据源时一律空列表，由下面给出明确空状态。
  const cloudTreeRoot: CloudEntry[] = !isDemoMode ? [] : source === "OneDrive" ? ONE_DRIVE_ROOT : SHAREPOINT_ROOT;
  const artifactEntries: CloudEntry[] = (projectFiles?.artifacts ?? []).length
    ? (projectFiles?.artifacts ?? []).map(file => ({
        id: file.id,
        name: file.name,
        kind: "file" as const,
        icon: cloudIcon(file.name),
        // 设计稿产物元信息：任务名称 · 大小 · 时间；任务名称取自 artifact.owner
        meta: `${file.owner} · ${formatFileSize(file.blob ? file.blob.size : file.size)} · ${stampOf(file.createdAt)}`,
        modified: file.createdAt,
        real: file.blob
          ? { name: file.name, kind: "document" as const, extension: file.name.split(".").pop()?.toLowerCase() ?? "", blob: file.blob }
          : { name: file.name, kind: "document" as const, extension: file.name.split(".").pop()?.toLowerCase() ?? "", url: file.url, size: file.size, ...(file.cloudContent ? {cloudId:file.id}: {}) },
      }))
    : (isDemoMode ? DEMO_ARTIFACT_ENTRIES : []);
  const projectEntries: CloudEntry[] = availableFiles.map((file, index) => ({
    id: projectRecords?.[index]?.id ?? file.name,
    name: file.name,
    kind: "file",
    icon: file.kind === "image" ? "" : cloudIcon(file.name),
    meta: `${file.extension.toUpperCase()} · ${formatFileSize(file.blob ? file.blob.size : file.size)}`,
    modified: projectRecords?.[index]?.createdAt,
    real: file,
  }));

  // 当前层级条目：树形来源根据 cloudTrail 下钻，产物/项目资料为平铺列表
  const cloudLevelEntries: CloudEntry[] = isCloudTree
    ? cloudTrail.length ? (cloudTrail[cloudTrail.length - 1].children ?? []) : cloudTreeRoot
    : source === "产物" ? artifactEntries : projectEntries;
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const cloudVisibleEntries = sortDisabledLast(cloudLevelEntries.filter(entry => {
    if (normalizedQuery && !entry.name.toLocaleLowerCase().includes(normalizedQuery)) return false;
    // 文件夹/站点始终是路径入口，不受文件类型与更新时间筛选影响，否则用户会找不到路。
    if (entry.kind !== "file") return true;
    return matchFileFilters(
      { name: entry.name, format: cloudEntryFormat(entry), modified: cloudEntryModified(entry) },
      { formats, timeFilter },
    );
  }));
  // 占位文字写明搜索范围：站点层搜站点名，站点内限定当前站点，其余页签搜文件名
  const searchPlaceholder = source === "SharePoint"
    ? (currentSite ? `搜索 ${currentSite.name} 中的文件` : "搜索站点")
    : source === "Outlook" ? "搜索邮件" : "搜索文件名";

  // viaCheckbox=true 表示点在复选框上：所有条目都切换附件勾选；否则文件夹/站点下钻、文件加入附件。
  const openCloudEntry = (entry: CloudEntry, viaCheckbox = false) => {
    if (entry.disabled) return;
    const origin = entryOrigin(entry);
    if (entry.kind !== "file") {
      if (viaCheckbox) {
        // 站点/文件夹不是真实文件：用虚拟 File 加入输入框，图标与元信息跟随条目。
        const name = entry.name;
        const existing = attachments.find(attachment => attachment.origin === origin);
        if (existing) {
          onRemove(existing.id);
        } else if (attachments.length >= MAX_ATTACHMENTS) {
          toast.error(`最多上传 ${MAX_ATTACHMENTS} 个文件`);
        } else {
          // 文件夹显示来源角标；站点按设计稿不加角标
          const badge = entry.kind === "folder" ? SOURCE_BADGE[source] : undefined;
          onAddFiles([makeVirtualFile(name, entry.icon, entry.meta, badge, origin)]);
        }
        return;
      }
      navigateTrail([...cloudTrail, entry]);
      return;
    }
    const item = entry.real ?? {
      name: entry.name,
      kind: "document" as const,
      extension: entry.name.split(".").pop()?.toLowerCase() ?? "",
      blob: examplePdf(entry.name),
    };
    void selectFile(item, origin);
  };

  return (
    <PopoverContent
      ref={setPanelEl}
      side="top"
      align="start"
      sideOffset={8}
      collisionPadding={8}
      aria-label={t("选择工作内容")}
      onOpenAutoFocus={event => {
        event.preventDefault();
        searchRef.current?.focus();
      }}
      onCloseAutoFocus={event => {
        event.preventDefault();
        onClose();
      }}
      onInteractOutside={event => {
        // 筛选菜单、日期浮层/抽屉都挂在 body 上；点它们不算点出附件面板
        if (event.target instanceof Element && event.target.closest("[data-operation-menu], .library-calendar-popover, .library-date-layer")) event.preventDefault();
      }}
      onEscapeKeyDown={event => {
        // 邮箱下拉/筛选菜单/日期层开着时，Esc 先关它们，不能连整个附件面板一起关掉。
        // FileFilterButton 自己有 document 级 Esc 监听会关菜单，这里只负责拦住 Popover 的关闭。
        if (mailboxOpen) {
          event.preventDefault();
          setMailboxOpen(false);
          mailboxRef.current?.focus();
        } else if (fullFilterOpen) {
          event.preventDefault();
        }
      }}
      className="z-[350] flex h-[420px] max-h-[var(--radix-popover-content-available-height)] w-[var(--radix-popover-trigger-width)] flex-col gap-[var(--bc-space-16)] overflow-hidden rounded-[var(--bc-radius-20)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] pl-[var(--bc-space-16)] pr-[var(--bc-space-none)] pt-[var(--bc-space-none)] pb-[var(--bc-space-12)] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
    >
      {/* 灰色分隔线做成独立的一层放在页签后面：原先把 border-b 挂在 tablist 上时，
          overflow-x-auto 会把页签的蓝线裁在分隔线上方，看着像灰线盖住了蓝线。 */}
      <div className="relative shrink-0 pr-[var(--bc-space-16)]">
        <div role="tablist" aria-label={t("文件来源")} className="flex h-[48px] gap-[var(--bc-space-24)] overflow-x-auto">
          {(["Outlook", "OneDrive", "SharePoint", "项目资料", "产物"] as const).filter(tab => tab !== "项目资料" || hasProject).map(tab => (
            <button
              key={tab}
              id={`${id}-${tab}`}
              type="button"
              role="tab"
              aria-selected={source === tab}
              aria-controls={`${id}-files`}
              onClick={() => changeTab(tab)}
              className={`relative z-10 h-[48px] shrink-0 cursor-pointer border-b-2 bg-transparent p-[var(--bc-space-none)] text-[length:var(--bc-font-size-default-s3)] leading-[var(--bc-line-height-default-h3)] tracking-[0.016px] ${source === tab ? "border-[var(--bc-line-color-default)] font-medium text-[color:var(--bc-content-color-default)]" : "border-transparent font-normal text-[color:var(--bc-content-secondary)]"}`}
            >
              {t(tab)}
            </button>
          ))}
        </div>
        {/* 分隔线右端要收在 16px 内边距处（Figma 9650:46400 面板 padding 左右各 16，页签下边框随内容宽）。
            absolute 定位相对 padding box，父级的 pr-[var(--bc-space-16)] 管不到它，所以右侧必须显式 right-[16px]，
            否则这条灰线会一路顶到面板右边圆角，看着像把页签栏和右侧封在一起。 */}
        <div aria-hidden className="pointer-events-none absolute bottom-0 left-0 right-[16px] h-px bg-[var(--bc-line-gray-default)]" />
      </div>
      <div className="flex shrink-0 items-center gap-[var(--bc-space-12)] pr-[var(--bc-space-16)]">
        <label className="flex h-[32px] min-w-0 flex-1 items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] bg-[var(--bc-bg-gray-default)] pl-[var(--bc-space-8)] pr-[var(--bc-space-16)]">
          <MenuIcon src={queryFocused ? "/assets/search-dialog-search.svg" : "/assets/search-dialog-search-default.svg"} alt="" className="size-[16px] shrink-0" />
          <input
            ref={searchRef}
            aria-label={searchPlaceholder}
            value={query}
            onChange={event => setQuery(event.target.value)}
            onFocus={() => setQueryFocused(true)}
            onBlur={() => setQueryFocused(false)}
            placeholder={searchPlaceholder}
            className="min-w-0 flex-1 bg-transparent text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] outline-none placeholder:text-[color:var(--bc-content-quaternary)]"
          />
          {query && (
            <button type="button" aria-label={t("清空搜索")} onMouseDown={event => event.preventDefault()} onClick={() => setQuery("")} className="flex size-[16px] shrink-0 cursor-pointer items-center justify-center">
              <MenuIcon src="/assets/f802d.svg" alt="" className="size-[12px]" />
            </button>
          )}
        </label>
        {/* Figma 9650:46402：搜索框右侧「收件箱 ∨」下拉（仅 Outlook）。
            这份选择决定列表看谁、以及漏斗里那一组筛的是谁 —— 收件箱筛「发件人」、发件箱筛「收件人」，
            两者互斥，永远不会同时出现在筛选面板里。 */}
        {source === "Outlook" && (
          <>
            <button
              ref={mailboxRef}
              type="button"
              aria-haspopup="menu"
              aria-expanded={mailboxOpen}
              aria-label={`${t("邮箱")}: ${t(OUTLOOK_MAILBOXES.find(item => item.value === mailbox)?.label ?? "收件箱")}`}
              onClick={() => setMailboxOpen(open => !open)}
              className={`flex h-[28px] shrink-0 cursor-pointer items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-4)] px-[var(--bc-space-4)] py-[calc((28px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] ${mailboxOpen ? "bg-[var(--bc-bg-gray-hover)]" : "hover:bg-[var(--bc-bg-gray-hover)]"}`}
            >
              {t(OUTLOOK_MAILBOXES.find(item => item.value === mailbox)?.label ?? "收件箱")}
              <MenuIcon src="/assets/msg-fold-down.svg" alt="" className="size-[16px] shrink-0" />
            </button>
            {mailboxOpen && (
              <OperationMenu
                anchor={mailboxRef.current}
                align="end"
                gap={4}
                role="menu"
                aria-label={t("选择邮箱")}
                onKeyDown={event => {
                  if (event.key === "Escape") {
                    event.stopPropagation();
                    setMailboxOpen(false);
                    mailboxRef.current?.focus();
                  }
                }}
                className="w-[160px] rounded-[var(--bc-radius-12)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] px-[var(--bc-space-8)] py-[var(--bc-space-4)] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
              >
                <div className="flex flex-col py-[var(--bc-space-4)]">
                  {OUTLOOK_MAILBOXES.map(item => (
                    <button
                      key={item.value}
                      type="button"
                      role="menuitemradio"
                      aria-checked={mailbox === item.value}
                      onClick={() => {
                        setMailbox(item.value);
                        setMailboxOpen(false);
                        setFullFilterOpen(false);
                      }}
                      className={`flex h-[36px] w-full cursor-pointer items-center justify-between rounded-[var(--bc-radius-8)] px-[var(--bc-space-8)] text-left text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)] ${mailbox === item.value ? "font-medium" : "font-normal"}`}
                    >
                      {t(item.label)}
                      {mailbox === item.value && <MenuIcon src="/assets/ecd73.svg" alt="" />}
                    </button>
                  ))}
                </div>
              </OperationMenu>
            )}
          </>
        )}
        {/* SharePoint 站点列表页（根级）没有筛选、图标直接隐藏；进入站点后才出现。
            其余页签统一用完整筛选：格式（文档/表格/文件夹/其他）+ 更新时间（近 7 天 / 近 30 天 / 自定义），
            Outlook 换成「发件人 / 收件人」+ 更新时间 —— 都是同一个 FileFilterButton，
            与项目「来源」筛上传人完全同一套交互（空态行 → 选择成员浮层 → 摘要行 hover 编辑/删除 → 重置筛选项）。 */}
        {!(source === "SharePoint" && cloudTrail.length === 0) && (
          <FileFilterButton
            key={`${source}-${source === "Outlook" ? mailbox : ""}`}
            ariaLabel="筛选"
            selectedFormats={formats}
            onFormatsChange={setFormats}
            formatOptions={showFormats ? CLOUD_FORMATS : []}
            timeFilter={timeFilter}
            onTimeFilterChange={setTimeFilter}
            uploader={source === "Outlook" ? people : undefined}
            onUploaderChange={source === "Outlook" ? setPeople : undefined}
            uploaderLabel={peopleLabel}
            uploaderEmptyLabel="请选择"
            showSelfOption={false}
            uploaderOptions={source === "Outlook" && isDemoMode ? emailPeople(mailbox) : []}
            onOpenChange={setFullFilterOpen}
          />
        )}
      </div>
      {/* 面板本体左内边距 16、右侧留给滚动条（pr-[var(--bc-space-none)]），因此列表内容右侧再补 10px：
          16px 减去 .outlook-scroll 的 6px 滚动条宽度，让行的底色左右同为 16px，滚动条仍贴最右。 */}
      <div id={`${id}-files`} role="tabpanel" aria-labelledby={`${id}-${source}`} className="outlook-scroll min-h-0 flex-1 overflow-y-auto pr-[calc(16px-6px)] [scrollbar-gutter:stable]">
        {showUnconnected ? (
          <div role="status" className="flex flex-col items-center justify-center py-[var(--bc-space-24)]">
            <img src="/assets/c0d09.png" alt="" className="-mb-[34px] w-[200px] max-w-full object-contain" />
            <p className="pb-[var(--bc-space-16)] text-center text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-tertiary)]">
              {t(source === "Outlook" ? "暂无邮件" : source === "SharePoint" ? "暂无站点" : "暂无文件")}
            </p>
          </div>
        ) : source === "Outlook" ? (
          <OutlookEmailList
            emails={visibleEmails}
            isSelected={email => attachments.some(attachment => attachment.origin === `Outlook:${email.id}`)}
            onToggle={selectEmail}
            narrow={panelNarrow}
            mailbox={mailbox}
          />
        ) : (
        <div className="flex flex-col gap-[var(--bc-space-16)]">
          {/* 面包屑（Figma 9622:48275 / 9661:46705）：进入文件夹/站点后出现，12px，最后一级 0.88、其余 0.38、分隔符 0.26 */}
          {isCloudTree && cloudTrail.length > 0 && (
            <nav aria-label={t("当前位置")} className="flex flex-wrap items-center gap-[var(--bc-space-8)] text-[length:var(--bc-font-size-default-s1)] leading-[var(--bc-line-height-default-h1)] tracking-[0.012px]">
              <button type="button" onClick={() => navigateTrail([])} className="cursor-pointer text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] text-[color:var(--bc-content-tertiary)] hover:text-[color:var(--bc-content-primary)]">{t(source)}</button>
              {cloudTrail.map((crumb, index) => (
                <span key={crumb.id} className="flex items-center gap-[var(--bc-space-8)]">
                  <span aria-hidden className="text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] text-[color:var(--bc-content-quaternary)]">/</span>
                  <button type="button" onClick={() => navigateTrail(cloudTrail.slice(0, index + 1))} className={`cursor-pointer text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] ${index === cloudTrail.length - 1 ? "text-[color:var(--bc-content-primary)]" : "text-[color:var(--bc-content-tertiary)] hover:text-[color:var(--bc-content-primary)]"}`}>{crumb.name}</button>
                </span>
              ))}
            </nav>
          )}
          {/* 纵向列表行（Figma 9622:48234 等）：checkbox16 + 图标32 + [名称14/0.88、元信息12/0.6]，行 gap4、hover #F7F7F7、选中底 #F2F2F2 */}
          <div className="flex flex-col gap-[var(--bc-space-4)]">
            {cloudVisibleEntries.map(entry => {
              const isFile = entry.kind === "file";
              const item = entry.real;
              // 文件夹/站点以虚拟附件名进输入框；文件用真实附件名。选中态统一由 attachments 驱动
              const name = isFile && item ? item.name : entry.name;
              const selected = attachments.some(attachment => attachment.origin === entryOrigin(entry));
              const pending = isFile && pendingName === name;
              return (
                <div
                  key={entry.id}
                  role="button"
                  tabIndex={entry.disabled ? -1 : 0}
                  aria-label={entry.name}
                  aria-pressed={isFile ? selected : undefined}
                  aria-disabled={entry.disabled || undefined}
                  aria-busy={pending || undefined}
                  title={entry.name}
                  onClick={() => openCloudEntry(entry)}
                  onKeyDown={event => {
                    if (entry.disabled) return;
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      openCloudEntry(entry);
                    }
                  }}
                  className={`group flex w-full shrink-0 items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] px-[var(--bc-space-8)] py-[var(--bc-space-8)] text-left font-normal outline-none focus-visible:ring-1 focus-visible:ring-[#1c61f1] ${entry.disabled ? "cursor-not-allowed" : "cursor-pointer"} ${selected ? "bg-[var(--bc-bg-gray-selected)]" : "hover:bg-[var(--bc-bg-gray-hover)]"}`}
                >
                  {entry.disabled ? (
                    <img src={CLOUD_UNCHECKED} alt="" className="size-[16px] shrink-0 opacity-40" />
                  ) : (
                    <button
                      type="button"
                      aria-label={`${t(selected ? "取消选择" : "选择")} ${entry.name}`}
                      aria-pressed={selected}
                      onClick={event => { event.stopPropagation(); openCloudEntry(entry, true); }}
                      className="flex size-[16px] shrink-0 cursor-pointer items-center justify-center p-[var(--bc-space-none)]"
                    >
                      <img src={selected ? CLOUD_CHECKED : CLOUD_UNCHECKED} alt="" />
                    </button>
                  )}
                  <span className="flex size-[32px] shrink-0 items-center justify-center">
                    {entry.kind === "folder" || entry.kind === "site" ? (
                      <img src={entry.icon} alt="" className={entry.bigFolderIcon ? "size-[40px] max-w-none shrink-0" : "size-[32px] shrink-0 object-contain"} />
                    ) : item?.kind === "image" ? (
                      <PickerImage file={item} />
                    ) : (
                      <img src={entry.icon} alt="" className={`size-[32px] shrink-0 object-contain ${entry.disabled ? "opacity-30" : ""}`} />
                    )}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className={`truncate text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] ${entry.disabled ? "text-[color:var(--bc-content-quaternary)]" : "text-[color:var(--bc-content-primary)]"}`}>{entry.name}</span>
                    <span className={`truncate text-[length:var(--bc-font-size-default-s1)] leading-[var(--bc-line-height-default-h1)] tracking-[0.012px] ${entry.disabled ? "text-[color:var(--bc-content-quaternary)]" : "text-[color:var(--bc-content-secondary)]"}`}>{pending ? t("读取中") : entry.meta}</span>
                  </span>
                  {/* 可下钻的条目（文件夹 / SharePoint 站点）hover 时右侧浮出 16px 右箭头（Figma 9622:48234 的 Direction right-large）。
                      平时不占视觉噪音，键盘聚焦时同样出现，方便只靠键盘的人知道这里能进。 */}
                  {(entry.kind === "folder" || entry.kind === "site") && !entry.disabled && (
                    <MenuIcon
                      src="/assets/file-drill-right.svg"
                      alt=""
                      aria-hidden
                      className="pointer-events-none size-[16px] shrink-0 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100"
                    />
                  )}
                </div>
              );
            })}
            {!cloudVisibleEntries.length && <p className="py-[40px] text-center text-[length:var(--bc-font-size-default-s2)] text-[color:var(--bc-content-tertiary)]">{t("没有匹配的文件")}</p>}
          </div>
        </div>
        )}
      </div>
      <span className="sr-only">{t(isDemoMode ? "当前使用本地示例文件，选中文件会添加到输入框附件。" : "尚未接入真实数据")}</span>
    </PopoverContent>
  );
}
