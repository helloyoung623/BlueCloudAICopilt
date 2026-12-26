import { cloudProjectsPending, flushCloudProjects } from "./projects/cloud-projects";
import { cloudAutomationPending, flushCloudAutomation, queueCloudAutomation } from "./automation/cloud-automation";
import { cloudConversationAccount, cloudHistoryPending, flushCloudHistory, queueCloudHistory } from "./chat/cloud-conversations";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { ConversationStore } from "./chat/conversation-store";
import { isListUnreadable, saveJSON, scopedKeyFor } from "./mode-data";
import { APP_AUTOMATION_KEY, APP_CONVERSATIONS_KEY, APP_PROJECTS_KEY, sanitizeConversationsForPersist, type ModeSnapshot } from "./mode-snapshot";
import { toast } from "./toast";

type Section = keyof ModeSnapshot;
const keys = { conversations: APP_CONVERSATIONS_KEY, projects: APP_PROJECTS_KEY, automationTasks: APP_AUTOMATION_KEY };
const labels = { conversations: "会话", projects: "项目", automationTasks: "自动化任务" };
type Options = ModeSnapshot & {
  demo: boolean;
  conversationStore: ConversationStore;
  persistProjects: (demo: boolean, list: ModeSnapshot["projects"]) => boolean;
};

