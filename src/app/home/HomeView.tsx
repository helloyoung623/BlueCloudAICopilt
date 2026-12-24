import type { ChatInputSend } from "../chat/types";
import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { motion } from "motion/react";
import { OperationMenu } from "../components/operation-menu";

import { ConnectorMenuPanel } from "../components/connector-menu-panel";
import { HomeBackground } from "../components/home-background";
import { ChatInput } from "../chat/ChatInput";
import { AIIcon } from "../ppt/panels";
import type { PptPageCount } from "../ppt/types";
import type { ChatAttachment } from "../components/attachment-tray";
import type { InputToken } from "../chat/input-tokens";
import type { DraftEditHint } from "../chat/draft-edit";
import type { ProjectItem } from "../projects/types";
import { resolveProjectFiles } from "../components/project-files";
import { CreateProjectDialog } from "../projects/ProjectViews";
import { useLocale } from "../i18n";
import { useDemoMode } from "../demo-mode";
import { UsageNoticeBanner } from "../components/usage-notice-banner";
import type { Artifact } from "../workbench/artifact";

function HomeProjectPicker({ projects, selectedProjectId, onSelectProject, onCreateProject, onOpenConnectors }: {
  projects: ProjectItem[];
  selectedProjectId: number | null;
  onSelectProject: (id: number | null) => void;
  onCreateProject: (project: Omit<ProjectItem, "id">) => void;
  onOpenConnectors?: () => void;
}) {
  const { t } = useLocale();
  const [menuOpen, setMenuOpen] = useState(false);
  const [connectorsOpen, setConnectorsOpen] = useState(false);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);
  const connectorButtonRef = useRef<HTMLButtonElement>(null);
  const selectedProject = projects.find(project => project.id === selectedProjectId) ?? null;

  useEffect(() => {
    if (!menuOpen && !connectorsOpen) return;
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!pickerRef.current?.contains(event.target as Node)) {
        setMenuOpen(false);
        setConnectorsOpen(false);
      }
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    return () => document.removeEventListener("mousedown", closeOnOutsideClick);
  }, [menuOpen, connectorsOpen]);

  return (
    <>
      <div ref={pickerRef} className="relative w-full px-[16px]">
        {menuOpen && (
          <OperationMenu role="menu" gap={4} anchor={pickerRef.current?.querySelector("button") ?? null} className="flex w-[232px] flex-col overflow-y-auto rounded-[12px] border border-[#f2f2f2] bg-white px-[8px] py-[4px] shadow-[0_0_12px_rgba(0,0,0,0.08)]">
            <div className="flex max-h-[470px] w-full shrink-0 flex-col overflow-x-hidden overflow-y-auto py-[4px]">
              {projects.length === 0 && (
                <div className="shrink-0 rounded-[8px] px-[8px] py-[11px] text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[rgba(0,0,0,0.38)]">
                  {t("暂无项目")}
                </div>
              )}
              {projects.map(project => {
                const isSelected = selectedProjectId === project.id;
                return (
                  <button
                    key={project.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={isSelected}
                    onClick={() => {
                      onSelectProject(project.id);
                      setMenuOpen(false);
                    }}
                    className="flex w-full shrink-0 cursor-pointer items-center gap-[8px] rounded-[8px] px-[8px] py-[11px] text-left hover:bg-[#f7f7f7]"
                  >
                    <img src="/assets/d95df.svg" alt="" className="shrink-0" />
                    <span className={`min-w-0 flex-1 truncate text-[14px] leading-[22px] tracking-[0.014px] text-[rgba(0,0,0,0.88)] ${isSelected ? "font-medium" : "font-normal"}`}>
                      {project.name}
                    </span>
                    {isSelected && <img src="/assets/ecd73.svg" alt="" className="shrink-0" />}
                  </button>
                );
              })}
              <div className="relative h-0 w-full shrink-0">
                <img src="/assets/4b9c6.svg" alt="" className="absolute left-0 top-[-0.5px] max-w-none" />
              </div>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  setCreateProjectOpen(true);
                }}
                className="flex w-full shrink-0 cursor-pointer items-center gap-[8px] rounded-[8px] px-[8px] py-[11px] text-left hover:bg-[#f7f7f7]"
              >
                <img src="/assets/eede2.svg" alt="" className="shrink-0" />
                <span className="text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[rgba(0,0,0,0.88)]">{t("新建项目")}</span>
              </button>
              {selectedProject && <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onSelectProject(null);
                  setMenuOpen(false);
                }}
                className="flex w-full shrink-0 cursor-pointer items-center gap-[8px] rounded-[8px] px-[8px] py-[11px] text-left hover:bg-[#f7f7f7]"
              >
                <img src="/assets/92b7f.svg" alt="" className="shrink-0" />
                <span className="text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[rgba(0,0,0,0.88)]">{t("不选择项目")}</span>
              </button>}
            </div>
          </OperationMenu>
        )}
        <div className="flex h-[40px] w-full items-center gap-[8px] overflow-hidden rounded-t-[16px] bg-[#f7f7f7] py-[4px] pl-[8px] pr-[4px]">
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => { setMenuOpen(open => !open); setConnectorsOpen(false); }}
            className={`flex min-w-0 cursor-pointer items-center gap-[8px] rounded-full px-[8px] py-[4px] transition-colors ${menuOpen ? "bg-[#e6e6e6]" : "hover:bg-[#e6e6e6]"}`}
          >
            <img src="/assets/6bcaa.svg" alt="" className="shrink-0" />
            <span className="truncate text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[rgba(0,0,0,0.88)]">
              {selectedProject?.name ?? t("选择项目")}
            </span>
          </button>
          <button
            ref={connectorButtonRef}
            type="button"
            aria-haspopup="menu"
            aria-expanded={connectorsOpen}
            onClick={() => { setConnectorsOpen(open => !open); setMenuOpen(false); }}
            className={`flex shrink-0 cursor-pointer items-center gap-[8px] rounded-full px-[8px] py-[4px] transition-colors ${connectorsOpen ? "bg-[#e6e6e6]" : "hover:bg-[#e6e6e6]"}`}
          >
            <img src="/assets/connector-plug-dark.svg" alt="" className="size-[16px] shrink-0" />
            <span className="text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[rgba(0,0,0,0.88)]">{t("连接器")}</span>
          </button>
        </div>
        {connectorsOpen && connectorButtonRef.current && (
          <OperationMenu
            anchor={connectorButtonRef.current}
            gap={8}
            role="menu"
            aria-label={t("连接器")}
            className="w-[232px] overflow-hidden rounded-[12px] border border-[#f2f2f2] bg-white px-[8px] py-[4px] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
          >
            <ConnectorMenuPanel onManage={() => { setConnectorsOpen(false); onOpenConnectors?.(); }} />
          </OperationMenu>
        )}
      </div>
      <CreateProjectDialog
        open={createProjectOpen}
        onOpenChange={setCreateProjectOpen}
        onCreate={onCreateProject}
      />
    </>
  );
}

