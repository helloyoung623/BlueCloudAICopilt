import { notifyAutomationChange } from "../../automation/cloud-automation";
import { useEffect, useRef, useState } from "react";
import { toast } from "../../toast";
import { AddContentMenu } from "../add-content-menu";
import { AttachmentPicker } from "../attachment-picker";
import type { AttachmentSource } from "../attachment-picker";
import { AttachmentTray } from "../attachment-tray";
import { OperationMenu } from "../operation-menu";
import { Popover, PopoverAnchor } from "../ui/popover";
import { useDraftAttachments } from "../use-draft-attachments";
import { useDetailPanelWidth } from "../use-detail-panel-width";
import type { AutomationTask, DetailDraft, DetailTab, RunRecord, ScheduleState } from "./types";
import type { ProjectItem } from "../../projects/types";
import { DETAIL_TABS, TASK_OPERATIONS, TIMEZONES } from "./constants";
import { automationTriggered, buildDefaultEndDate, cardSubtitle, countExecutedRuns, describeSchedule, isEndTimeExpired, isOnceScheduleExpired, repeatRunCount } from "./utils";
import { useDismissOnOutside } from "./hooks";
import { AdvancedSettings, ScheduleEditor } from "./automation-controls";
import { RunRecordList } from "./automation-task-card";
import { useLocale } from "../../i18n";

