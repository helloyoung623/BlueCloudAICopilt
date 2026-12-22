import { useSyncExternalStore } from "react";
import { getDemoMode, loadJSON, saveJSON, scopedKey, subscribeDemoMode, DEMO_CONNECTOR_STATE } from "../mode-data.ts";

// 连接器状态在「输入框 + 子面板」与「连接器管理页」之间共享：
// 默认全部未连接；任一处连接/解除连接后，另一处同步反映。
// 状态按演示/真实模式分区持久化：演示模式首次进入给示例连接（飞书已连接且异常、M365 已开启、钉钉已连接未开启），
// 之后连接/断开/启停/验证都保留在各自命名空间，刷新后不串。
export type ConnectorInfo = {
  id: string;
  name: string;
  description: string;
  detail: string;
  icon: string;
  // 下拉里的图标按设计稿母组件的原始尺寸显示（Figma 10945:70418）：
  // M365 16、飞书 20、钉钉 21、企业微信 20、腾讯会议 20。
  iconSize: number;
  // 连接器管理页卡片里的图标：同一个母组件，按设计稿卡片上的实例导出
  // （Figma 10945:70419 等：32px 槽位 + 40/42px 图），按原始尺寸显示，不再二次缩放。
  cardIcon: string;
};

// 连接器清单默认排序：M365 / 飞书 / 钉钉 / 企业微信 / 腾讯会议。
// 下拉面板（已连接在前、未连接在后，组内按此顺序）与管理页卡片网格都按这个顺序渲染。
// 文案与设计稿一致。
export const CONNECTORS: ConnectorInfo[] = [
  {
    id: "m365", name: "M365",
    description: "连接 Microsoft 365 服务，包括邮件、日历和 Teams",
    detail: "轻松访问、搜索、整理并回复电子邮件，提高工作效率。",
    icon: "/assets/connector-logo-m365.svg", iconSize: 16,
    cardIcon: "/assets/connector-card-logo-m365.svg",
  },
  {
    id: "feishu", name: "飞书",
    description: "连接飞书，通过领域化 CLI 授权调用日历、云文档、多维表格、聊天等能力",
    detail: "连接飞书，通过领域化 CLI 授权调用日历、云文档、多维表格、聊天等能力。",
    icon: "/assets/connector-logo-feishu.svg", iconSize: 20,
    cardIcon: "/assets/connector-card-logo-feishu.svg",
  },
  {
    id: "dingtalk", name: "钉钉",
    description: "连接钉钉，管理日历、联系人、群聊、任务和审批等",
    detail: "连接钉钉，管理日历、联系人、群聊、任务和审批等。",
    icon: "/assets/connector-logo-dingtalk.svg", iconSize: 21,
    cardIcon: "/assets/connector-card-logo-dingtalk.svg",
  },
  {
    id: "wecom", name: "企业微信",
    description: "连接企业微信，按实际授权使用文档、日程、会议、待办、邮件、微盘和通讯录等办公能力",
    detail: "连接企业微信，按实际授权使用文档、日程、会议、待办、邮件、微盘和通讯录等办公能力。",
    icon: "/assets/connector-logo-wecom.svg", iconSize: 20,
    cardIcon: "/assets/connector-card-logo-wecom.svg",
  },
  {
    id: "tencent-meeting", name: "腾讯会议",
    description: "通过腾讯会议 CLI（tmeet）完成会议管理、录制搜索与播放地址查询、纪要/待办/逐字稿读取、分享与权限申请、元宝笔记、参会报告、会中控制、事件订阅、应用配置及问题反馈",
    detail: "通过腾讯会议 CLI（tmeet）完成会议管理、录制搜索与播放地址查询、纪要/待办/逐字稿读取、分享与权限申请、元宝笔记、参会报告、会中控制、事件订阅、应用配置及问题反馈。通讯录只用于已有会议/录制动作的身份解析，不用于通用查人。当用户提到开会/建会/改会/取消会议、找会议或录制、要纪要或逐字稿、邀请参会人、踢人/呼叫入会、查参会记录、订阅会议事件时使用。",
    icon: "/assets/connector-logo-tencent-meeting.svg", iconSize: 20,
    cardIcon: "/assets/connector-card-logo-tencent-meeting.svg",
  },
];

// M365 详情弹窗特有的服务开关列表（Figma 11047:32918）；顺序与设计稿一致。
export const M365_SERVICES = [
  { id: "teams", name: "Teams", icon: "/assets/m365-service-teams.png" },
  { id: "outlook", name: "Outlook", icon: "/assets/m365-service-outlook.png" },
  { id: "onedrive", name: "OneDrive", icon: "/assets/m365-service-onedrive.png" },
  { id: "sharepoint", name: "SharePoint", icon: "/assets/m365-service-sharepoint.png" },
] as const;

type State = { connectedIds: string[]; enabledIds: string[]; errorIds: string[] };

const STORAGE_KEY = "bluecloud.connectors";

function readState(): State {
  const persisted = loadJSON<State>(scopedKey(STORAGE_KEY));
  const demo = getDemoMode();
  if (persisted) {
    const connectedIds = persisted.connectedIds ?? [];
    // 老存档没有异常态字段：演示模式补一个示例异常（飞书）。
    // 演示模式的示例异常是展示用的 mock，不能被之前点过「验证」后的空数组盖掉：
    // 只要示例连接器仍处于已连接状态，每次读取都补回异常态，刷新后仍能看到异常样式。
    const demoErrors = demo
      ? DEMO_CONNECTOR_STATE.errorIds.filter(id => connectedIds.includes(id))
      : [];
    const errorIds = Array.from(new Set([
      ...(persisted.errorIds ?? (demo ? DEMO_CONNECTOR_STATE.errorIds : [])),
      ...demoErrors,
    ]));
    return {
      connectedIds,
      enabledIds: persisted.enabledIds ?? [],
      errorIds,
    };
  }
  // 演示模式首次进入给示例连接；真实模式保持全部未连接。
  if (getDemoMode()) {
    return {
      connectedIds: [...DEMO_CONNECTOR_STATE.connectedIds],
      enabledIds: [...DEMO_CONNECTOR_STATE.enabledIds],
      errorIds: [...DEMO_CONNECTOR_STATE.errorIds],
    };
  }
  return { connectedIds: [], enabledIds: [], errorIds: [] };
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
    errorIds: state.errorIds.filter(x => x !== id),
  };
  persist();
  emit();
}

export function disconnectConnector(id: string) {
  if (!state.connectedIds.includes(id)) return;
  state = {
    connectedIds: state.connectedIds.filter(x => x !== id),
    enabledIds: state.enabledIds.filter(x => x !== id),
    errorIds: state.errorIds.filter(x => x !== id),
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

// 连接异常：已连接但授权失效，需要「重新验证」。
export function isError(snap: State, id: string) {
  return snap.errorIds.includes(id);
}


// 默认排序：连接异常最前，其次已连接，最后未连接；组内按 CONNECTORS 默认顺序（M365/飞书/钉钉/企业微信/腾讯会议）。
export function orderedConnectors(snap: State) {
  const base = CONNECTORS.map(c => c.id);
  const rank = (id: string) => isError(snap, id) ? 0 : isConnected(snap, id) ? 1 : 2;
  return [...CONNECTORS].sort((a, b) => rank(a.id) - rank(b.id) || base.indexOf(a.id) - base.indexOf(b.id));
}