// ── header ────────────────────────────────────────────────────────────────────


// 推荐问题按输入框当前功能切换：默认 / PPT 生成 / 构建工作台（Figma 10319:60095 / 10322:62796）
type SuggestMode = "default" | "ppt" | "workbench";
const SUGGESTION_SETS: Record<SuggestMode, string[]> = {
  default: ["找出近一周的邮件", "创建一个自动化任务，每天早上汇总未读邮件", "生成一份智能助手项目汇报PPT"],
  ppt: ["生成一份智能助手项目汇报PPT", "把这份会议纪要整理成 PPT", "做一份产品介绍 PPT 大纲"],
  workbench: ["构建一个什么样的工作台", "帮我搭建一个项目管理工作台", "创建一个数据分析工作台"],
};

// 推荐问题入场：淡入 + 上浮，位移逐颗加大形成视差层次（只走 transform/opacity，不占布局）
function suggestInStyle(shift: number, delay: number): CSSProperties {
  return {
    "--suggest-shift": `${shift}px`,
    animation: `suggestIn .52s cubic-bezier(.22,.61,.36,1) ${delay}s both`,
  } as unknown as CSSProperties;
}

function HomeView({ input, onInputChange, inputTokens, onSend, attachments, onAddFiles, onRemoveAttachment, pptGeneration, onPptGenerationChange, pptPages, onPptPagesChange, workbenchMode, onWorkbenchModeChange, projects, selectedProjectId, onSelectProject, onCreateProject, onOpenConnectors, artifacts, onOpenArtifact }: {
  input: string;
  onInputChange: (v: string, tokens: InputToken[], hint?: DraftEditHint) => void;
  /** 输入框里的内联 token（技能 / 专家 / 连接器）：随草稿一起保存。 */
  inputTokens: InputToken[];
  onSend: ChatInputSend;
  attachments: ChatAttachment[];
  onAddFiles: (files: File[]) => void;
  onRemoveAttachment: (id: string) => void;
  pptGeneration: boolean; onPptGenerationChange: (selected: boolean) => void;
  pptPages: PptPageCount; onPptPagesChange: (pages: PptPageCount) => void;
  workbenchMode: boolean; onWorkbenchModeChange: (selected: boolean) => void;
  projects: ProjectItem[];
  selectedProjectId: number | null;
  onSelectProject: (id: number | null) => void;
  onCreateProject: (project: Omit<ProjectItem, "id">) => void;
  onOpenConnectors?: () => void;
  /** 本地 Artifact 列表：刷新页面后从这里重新打开工作台。 */
  artifacts?: Artifact[];
  onOpenArtifact?: (id: string) => void;
}) {
  const { t } = useLocale();
  const { isDemoMode, usageNotice } = useDemoMode();
  const selectedProject = projects.find(project => project.id === selectedProjectId);
  // 推荐问题跟随功能切换：PPT 生成 / 构建工作台互斥，三个问题集各自独立。
  // activeMode 变化即换一组问题，容器 key 变化触发重挂载 → 逐条错峰淡入，提示用户问题已刷新。
  const activeMode: SuggestMode = workbenchMode ? "workbench" : pptGeneration ? "ppt" : "default";
  const suggestions = SUGGESTION_SETS[activeMode];
  // 用户开始输入文字或添加附件后，推荐问题让位给输入内容
  const showSuggestions = input.trim().length === 0 && attachments.length === 0;
  return (
    // 背景层（点阵 + 开场 shader）已上移到主内容区最外层的 HomeBackground（含顶栏整块），
    // 这里保持透明让背景透出，自身不再画任何背景。
    <div data-home-view className="flex-1 min-h-0 bg-transparent flex flex-col overflow-hidden">
      <style>{`@keyframes suggestIn{0%{opacity:0;transform:translateY(var(--suggest-shift,14px)) scale(.98)}100%{opacity:1;transform:translateY(0) scale(1)}}
@media (prefers-reduced-motion: reduce){[data-suggest-in]{animation:none!important;opacity:1!important;transform:none!important}}`}</style>
      <div className="conversation-gutter relative flex-1 min-h-0">
        <div className="conversation-content relative mx-auto flex h-full min-h-0 w-full flex-col items-center">
          {/* 欢迎语单独居中；推荐问题已按设计稿移到输入框上方 */}
          <div className="home-greeting-scope flex min-h-0 w-full flex-1 flex-col items-center justify-center overflow-y-auto [@media(max-height:520px)]:hidden">
          <div className="flex flex-col items-center">
          <div className="shrink-0 flex items-baseline gap-[8px]">
            <span className="home-greeting font-['PingFang SC'] text-[32px] font-medium leading-[42px] text-[rgba(0,0,0,0.88)] tracking-[0.032px]">{t("嗨，需要我为你做些什么？")}</span>
          </div>
          </div>
          {/* 工作台是独立 Artifact：刷新页面后聊天消息不在了，从这里重新打开。
              演示模式不展示这块（只隐藏入口，不删除 Artifact 数据，其他入口照常可用）。 */}
          {!isDemoMode && artifacts && artifacts.length > 0 && onOpenArtifact && (
            <div className="mt-[20px] w-full max-w-[640px] px-[24px]" data-home-artifacts>
              <p className="mb-[8px] text-[12px] font-normal leading-[18px] text-[rgba(0,0,0,0.38)]">{t("最近工作台")}</p>
              <div className="flex flex-col gap-[6px]">
                {artifacts.slice(0, 5).map(artifact => (
                  <button
                    key={artifact.id}
                    type="button"
                    data-home-artifact
                    data-artifact-id={artifact.id}
                    onClick={() => onOpenArtifact(artifact.id)}
                    className="flex w-full cursor-pointer items-center gap-[8px] rounded-[8px] bg-white/80 px-[12px] py-[8px] text-left shadow-[0_0_12px_rgba(0,0,0,0.04)] transition-colors hover:bg-white"
                  >
                    <span className="min-w-0 flex-1 truncate text-[14px] font-normal leading-[22px] text-[rgba(0,0,0,0.88)]">{artifact.title}</span>
                    <span className="shrink-0 text-[12px] leading-[18px] text-[rgba(0,0,0,0.38)]">v{artifact.currentVersion}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          </div>
          <div className="mt-auto w-full shrink-0">
          {/* 推荐问题：纵向 3 条，默认透明无背景无阴影，hover 才出灰底；三条统一宽度撑满整行（设计稿 fill 布局），位于灰条上方。
              输入文字/加附件时用 invisible 隐藏而非卸载，保留占位，避免欢迎区 flex-1 变高导致欢迎语下移。 */}
          {usageNotice === null && (
            <div key={activeMode} className={`flex w-full flex-col items-start gap-[8px] px-[24px] pb-[12px] ${showSuggestions ? "" : "invisible"}`}>
              {suggestions.map((s, i) => (
                <button key={s} onClick={() => onSend(t(s))} data-suggest-in style={suggestInStyle(12 + i * 6, 0.06 + i * 0.09)} className="flex w-full items-center gap-[10px] rounded-[8px] bg-transparent px-[8px] py-[8px] text-left transition-colors cursor-pointer hover:bg-[#f7f7f7]">
                  <AIIcon uid={`s-${activeMode}-${i}`} />
                  <span className="text-[14px] leading-[22px] text-[rgba(0,0,0,0.88)] whitespace-nowrap font-normal">{t(s)}</span>
                </button>
              ))}
            </div>
          )}
          {usageNotice !== null ? <UsageNoticeBanner /> : (
          <div className="[filter:drop-shadow(0_0_12px_rgba(0,0,0,0.08))]">
            <HomeProjectPicker
              projects={projects}
              selectedProjectId={selectedProjectId}
              onSelectProject={onSelectProject}
              onCreateProject={onCreateProject}
              onOpenConnectors={onOpenConnectors}
            />
            <ChatInput
              value={input}
              tokens={inputTokens}
              hasProject={Boolean(selectedProject)}
              projectFiles={selectedProject ? resolveProjectFiles(selectedProject.files, isDemoMode) : undefined}
              onChange={onInputChange}
              onSend={onSend}
              attachments={attachments}
              onAddFiles={onAddFiles}
              onRemoveAttachment={onRemoveAttachment}
              pptGeneration={pptGeneration}
              onPptGenerationChange={onPptGenerationChange}
              pptPages={pptPages}
              onPptPagesChange={onPptPagesChange}
              workbenchMode={workbenchMode}
              onWorkbenchModeChange={onWorkbenchModeChange}
              onOpenConnectors={onOpenConnectors}
            />
          </div>
          )}
          </div>
        </div>
      </div>
      <div className="flex h-[22px] shrink-0 items-center justify-center p-[4px] opacity-0">
        <span className="text-[10px] text-[rgba(0,0,0,0.26)]">{t("内容由AI生成，请注意核实")}</span>
      </div>
    </div>
  );
}


// Figma 9244:31238「移交项目」确认弹窗：选择人员后先确认，点确定才真正移交

export { HomeView };
