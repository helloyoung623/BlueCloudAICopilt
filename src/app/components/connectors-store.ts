import { useSyncExternalStore } from "react";
import { getDemoMode, loadJSON, saveJSON, scopedKey, subscribeDemoMode, DEMO_CONNECTOR_STATE } from "../mode-data.ts";

// 连接器状态在「输入框 + 子面板」与「连接器管理页」之间共享：
// 默认全部未连接；任一处连接/解除连接后，另一处同步反映。
// 状态按演示/真实模式分区持久化：演示模式首次进入给示例连接（M365、飞书已开启，钉钉已连接未开启），
// 之后连接/断开/启停都保留在各自命名空间，刷新后不串。
export type ConnectorInfo = {
  id: string;
  name: string;
  description: string;
  detail: string;
  icon: string;
  // 图标按设计稿母组件的原始尺寸显示（Figma 10945:70418）：
  // M365 16、飞书 20、钉钉 21、企业微信 20、腾讯会议 20。
  iconSize: number;
};

// 连接器清单按设计稿（Figma 10929:65211 下拉菜单）来：M365 / 飞书 / 钉钉 / 企业微信 / 腾讯会议，
// 每项用设计稿的 logo 母组件（Figma 10945:70418）导出到 public/assets/connector-logo-*.svg。
export const CONNECTORS: ConnectorInfo[] = [
  {
    id: "m365", name: "M365", description: "连接 Microsoft 365 邮件与文件",
    detail: "轻松访问、搜索并整理 Microsoft 365 中的邮件与文件，提高工作效率。",
    icon: "/assets/connector-logo-m365.svg", iconSize: 16,
  },
  {
    id: "feishu", name: "飞书", description: "连接飞书消息与云文档",
    detail: "轻松访问、搜索并整理飞书中的消息与云文档，提高工作效率。",
    icon: "/assets/connector-logo-feishu.svg", iconSize: 20,
  },
  {
    id: "dingtalk", name: "钉钉", description: "连接钉钉消息与待办",
    detail: "轻松访问、搜索并整理钉钉中的消息与待办，提高工作效率。",
    icon: "/assets/connector-logo-dingtalk.svg", iconSize: 21,
  },
  {
    id: "wecom", name: "企业微信", description: "连接企业微信消息与文档",
    detail: "轻松访问、搜索并整理企业微信中的消息与文档，提高工作效率。",
    icon: "/assets/connector-logo-wecom.svg", iconSize: 20,
  },
  {
    id: "tencent-meeting", name: "腾讯会议", description: "连接腾讯会议录制与纪要",
    detail: "轻松访问腾讯会议的录制与会议纪要，提高工作效率。",
    icon: "/assets/connector-logo-tencent-meeting.svg", iconSize: 20,
  },
];

type State = { connectedIds: string[]; enabledIds: string[] };

const STORAGE_KEY = "bluecloud.connectors";

function readState(): State {
  const persisted = loadJSON<State>(scopedKey(STORAGE_KEY));
  if (persisted) return persisted;
  // 演示模式首次进入给示例连接；真实模式保持全部未连接。
  if (getDemoMode()) {
    return {
      connectedIds: [...DEMO_CONNECTOR_STATE.connectedIds],
      enabledIds: [...DEMO_CONNECTOR_STATE.enabledIds],
    };
  }
  return { connectedIds: [], enabledIds: [] };
}

function persist() {
  saveJSON(scopedKey(STORAGE_KEY), state);
}

let state: State = readState();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(listener => listener());

// 切换模式时重读当前命名空间（真实→空，演示→示例或上次保存的结果）。
subscribeDemoMode(() => {
  state = readState();
  emit();
});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function getSnapshot() { return state; }

export function useConnectorState() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function reorder(ids: string[], connected: boolean) {
  // 已连接排前面、未连接排后面，组内保持 CONNECTORS 的顺序
  return CONNECTORS.map(c => c.id).filter(id => state.connectedIds.includes(id) === connected);
}

export function connectConnector(id: string) {
  if (state.connectedIds.includes(id)) return;
  state = {
    connectedIds: [...state.connectedIds, id],
    enabledIds: [...state.enabledIds, id],
  };
  persist();
  emit();
}

export function disconnectConnector(id: string) {
  if (!state.connectedIds.includes(id)) return;
  state = {
    connectedIds: state.connectedIds.filter(x => x !== id),
    enabledIds: state.enabledIds.filter(x => x !== id),
  };
  persist();
  emit();
}

export function toggleConnectorEnabled(id: string) {
  state = {
    ...state,
    enabledIds: state.enabledIds.includes(id)
      ? state.enabledIds.filter(x => x !== id)
      : [...state.enabledIds, id],
  };
  persist();
  emit();
}

export function isConnected(snap: State, id: string) {
  return snap.connectedIds.includes(id);
}

export function isEnabled(snap: State, id: string) {
  return snap.enabledIds.includes(id);
}

export function orderedConnected(snap: State) {
  return CONNECTORS.filter(c => snap.connectedIds.includes(c.id));
}

export function orderedAvailable(snap: State) {
  return CONNECTORS.filter(c => !snap.connectedIds.includes(c.id));
}
