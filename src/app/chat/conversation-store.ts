import { conversationReducer } from "./conversation-state.ts";
import type { ProjectItem } from "../projects/types";
import type { ConversationAction, ConversationState } from "./conversation-state.ts";

// 会话状态的唯一可信来源：dispatch 时同步跑一次 reducer，得到唯一一份新状态；
// React 侧只通过 publish 拿到同一份快照（replace），不会再次执行 updater。
// 这样 Date.now / ref 修改等不纯逻辑在一次 dispatch 里只发生一次，
// 也不会被 React 的 StrictMode、批处理或低优先级渲染重放成第二份结果。
export type ConversationStore = {
  getState: () => ConversationState;
  captureScope: (id: number) => () => boolean;
  dispatch: (action: ConversationAction) => void;
};

export function createConversationStore(
  initial: ConversationState,
  publish: (next: ConversationState) => void,
): ConversationStore {
  let current = initial;
  // 每个有异步任务的会话至多一个内存标记。换项目或删除即失效，移回同名项目也不复用。
  const scopes = new Map<number, { projectId?: number }>();
  const captureScope = (id: number) => {
    const item = current.conversations.find(entry => entry.id === id);
    if (!item) return () => false;
    const token = scopes.get(id) ?? { projectId: item.projectId };
    scopes.set(id, token);
    return () => scopes.get(id) === token;
  };
  // 重入保护：updater / publish 里再次 dispatch（原来是 React 队列会排队）。
  // 同步 store 如果直接递归执行，外层 reducer 返回后会用自己的结果覆盖内层更新，
  // 内层那次就被静默丢掉了。这里按调用顺序排队，外层算完再依次应用。
  const queue: ConversationAction[] = [];
  let draining = false;

  const drain = () => {
    if (draining) return;
    draining = true;
    try {
      while (queue.length) {
        const action = queue.shift() as ConversationAction;
        const next = conversationReducer(current, action);
        // reducer 返回同一对象 = 没有变化：既不替换快照，也不通知渲染。
        if (next === current) continue;
        if (action.type === "replace") scopes.clear();
        if (scopes.size && (action.type === "updateConversations" || action.type === "deleteConversations")) {
          const projects = new Map(next.conversations.map(item => [item.id, item.projectId]));
          for (const [id, token] of scopes) {
            if (!projects.has(id) || projects.get(id) !== token.projectId) scopes.delete(id);
          }
        }
        current = next;
        publish(next);
      }
    } catch (error) {
      // updater 抛错：这一批剩下的动作是依赖失败那次更新的嵌套写入，一起丢掉，
      // 状态停在最后一次成功应用的位置，不留半套结果。
      queue.length = 0;
      throw error;
    } finally {
      draining = false;
    }
  };

  return {
    getState: () => current,
    captureScope,
    dispatch(action) {
      queue.push(action);
      drain();
    },
  };
}

// 凭证请求可能跨越多次会话移动。只在点击发送时选定目标，不从返回时的活动页推断授权。
export function captureSendTarget(
  store: ConversationStore,
  options: { conversationId?: number; forceNewConversation?: boolean } | undefined,
  selectedProjectId: number | null,
  projects: { current: readonly ProjectItem[] },
) {
  const snapshot = store.getState();
  const forceNew = options?.forceNewConversation === true;
  const id = options?.conversationId ?? (forceNew ? null : snapshot.activeId);
  const conversation = snapshot.conversations.find(item => item.id === id);
  const stillBound = id === null ? undefined : store.captureScope(id);
  const projectId = id === null ? (forceNew ? undefined : selectedProjectId ?? undefined) : conversation?.projectId;
  const findProject = () => projects.current.find(item => item.id === projectId);
  const project = findProject();
  const current = () => (stillBound ? stillBound() : projectId === undefined || (!!project && !project.archived))
    && findProject() === project;
  return { id, conversation, projectId, project, stillBound, current };
}