// 每次只处理变更的分区。切模式后仍保留真实模式的失败快照，重试时绝不读演示数据。
export function useAppPersistence({ demo, conversations, projects, automationTasks, conversationStore, persistProjects }: Options) {
  const active = useRef<boolean | null>(null);
  // Once a Google account opens this App instance, logout/account changes must never
  // fall back to writing its conversation history to an unscoped browser key.
  const cloudReal = useRef(Boolean(cloudConversationAccount()));
  const latest = useRef<ModeSnapshot | null>(null);
  const real = useRef<ModeSnapshot | null>(null);
  const failed = useRef(new Set<Section>());
  const timer = useRef<number | undefined>(undefined);
  const pending = useRef(false);

  useEffect(() => {
    if (demo || !Object.entries(keys).some(([section, key]) => !cloudConversationAccount() && isListUnreadable(key))) return;
    // 首次读取发生在 layout effect，等全局 Toaster 订阅完成再告知用户。
    const notice = window.setTimeout(() => {
      if (!failed.current.size) {
        toast.error("部分本地数据无法读取，已保护原记录。请检查浏览器存储后重新打开页面。", { duration: Infinity });
      }
    }, 0);
    return () => window.clearTimeout(notice);
  }, [demo]);

  const write = useCallback((mode: boolean, section: Section, snapshot: ModeSnapshot) => {
    switch (section) {
      case "conversations":
        return saveJSON(scopedKeyFor(mode, APP_CONVERSATIONS_KEY), sanitizeConversationsForPersist(snapshot.conversations));
      case "automationTasks":
        return saveJSON(scopedKeyFor(mode, APP_AUTOMATION_KEY), snapshot.automationTasks);
      case "projects":
        return persistProjects(mode, snapshot.projects);
    }
  }, [persistProjects]);

  const notify = useCallback(function showFailure() {
    const names = Array.from(failed.current, key => labels[key]).join("、");
    const blocked = Array.from(failed.current).some(section => isListUnreadable(keys[section]));
    if (blocked) {
      toast.error(`${names}数据无法读取，已保护原记录。新更改未保存，请先复制重要内容。`, { duration: Infinity });
      return;
    }
    toast.error(`${names}数据保存失败：浏览器存储空间不足或不可用，刷新可能丢失更改`, {
      duration: Infinity,
      action: {
        label: "重试保存",
        onClick: event => {
          // Sonner 默认会在回调之后关闭同 id 的新提示。
          event.preventDefault();
          if (!real.current) return;
          for (const section of failed.current) {
            if (write(false, section, real.current)) failed.current.delete(section);
          }
          if (failed.current.size) showFailure();
          else toast.success("已重新保存");
        },
      },
    });
  }, [write]);

  const save = useCallback((mode: boolean, section: Section, snapshot: ModeSnapshot) => {
    if (!mode) real.current = snapshot;
    if (!mode && section === "conversations" && cloudReal.current) {
      queueCloudHistory(sanitizeConversationsForPersist(snapshot.conversations));
      return;
    }
    if (!mode && section === "automationTasks" && cloudReal.current) {
      queueCloudAutomation(snapshot.automationTasks);
      return;
    }
    if (write(mode, section, snapshot)) {
      if (!mode && failed.current.delete(section)) {
        if (failed.current.size) notify();
        else toast.success("已重新保存");
      }
    } else if (!mode) {
      failed.current.add(section);
      notify();
    }
  }, [notify, write]);

  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    const snapshot = latest.current;
    if (!snapshot || active.current === null) return;
    // 同步 store 可能比 React 刚提交的画面领先一步。
    const history = conversationStore.getState().conversations;
    if (pending.current || history !== snapshot.conversations) {
      pending.current = false;
      snapshot.conversations = history;
      save(active.current, "conversations", snapshot);
    }
  }, [conversationStore, save]);

  const activate = useCallback((mode: boolean, snapshot: ModeSnapshot) => {
    active.current = mode;
    latest.current = { ...snapshot };
  }, []);

  const saveBeforeSwitch = useCallback((mode: boolean, snapshot: ModeSnapshot) => {
    flush();
    if (snapshot.projects !== latest.current?.projects) save(mode, "projects", snapshot);
    if (snapshot.automationTasks !== latest.current?.automationTasks) save(mode, "automationTasks", snapshot);
  }, [flush, save]);

  useLayoutEffect(() => {
    const previous = latest.current;
    // 首次挂载和切模式的过渡帧仍携带旧画面，不能回写到刚加载的命名空间。
    if (!previous || active.current !== demo || conversations !== conversationStore.getState().conversations) return;
    const snapshot = { conversations, projects, automationTasks };
    latest.current = snapshot;
    if (!demo) real.current = snapshot;
    if (projects !== previous.projects) save(demo, "projects", snapshot);
    if (automationTasks !== previous.automationTasks) save(demo, "automationTasks", snapshot);
    if (conversations === previous.conversations) return;
    pending.current = true;
    // 仅连续生成中的正文合并写入。新增、删除、完成及普通编辑立即保存。
    const streaming = conversations.length === previous.conversations.length && conversations.every((item, i) => {
      const prior = previous.conversations[i];
      if (item === prior) return true;
      const last = item.messages[item.messages.length - 1];
      return item.id === prior.id && last?.streaming && !last.bodyDone;
    });
    if (!streaming) flush();
    else timer.current ??= window.setTimeout(flush, 250);
  }, [demo, conversations, projects, automationTasks, conversationStore, flush, save]);

  useLayoutEffect(() => {
    const hide = () => { if (document.visibilityState === "hidden") { flush(); void flushCloudHistory(); void flushCloudAutomation(); void flushCloudProjects(); } };
    const beforeUnload = (event: BeforeUnloadEvent) => {
      flush();
      if (cloudHistoryPending() || cloudAutomationPending() || cloudProjectsPending()) {
        void flushCloudHistory(); void flushCloudAutomation(); void flushCloudProjects();
        event.preventDefault();
        event.returnValue = true;
      }
      if (!failed.current.size) return;
      notify();
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("bluecloud:flush-conversations", flush);
    window.addEventListener("beforeunload", beforeUnload);
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.clearTimeout(timer.current);
      window.removeEventListener("bluecloud:flush-conversations", flush);
      window.removeEventListener("beforeunload", beforeUnload);
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [flush, notify]);

  const hasUnsaved = useCallback(() => pending.current || failed.current.size > 0 || cloudHistoryPending() || cloudAutomationPending() || cloudProjectsPending(), []);
  return { activate, saveBeforeSwitch, flush, hasUnsaved };
}
