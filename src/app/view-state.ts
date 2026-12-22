// 页面级状态：这五个页面开关在 App 里始终互斥，合并成一个 activeView。
// 会话页用 "chat" 表示（五个开关全 false），避免再留一个冗余布尔。
// 注意：资料库是「打开过就不再卸载」的粘性挂载状态（libraryEverOpened），
// 与 activeView 不是同一件事，仍留在 App 组件里。
export type AppView = "chat" | "projects" | "automation" | "archive" | "extensions" | "library";

export type AppViewAction =
  | { type: "open"; view: Exclude<AppView, "chat"> }
  | { type: "chat" }
  // 从归档页里选中任务/项目时，原有行为是「归档页继续打开、目标会话在后台激活」，
  // 不能在这里一并关掉归档；其它页面选中会话则回到聊天页。
  | { type: "chatKeepArchive" };

export function appViewReducer(current: AppView, action: AppViewAction): AppView {
  switch (action.type) {
    case "open":
      return action.view;
    case "chat":
      return "chat";
    case "chatKeepArchive":
      return current === "archive" ? "archive" : "chat";
  }
}

export type ViewFlags = {
  projectListOpen: boolean;
  automationOpen: boolean;
  archiveOpen: boolean;
  extensionsOpen: boolean;
  libraryOpen: boolean;
};

// 兼容现有的 SidebarHost / 渲染分支接口：它们读布尔值，不直接读 activeView。
export function getViewFlags(view: AppView): ViewFlags {
  return {
    projectListOpen: view === "projects",
    automationOpen: view === "automation",
    archiveOpen: view === "archive",
    extensionsOpen: view === "extensions",
    libraryOpen: view === "library",
  };
}
