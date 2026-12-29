import { useEffect, useState } from "react";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "../ui/dialog";
import { Popover, PopoverAnchor } from "../ui/popover";
import { AddContentMenu } from "../add-content-menu";
import { AttachmentPicker } from "../attachment-picker";
import type { AttachmentSource } from "../attachment-picker";
import { AttachmentTray } from "../attachment-tray";
import type { ChatAttachment } from "../attachment-tray";
import { useDraftAttachments } from "../use-draft-attachments";
import type { AutomationEndConfig, AutomationRunTarget, ScheduleState } from "./types";
import type { ProjectItem } from "../../projects/types";
import { buildDefaultEndConfig, buildDefaultSchedule, isOnceScheduleExpired } from "./utils";
import { AdvancedSettings, ScheduleEditor } from "./automation-controls";
import { TIMEZONES } from "./constants";
import { useLocale } from "../../i18n";

// ============================================================================
// 新建自动化任务弹窗（Figma 9665 / 9782 / 9783 / 9785 Modal 720px）
// ============================================================================
function CreateAutomationDialog({ open, onOpenChange, onCreate, conversations, projects, onCreateProject }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // 点「创建」发起一个新会话，由 AI 创建这条任务（Figma 9625:49728）
  // newSessionEachRun：高级设置里「每次执行都新建任务」的勾选结果，随任务保存
  onCreate: (schedule: ScheduleState, prompt: string, attachments: ChatAttachment[], newSessionEachRun: boolean, runTarget: AutomationRunTarget, endConfig: AutomationEndConfig, timezone: string) => void;
  // 已有任务（会话）与新任务输入框同一份项目列表，供高级设置里的落点字段选择
  conversations: { id: number; title: string }[];
  projects: ProjectItem[];
  onCreateProject: (project: Omit<ProjectItem, "id">) => number;
}) {
  const { t } = useLocale();
  const [schedule, setSchedule] = useState<ScheduleState>(() => buildDefaultSchedule());
  // 仅一次的时间必须晚于当前时间：改排期后实时校验；点创建时再校验一次
  // （时间会流逝，打开弹窗时合法的时间到点创建时可能已经过去）。
  const [scheduleEdited, setScheduleEdited] = useState(false);
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [prompt, setPrompt] = useState("");
  // 「就」里的 + 与输入框同一套面板：菜单 → 文件选择/云盘面板 → 附件卡片
  const { attachments, addFiles, removeAttachment, clearAttachments } = useDraftAttachments();
  const [attachmentSource, setAttachmentSource] = useState<AttachmentSource | null>(null);
  // 高级设置（Figma 9783:70644）：默认收起；勾选项放外层，创建时一并带出
  const [advOpen, setAdvOpen] = useState(false);
  const [newSessionEachRun, setNewSessionEachRun] = useState(false);
  // 高级设置里的落点：默认「新建一个任务」（创建时先新建任务），
  // 勾选新会话后改用「项目」。切换执行方式不清空各自的字段，来回调不用重填。
  const [runTarget, setRunTarget] = useState<AutomationRunTarget>({ conversationId: "source", taskName: "", projectId: null });
  const patchRunTarget = (patch: Partial<AutomationRunTarget>) => setRunTarget(current => ({ ...current, ...patch }));
  // 结束时间 / 时区由弹窗持有：创建时要一起带过去，刚建好的任务再打开详情才能回显「重复 N 次」与 0/N
  const [endConfig, setEndConfig] = useState<AutomationEndConfig>(() => buildDefaultEndConfig(buildDefaultSchedule().time));
  const [timezone, setTimezone] = useState<string>(TIMEZONES[0]);

  useEffect(() => {
    if (open) {
      // 每次打开都重新取系统当前时间作为预填值（时刻 / 周几 / 几号）
      setSchedule(buildDefaultSchedule());
      setScheduleEdited(false);
      setSubmitAttempted(false);
      setPrompt("");
      setAdvOpen(false);
      setNewSessionEachRun(false);
      setRunTarget({ conversationId: "source", taskName: "", projectId: null });
      setEndConfig(buildDefaultEndConfig(buildDefaultSchedule().time));
      setTimezone(TIMEZONES[0]);
      setAttachmentSource(null);
      clearAttachments();
    }
  }, [open, clearAttachments]);

  const patchSchedule = (patch: Partial<ScheduleState>) => {
    setScheduleEdited(true);
    setSchedule(current => ({ ...current, ...patch }));
  };
  const onceExpired = isOnceScheduleExpired(schedule);
  const expiredHintVisible = onceExpired && (scheduleEdited || submitAttempted);
  const handleCreate = () => {
    if (onceExpired) {
      setSubmitAttempted(true);
      return;
    }
    onCreate(schedule, prompt.trim(), attachments, newSessionEachRun, runTarget, endConfig, timezone);
    // 附件已带进新会话，预览地址还要继续用，不能回收
    clearAttachments(false);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* 弹窗距视口上下各至少 32px：max-h = 100vh - 64px；内容超出时只有中间「内容区」滚动，
          标题栏与底部操作区固定不动（grid: auto / minmax(0,1fr) / auto） */}
      <DialogContent
        aria-describedby={undefined}
        className="grid max-h-[calc(100vh-64px)] w-[720px] max-w-[calc(100%-32px)] grid-rows-[auto_minmax(0,1fr)_auto] gap-[var(--bc-space-none)] overflow-hidden rounded-[var(--bc-radius-r4)] border-0 bg-[var(--bc-bg-gray-container)] p-[var(--bc-space-none)] shadow-[0_0_12px_rgba(0,0,0,0.08)] sm:max-w-[calc(100%-32px)] [&>button]:hidden"
      >
        {/* 标题栏：padding 16px 24px */}
        <div className="flex w-full flex-col gap-[var(--bc-space-s1)] px-[var(--bc-space-s6)] py-[var(--bc-space-s4)]">
          <div className="relative h-[24px] w-full">
            <DialogTitle className=" text-[length:var(--bc-font-size-default-s3)] font-medium leading-[var(--bc-line-height-default-h3)] tracking-[0.016px] text-[color:var(--bc-content-primary)]">
              {t("新建自动化任务")}
            </DialogTitle>
            <DialogClose asChild>
              <button
                type="button"
                aria-label={`${t("关闭")} ${t("新建自动化任务")} ${t("弹窗")}`}
                className="absolute right-0 top-0 flex size-[24px] cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] hover:bg-[var(--bc-bg-gray-hover)]"
              >
                <img src="/assets/f802d.svg" alt="" />
              </button>
            </DialogClose>
          </div>
        </div>

        {/* 内容区：padding 16px 12px, gap 24px。高度受限时自身滚动（标题/操作区固定） */}
        <div className="flex min-h-0 w-full flex-col gap-[var(--bc-space-s6)] overflow-y-auto px-[var(--bc-space-s3)] py-[var(--bc-space-s4)] [scrollbar-width:thin] [&::-webkit-scrollbar-thumb]:rounded-[var(--bc-radius-full)] [&::-webkit-scrollbar-thumb]:bg-[rgba(0,0,0,0.2)] [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar]:w-[8px]">
          {/* 当 行 */}
          <div className="flex w-full flex-col gap-[var(--bc-space-s3)] px-[var(--bc-space-s3)]">
            <span className="font-['TCloudNumber'] text-[length:var(--bc-font-size-number-s2)] font-normal leading-[var(--bc-line-height-number-h2)] text-[color:var(--bc-content-primary)]">{t("当")}</span>
            <div className="flex min-h-[40px] w-full flex-wrap items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] border border-[var(--bc-line-gray-default)] bg-white px-[var(--bc-space-s3)] py-[var(--bc-space-s2)]">
              <img src="/assets/automation-time-range.svg" alt="" className="size-[16px] shrink-0" />
              <ScheduleEditor schedule={schedule} onChange={patchSchedule} />
            </div>
            {/* 仅一次时间已过：改排期实时校验 / 点创建时兜底校验，设计稿 10715-60736 */}
            {expiredHintVisible && (
              <span className="text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] tracking-[0.001em] text-[color:var(--bc-functional-error-default)]">
                {t("时间已过，请选择一个未来的时间")}
              </span>
            )}
          </div>

          {/* 就 行 */}
          <div className="flex w-full flex-col gap-[var(--bc-space-s3)] px-[var(--bc-space-s3)]">
            <span className="font-['TCloudNumber'] text-[length:var(--bc-font-size-number-s2)] font-normal leading-[var(--bc-line-height-number-h2)] text-[color:var(--bc-content-primary)]">{t("就")}</span>
            <Popover open={attachmentSource !== null} onOpenChange={next => { if (!next) setAttachmentSource(null); }}>
              <PopoverAnchor asChild>
                {/* 滚动区 = 整个文字区（含 12px 内边距），滚动条落在框的最右边；
                    文字不再由 textarea 自己滚，避免出现「文字溢到框外、滚动条缩在中间」 */}
                <div className="relative flex w-full flex-col overflow-hidden rounded-[var(--bc-radius-r3)] border border-[var(--bc-line-gray-default)] bg-white focus-within:border-[var(--bc-line-color-default)]">
                  <div className="flex max-h-[132px] min-h-0 flex-col gap-[var(--bc-space-s2)] overflow-y-auto px-[var(--bc-space-s3)] pb-[var(--bc-space-s3)] pt-[var(--bc-space-s3)]">
                    <AttachmentTray attachments={attachments} onRemove={removeAttachment} />
                    <textarea
                      rows={1}
                      value={prompt}
                      onChange={event => setPrompt(event.target.value)}
                      placeholder={t("希望我干什么？")}
                      className="block min-h-[22px] w-full shrink-0 resize-none bg-transparent text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] outline-none placeholder:text-[color:var(--bc-content-quaternary)] [field-sizing:content]"
                    />
                  </div>
                  <div className="flex items-center gap-[var(--bc-space-s2)] p-[var(--bc-space-s2)]">
                    <AddContentMenu
                      hasProject={false}
                      onAddFiles={addFiles}
                      onSelectSource={setAttachmentSource}
                      iconSrc="/assets/automation-add-dark.svg"
                      iconClassName="size-[16px]"
                      onOpenChange={next => { if (next) setAttachmentSource(null); }}
                    />
                  </div>
                </div>
              </PopoverAnchor>
              {attachmentSource && (
                <AttachmentPicker
                  source={attachmentSource}
                  hasProject={false}
                  onSourceChange={setAttachmentSource}
                  attachments={attachments}
                  onAddFiles={addFiles}
                  onRemove={removeAttachment}
                  onClose={() => setAttachmentSource(null)}
                />
              )}
            </Popover>
          </div>

          {/* 高级设置：Figma 9783:70663（容器 padding 0 8px），展开后箭头翻转为 up-small */}
          <div className="flex w-full flex-col gap-[var(--bc-space-none)] px-[var(--bc-space-s2)]">
            <button
              type="button"
              aria-expanded={advOpen}
              onClick={() => setAdvOpen(current => !current)}
              className="flex w-fit cursor-pointer items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r2)] px-[var(--bc-space-s1)] py-[calc((28px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-secondary)] hover:bg-[var(--bc-bg-gray-hover)]"
            >
              <span>{t("高级设置")}</span>
              <img
                src={advOpen ? "/assets/automation-up-small.svg" : "/assets/automation-down-small.svg"}
                alt=""
                className="size-[16px] shrink-0"
              />
            </button>
          </div>

          {advOpen && <AdvancedSettings
            newSession={newSessionEachRun}
            onNewSessionChange={setNewSessionEachRun}
            executionTime={schedule.time}
            cycle={schedule.cycle}
            endConfig={endConfig}
            onEndConfigChange={patch => setEndConfig(current => ({ ...current, ...patch }))}
            timezone={timezone}
            onTimezoneChange={setTimezone}
            runTarget={runTarget}
            onRunTargetChange={patchRunTarget}
            conversations={conversations}
            projects={projects}
            onCreateProject={onCreateProject}
          />}
        </div>

        {/* 操作区：padding 24px, flex-end, gap 24px, 上边框 */}
        <div className="flex h-[80px] w-full items-center justify-end gap-[var(--bc-space-s6)] border-t border-[var(--bc-line-gray-light)] px-[var(--bc-space-s6)]">
          <DialogClose asChild>
            <button
              type="button"
              className="cursor-pointer rounded-[var(--bc-radius-r2)] px-[var(--bc-space-s1)] py-[calc((28px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-secondary)] hover:bg-[var(--bc-bg-gray-hover)]"
            >
              {t("取消")}
            </button>
          </DialogClose>
          <button
            type="button"
            disabled={!prompt.trim()}
            onClick={handleCreate}
            className="cursor-pointer rounded-[var(--bc-radius-r2)] bg-[var(--bc-bg-color-full-default)] px-[var(--bc-space-s4)] py-[calc((32px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-fixed-white-primary)] hover:bg-[var(--bc-bg-color-full-hover)] disabled:cursor-not-allowed disabled:bg-[var(--bc-bg-color-full-disabled)] disabled:text-[color:var(--bc-content-fixed-white-secondary)] disabled:hover:bg-[var(--bc-bg-color-full-disabled)]"
          >
            {t("创建")}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ============================================================================
// 「选择日」日历面板（Figma 组件 9849:42119 / 实例 9867:62728，见节点 9783:70498）
// 排期「每年」的月日 chip 与高级设置「指定时间」的 DatePicker 共用这一个组件。
// 面板：288 宽 / padding 16 / 区块间距 16 / r8 / 无描边 / shadow 0 0 12 rgba(0,0,0,.08)
// 头部 ‹ YYYY年MM月 ›：左右各一枚 16×16 单箭头（left-small / right-small，black .38），
//   年月文案 Medium/T3（16/24，black .88）居中占满剩余宽度，逐月翻页并跨年进位
// 分隔线 1px #F2F2F2
// 星期表头 日 一 二 三 四 五 六（周日为一周首日）：12/18 black .26，7 等分列、列间距 4
// 日期网格：每行 7 格等分、行间距 16，数字固定在 28×28 内居中（Regular/T2，14/22，black .88）
// 今天（9421:108344）：数字变 #1E63F5；选中（9421:108343）：28px 胶囊 #1E63F5 / r32 / 文字 rgba(255,255,255,.9)
// 设计稿里日期是 1~31 顺序占位，这里按真实年月排布，月初偏移与月末补位留空以保持网格对齐。
// ============================================================================

export { CreateAutomationDialog };