export function AutomationDetailPanel({ task, onClose, onOperate, onChange, onLocateRun, canLocateRun, contentAware = false, conversations, projects, onCreateProject }: {
  task: AutomationTask;
  onClose: () => void;
  onOperate: (label: string, task: AutomationTask) => void;
  onChange: (patch: Partial<AutomationTask>) => void;
  // 运行记录右侧图钉：定位到该次执行所在的对话消息（对话已被删则由 App 层 toast 提示）
  onLocateRun?: (record: RunRecord) => void;
  canLocateRun?: (record: RunRecord) => boolean;
  // 自动化任务页传 true：并排条件按内容区实际宽度（640）判断，
  // 窗口窄时先由 App 收起左侧导航，而不是把两栏压到 320 以下；会话页保持窗口断点。
  contentAware?: boolean;
  // 高级设置「运行于 / 项目」用同一份数据源（已有任务、项目列表）
  conversations: { id: number; title: string }[];
  projects: ProjectItem[];
  onCreateProject: (project: Omit<ProjectItem, "id">) => number;
}) {
  const { t } = useLocale();
  // 已结束的任务同样可以编辑：不再按状态整栏只读。
  // 唯一仍然是只读的是「执行方式」复选框 —— 跑过的任务由 automationTriggered 锁定。
  // 统一宽度规则：会话页 / 自动化任务页同一个默认宽度、同一套拖拽范围与铺满断点
  const panelRef = useRef<HTMLElement | null>(null);
  // 与侧栏同款：hover 热区或正在拖动时显示渐变指示线（Figma 10209:42379）

  const [tab, setTab] = useState<DetailTab>("详情");
  const [advOpen, setAdvOpen] = useState(false);
  const [moreAnchor, setMoreAnchor] = useState<HTMLButtonElement | null>(null);
  useDismissOnOutside(moreAnchor, setMoreAnchor);
  // 详情栏是「草稿态」编辑：所有改动先落在本地 draft 上，点底部「保存」才写回任务；
  // 不保存直接关掉面板 → 改动丢弃（提示语与设计稿「要有保存按钮」的语义一致）。
  const draftFrom = (item: AutomationTask): DetailDraft => ({
    title: item.title,
    prompt: item.prompt,
    schedule: item.schedule,
    attachments: item.attachments ?? [],
    newSessionEachRun: item.newSessionEachRun ?? false,
    targetConversationId: item.targetConversationId,
    targetTaskName: item.targetTaskName ?? "",
    projectId: item.projectId ?? null,
    timezone: item.timezone ?? TIMEZONES[0],
    repeatRunBase: item.repeatRunBase,
    endConfig: item.endConfig ?? {
      mode: "永不",
      date: buildDefaultEndDate(),
      time: item.schedule.time,
      repeatTimes: 10,
    },
  });
  const saveSignature = (item: DetailDraft) => JSON.stringify({
    title: item.title,
    prompt: item.prompt,
    schedule: item.schedule,
    attachments: (item.attachments ?? []).map(attachment => attachment.id),
    newSessionEachRun: item.newSessionEachRun ?? false,
    targetConversationId: item.targetConversationId ?? null,
    targetTaskName: item.targetTaskName ?? "",
    projectId: item.projectId ?? null,
    timezone: item.timezone,
    endConfig: item.endConfig,
    repeatRunBase: item.repeatRunBase,
  });
  // 影响任务状态的配置：排期（当）、结束时间（高级设置）、时区。
  // 已结束的任务只改这几项中的任意一项，保存后要按新配置重新激活成「已启用」；
  // 只改名称 / 指令 / 附件 / 落点不切状态。
  const statusSignature = (item: Pick<DetailDraft, "schedule" | "endConfig" | "timezone">) => JSON.stringify({
    schedule: item.schedule,
    endConfig: item.endConfig,
    timezone: item.timezone,
  });
  const [draft, setDraft] = useState<DetailDraft>(() => draftFrom(task));
  const [savedSignature, setSavedSignature] = useState(() => saveSignature(draftFrom(task)));
  const [savedStatusSignature, setSavedStatusSignature] = useState(() => statusSignature(draftFrom(task)));
  // 切换任务时草稿与基线一起换成新任务的内容，免得上一个任务的改动把按钮点亮
  useEffect(() => {
    const next = draftFrom(task);
    setDraft(next);
    setSavedSignature(saveSignature(next));
    setSavedStatusSignature(statusSignature(next));
    setScheduleEdited(false);
    setEndTimeEdited(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.id]);
  const patchDraft = (patch: Partial<DetailDraft>) => setDraft(current => ({ ...current, ...patch }));
  const signature = saveSignature(draft);
  const dirty = signature !== savedSignature;
  const { overlay, page, pageStyle, dragging, folded, hovering, style: panelStyle, handleProps } = useDetailPanelWidth(panelRef, { contentAware, onFoldClose: dirty ? undefined : onClose, scopeKey: task.id });
  // 过期校验：进详情不主动报错（用户可能只是打开看看）；只有改动过对应字段才校验——
  // 改「当」排期既校验仅一次时间，也校验「结束时间」（改成非仅一次后结束时间展示出来，旧值可能已过期）；
  // 改「结束时间」校验指定时间；改名称 / 指令 / 其他字段不触发。
  // 校验实时生效：改出过期值立刻出红字，改到未来红字消失；保存时仍拦下非法值不写回。
  const [scheduleEdited, setScheduleEdited] = useState(false);
  const [endTimeEdited, setEndTimeEdited] = useState(false);
  const endConfig = draft.endConfig ?? {
    mode: "永不" as const,
    date: buildDefaultEndDate(),
    time: draft.schedule.time,
    repeatTimes: 10,
  };
  // 「重复 N 次后结束」的运行进度：用草稿的结束方式 + 基线实时算，切换模式时基线跟着草稿走
  const repeatRuns = repeatRunCount(draft.endConfig, draft.repeatRunBase, task.records);
  // 「仅一次」时高级设置里的结束时间是隐藏的旧值，不参与校验
  const onceExpired = isOnceScheduleExpired(draft.schedule);
  const endExpired = draft.schedule.cycle !== "仅一次" && isEndTimeExpired(endConfig);
  const scheduleExpired = scheduleEdited && onceExpired;
  const endTimeExpired = (endTimeEdited || scheduleEdited) && endExpired;
  const handleSave = () => {
    if (scheduleExpired || endTimeExpired) return;
    const reactivate = task.status === "已结束" && statusSignature(draft) !== savedStatusSignature;
    // 一次性把整份草稿写回任务（App 层合并到任务列表，列表卡片标题等同步更新）
    onChange({
      title: draft.title,
      prompt: draft.prompt,
      schedule: draft.schedule,
      attachments: draft.attachments,
      newSessionEachRun: draft.newSessionEachRun,
      targetConversationId: draft.targetConversationId,
      targetTaskName: draft.targetTaskName,
      projectId: draft.projectId,
      timezone: draft.timezone,
      endConfig,
      repeatRunBase: draft.repeatRunBase,
      ...(reactivate ? { status: "已启用" as const } : {}),
    });
    setSavedSignature(signature);
    setSavedStatusSignature(statusSignature(draft));
    notifyAutomationChange(t("保存成功"), { id: "automation-task-save" });
    // 保存后收起详情栏（任务页收起右侧详情、会话页收起固定侧栏），
    // toast 是全局的，收起面板不影响提示
    onClose();
  };

  // 「就」里的 + 与输入框 / 新建弹窗同一套：菜单 → 文件选择或云盘面板 → 附件卡片，
  // 附件先挂在草稿上，保存后才落到任务（task.attachments）。
  const [attachmentSource, setAttachmentSource] = useState<AttachmentSource | null>(null);
  const { attachments, addFiles, removeAttachment, resetAttachments } = useDraftAttachments({
    initial: task.attachments,
    onChange: next => setDraft(current => ({ ...current, attachments: next })),
  });
  useEffect(() => {
    setAttachmentSource(null);
    resetAttachments(task.attachments ?? []);
  }, [task.id, resetAttachments]);

  const label = "font-['TCloudNumber'] text-[length:var(--bc-font-size-number-s2)] font-normal leading-[var(--bc-line-height-number-h2)] text-[color:var(--bc-content-primary)]";

  // 会话页与自动化任务页共用一套尺寸规则（见 use-detail-panel-width）：
  // 默认 = 内容区 50%（夹 320~720），可拖左边缘手动改宽；
  // 内容区不足 640 时不再浮在内容上，而是铺满内容区当整页详情（Figma 10038:61162），
  // 顶部左箭头返回上一级。
  return (
    <aside
      ref={panelRef}
      aria-label={t("自动化任务详情")}
      aria-hidden={folded || undefined}
      data-resizing={dragging ? "true" : undefined}
      data-automation-dirty={dirty ? "true" : undefined}
      style={folded ? panelStyle : page ? pageStyle : panelStyle}
      className={`flex shrink-0 flex-col gap-[var(--bc-space-s3)] bg-white data-[resizing=true]:select-none ${page
        ? "z-40"
        : overlay
          ? "absolute inset-y-0 right-0 z-20 w-[320px] border-l border-[var(--bc-line-gray-light)] shadow-[-8px_0_24px_rgba(0,0,0,0.08)]"
          : "relative border-l border-[var(--bc-line-gray-light)]"}`}
    >
      {/* 拖拽手柄：hover / 拖动时显示渐变指示线，贴左边缘；与侧栏右边缘那条完全同款
          （Figma 10209:42379。铺满/浮层态没有可拖空间，不渲染手柄） */}
      {((!overlay && !page) || dragging) && (
        <div
          {...handleProps}
          className="absolute inset-y-0 left-[-3px] z-30 w-[6px] cursor-col-resize touch-none focus-visible:outline-2 focus-visible:outline-[var(--bc-line-color-default)]"
        >
          {/* 手柄左边缘在面板外侧 3px，left-[3px] 才落在面板那条 1px 边框上：
              蓝线压住边框，避免「2px 蓝 + 1px 灰」并排看着像 3px（与侧栏同款处理） */}
          <span
            aria-hidden
            className="resize-indicator left-[3px]"
            style={{ opacity: dragging || hovering ? 1 : 0 }}
          />
        </div>
      )}
      {/* header：标题 + 暂停/运行中 + 更多 + 关闭（Figma 9937:57105）
          48 高、左 16 / 右 8 内边距；图标按钮统一 32×32、图标 20×20、按钮间距 8px，
          标题占满剩余宽度靠右排按钮。< 640 铺满态换成「左箭头返回 + 标题 + 暂停 + 更多」
          （Figma 10038:61163），返回箭头等价于关闭：回到任务列表 */}
      <header className="flex h-[48px] shrink-0 items-center gap-[var(--bc-space-s2)] border-b border-[var(--bc-line-gray-light)] py-[var(--bc-space-s2)] pl-[var(--bc-space-s4)] pr-[var(--bc-space-s2)]">
        {page && (
          <button
            type="button"
            aria-label={t("返回任务列表")}
            title={t("返回")}
            onClick={onClose}
            className="flex size-[32px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] hover:bg-[var(--bc-bg-gray-hover)]"
          >
            <img src="/assets/automation-back-left.svg" alt="" className="size-[20px]" />
          </button>
        )}
        <span className="min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] font-medium leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">
          {t("自动化任务")}
        </span>
        {/* 已结束的任务保留「更多」入口（编辑 / 立即执行 / 执行记录 / 删除），只是不给暂停 / 启用 */}
        {task.status !== "已结束" && (
          <button
            type="button"
            aria-label={t(task.status === "已暂停" ? "启用任务" : "暂停任务")}
            title={t(task.status === "已暂停" ? "启用" : "暂停")}
            onClick={() => onOperate(task.status === "已暂停" ? "启用" : "暂停", task)}
            className="flex size-[32px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] hover:bg-[var(--bc-bg-gray-hover)]"
          >
            <img
              src={task.status === "已暂停" ? "/assets/automation-start.svg" : "/assets/automation-pause.svg"}
              alt=""
              className="size-[20px]"
            />
          </button>
        )}
        <button
          type="button"
          aria-label={t("更多操作")}
          title={t("更多")}
          onClick={event => { const trigger = event.currentTarget; setMoreAnchor(current => current ? null : trigger); }}
          className="flex size-[32px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] hover:bg-[var(--bc-bg-gray-hover)]"
        >
          <img src="/assets/automation-more.svg" alt="" className="size-[20px]" />
        </button>
        {!page && (
          <button
            type="button"
            aria-label={t("关闭详情")}
            title={t("关闭")}
            onClick={onClose}
            className="flex size-[32px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] hover:bg-[var(--bc-bg-gray-hover)]"
          >
            {/* 关闭图标用 0.88 的深色版：与左侧「暂停 / 更多」两个 20px 0.88 图标同色，
                公共的 f802d.svg 是 0.6，只适合弹窗标题栏 */}
            <img src="/assets/automation-close.svg" alt="" className="size-[20px]" />
          </button>
        )}

        {moreAnchor && (
          <OperationMenu
            anchor={moreAnchor}
            gap={8}
            align="end"
            className="flex w-[192px] flex-col rounded-[var(--bc-radius-r4)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] px-[var(--bc-space-s2)] py-[var(--bc-space-s1)] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
            onClick={event => event.stopPropagation()}
            onPointerDown={event => event.stopPropagation()}
          >
            <div className="flex flex-col gap-[var(--bc-space-none)] py-[var(--bc-space-s1)]">
              {TASK_OPERATIONS.map(operation => (
                <button
                  key={operation.label}
                  type="button"
                  onClick={() => { setMoreAnchor(null); onOperate(operation.label, task); }}
                  className="flex h-[40px] shrink-0 cursor-pointer items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] text-left text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)]"
                >
                  <img src={`/assets/${operation.icon}`} alt="" className="size-[16px] shrink-0" />
                  <span className="whitespace-nowrap">{t(operation.label)}</span>
                </button>
              ))}
            </div>
          </OperationMenu>
        )}
      </header>

      {/* 内容区（Figma 9908:45459）：左右 4px，Tab 与下方内容间距 12（= 侧栏 gap 12）；
          详情 Tab 内部的各区块之间仍保持 24，由内层容器控制。
          铺满态按 640 稿（Figma 10038:61168）把 Tab 与下方内容的间距放大到 24 */}
      <div className={`flex min-h-0 flex-1 flex-col overflow-y-auto px-[var(--bc-space-s1)] pb-[var(--bc-space-s6)] [scrollbar-width:thin] [&::-webkit-scrollbar-thumb]:rounded-[var(--bc-radius-full)] [&::-webkit-scrollbar-thumb]:bg-[rgba(0,0,0,0.2)] [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar]:w-[8px] ${page ? "gap-[var(--bc-space-s6)]" : "gap-[var(--bc-space-s3)]"}`}>
        {/* 详情 / 执行记录（Figma 9904:43410 Tag-2 Size=M） */}
        <div className="flex shrink-0 items-center gap-[var(--bc-space-s4)] px-[var(--bc-space-s3)]">
          {DETAIL_TABS.map(item => (
            <button
              key={item}
              type="button"
              onClick={() => setTab(item)}
              aria-pressed={tab === item}
              className={`flex h-[32px] shrink-0 cursor-pointer items-center gap-[10px] rounded-[var(--bc-radius-r2)] px-[var(--bc-space-s2)]  text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] ${tab === item ? "bg-[var(--bc-bg-gray-selected)] text-[color:var(--bc-content-primary)]" : "bg-transparent text-[color:var(--bc-content-secondary)] hover:bg-[var(--bc-bg-gray-hover)]"}`}
            >
              {t(item)}
            </button>
          ))}
        </div>

        {tab === "执行记录" ? (
          task.records?.length ? (
            <RunRecordList records={task.records} onLocate={onLocateRun} canLocate={canLocateRun} />
          ) : (
            <div className="flex flex-1 flex-col items-center pt-[var(--bc-space-s9)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-tertiary)]">
              {t("暂无执行记录")}
            </div>
          )
        ) : (
          <div className="flex flex-col gap-[var(--bc-space-s6)]">
            {/* 自动化任务名称（Figma 9899:37780 FormCell）：32 高描边框 + 右下字数 2/30 */}
            <div className="flex flex-col gap-[var(--bc-space-s2)]">
              <div className="flex items-center gap-[var(--bc-space-s2)] pl-[var(--bc-space-s3)]">
                <span className=" text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">
                  {t("自动化任务名称")}
                </span>
              </div>
              <div className="px-[var(--bc-space-s3)]">
                <div className="flex h-[32px] items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] border border-[var(--bc-line-gray-default)] px-[var(--bc-space-s2)] focus-within:border-[var(--bc-line-color-default)]">
                  <input
                    value={draft.title}
                    maxLength={30}
                    onChange={event => patchDraft({ title: event.target.value })}
                    placeholder={t("名称")}
                    aria-label={t("自动化任务名称")}
                    className="min-w-0 flex-1 bg-transparent text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] outline-none placeholder:text-[color:var(--bc-content-tertiary)]"
                  />
                  <span className="shrink-0 text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-tertiary)]">
                    {draft.title.length}/30
                  </span>
                </div>
              </div>
            </div>

            {/* 当：条件 chip 组（窄栏里自然折行，与设计稿两行一致） */}
            <div className="flex flex-col gap-[var(--bc-space-s3)] px-[var(--bc-space-s3)]">
              <span className={label}>{t("当")}</span>
              <div className="flex flex-wrap items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] border border-[var(--bc-line-gray-default)] bg-white px-[var(--bc-space-s3)] py-[var(--bc-space-s2)]">
                <img src="/assets/automation-time-range.svg" alt="" className="size-[16px] shrink-0" />
                <ScheduleEditor
                  schedule={draft.schedule}
                  onChange={patch => {
                    setScheduleEdited(true);
                    patchDraft({ schedule: { ...draft.schedule, ...patch } });
                  }}
                />
              </div>
              {/* 仅一次时间已过：改动排期后实时校验展示，设计稿 10715-60736 —— #FC5926 12/20px */}
              {scheduleExpired && (
                <span className="text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] tracking-[0.001em] text-[color:var(--bc-functional-error-default)]">
                  {t("时间已过，请选择一个未来的时间")}
                </span>
              )}
            </div>

            {/* 就：Chat Input（Figma 9897:37323） */}
            <div className="flex flex-col gap-[var(--bc-space-s3)] px-[var(--bc-space-s3)]">
              <span className={label}>{t("就")}</span>
              <Popover open={attachmentSource !== null} onOpenChange={next => { if (!next) setAttachmentSource(null); }}>
                <PopoverAnchor asChild>
                  <div className="flex w-full flex-col overflow-hidden rounded-[var(--bc-radius-r3)] border border-[var(--bc-line-gray-default)] bg-white focus-within:border-[var(--bc-line-color-default)]">
                    <div className="flex max-h-[132px] min-h-0 flex-col gap-[var(--bc-space-s2)] overflow-y-auto px-[var(--bc-space-s3)] pb-[var(--bc-space-s3)] pt-[var(--bc-space-s3)]">
                      <AttachmentTray attachments={attachments} onRemove={removeAttachment} />
                      <textarea
                        rows={1}
                        value={draft.prompt}
                        onChange={event => patchDraft({ prompt: event.target.value })}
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

            {/* 高级设置（折叠）。与弹窗同一套几何：AdvancedSettings 内部各区块自带 px-[var(--bc-space-s3)]，
                所以本容器不再加左右内边距，否则会与上面的「当/就」标签和标题文字错开；
                标题按钮用 ml-[var(--bc-space-s2)] + px-[var(--bc-space-s1)] 让文字落在 12px 处，与下方「结束时间/执行方式/时区」同一左线。 */}
            <div className="flex flex-col gap-[var(--bc-space-s6)]">
              <button
                type="button"
                aria-expanded={advOpen}
                onClick={() => setAdvOpen(current => !current)}
                className="ml-[var(--bc-space-s2)] flex w-fit cursor-pointer items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r2)] px-[var(--bc-space-s1)] py-[calc((28px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-secondary)] hover:bg-[var(--bc-bg-gray-hover)]"
              >
                <span>{t("高级设置")}</span>
                <img
                  src={advOpen ? "/assets/automation-up-small.svg" : "/assets/automation-down-small.svg"}
                  alt=""
                  className="size-[16px] shrink-0"
                />
              </button>
              {/* 执行方式回写任务：勾选状态存在 task.newSessionEachRun 上。
                  任务触发过（有真实执行记录）之后执行方式定格，复选框只读。 */}
              {advOpen && (
                <AdvancedSettings
                  newSession={draft.newSessionEachRun ?? false}
                  onNewSessionChange={value => patchDraft({ newSessionEachRun: value })}
                  newSessionLocked={automationTriggered(task)}
                  executionTime={draft.schedule.time}
                  cycle={draft.schedule.cycle}
                  endConfig={endConfig}
                  onEndConfigChange={patch => {
                    setEndTimeEdited(true);
                    const nextEnd = { ...endConfig, ...patch };
                    // 切进「重复」时把当时已有的执行次数记为基线：从永不 / 指定时间改过来后从 0/10 重新计；
                    // 切出重复则丢掉基线，下次再切进去重新归零。
                    if (nextEnd.mode === "重复" && endConfig.mode !== "重复") {
                      patchDraft({ endConfig: nextEnd, repeatRunBase: countExecutedRuns(task.records) });
                    } else if (nextEnd.mode !== "重复" && endConfig.mode === "重复") {
                      patchDraft({ endConfig: nextEnd, repeatRunBase: undefined });
                    } else {
                      patchDraft({ endConfig: nextEnd });
                    }
                  }}
                  timezone={draft.timezone}
                  onTimezoneChange={value => patchDraft({ timezone: value })}
                  endTimeExpired={endTimeExpired}
                  repeatRuns={draft.endConfig?.mode === "重复" ? repeatRuns : undefined}
                  runTarget={{
                    conversationId: draft.targetConversationId ?? "source",
                    taskName: draft.targetTaskName ?? "",
                    projectId: draft.projectId ?? null,
                  }}
                  onRunTargetChange={patch => {
                    if ("conversationId" in patch) {
                      patchDraft({ targetConversationId: patch.conversationId === "source" ? undefined : patch.conversationId });
                    }
                    if ("taskName" in patch) patchDraft({ targetTaskName: patch.taskName });
                    if ("projectId" in patch) patchDraft({ projectId: patch.projectId });
                  }}
                  conversations={conversations}
                  projects={projects}
                  onCreateProject={onCreateProject}
                />
              )}
            </div>
          </div>
        )}
      </div>

      {/* 底部按钮条（Figma 9925:54837）：内边距 16、右对齐、gap 24；
          保存按钮 32 高 r4，无改动时禁用 #99C3FF + 55% 白字，改过变 #1E63F5 可点；
          点保存才把草稿写回任务，成功后 toast「保存成功」 */}
      <div className="flex shrink-0 items-center justify-end gap-[var(--bc-space-s6)] p-[var(--bc-space-s4)]">
        <button
          type="button"
          disabled={!dirty}
          onClick={handleSave}
          className="cursor-pointer rounded-[var(--bc-radius-r2)] bg-[var(--bc-bg-color-full-default)] px-[var(--bc-space-s4)] py-[calc((32px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-fixed-white-primary)] transition-colors hover:bg-[var(--bc-bg-color-full-hover)] disabled:cursor-not-allowed disabled:bg-[var(--bc-bg-color-full-disabled)] disabled:text-[color:var(--bc-content-fixed-white-secondary)] disabled:hover:bg-[var(--bc-bg-color-full-disabled)]"
        >
          {t("保存")}
        </button>
      </div>
    </aside>
  );
}

// ============================================================================
// 自动化任务列表页（Figma 9665:49113）
// ============================================================================

