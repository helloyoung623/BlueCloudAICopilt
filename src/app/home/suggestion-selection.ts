import { catalog, type Suggestion, type SuggestMode } from "./suggestion-catalog.ts";

// 独立于候选池的安全兜底：即使某个主题缺失或全部被过滤，仍返回当前场景
// 三条可直接开始的双语任务。只在异常时使用，正常轮换不受影响。
function safeGroup(items: Suggestion[]) {
  return Object.freeze(items.map(item => Object.freeze(item)));
}

const fallback: Readonly<Record<SuggestMode, readonly Suggestion[]>> = Object.freeze({
  default: safeGroup([
    { id: "safe-default-plan", topic: "计划", zh: "列一份项目启动检查清单", en: "Make a project kickoff checklist" },
    { id: "safe-default-document", topic: "文档", zh: "写一份项目周报模板", en: "Draft a project update template" },
    { id: "safe-default-process", topic: "流程", zh: "设计团队交接流程", en: "Design a team handoff process" },
  ]),
  ppt: safeGroup([
    { id: "safe-ppt-report", topic: "汇报", zh: "制作项目汇报 PPT 模板", en: "Create a project update deck" },
    { id: "safe-ppt-intro", topic: "产品", zh: "制作产品介绍 PPT 模板", en: "Create a product overview deck" },
    { id: "safe-ppt-training", topic: "培训", zh: "制作团队培训 PPT 模板", en: "Create a team training deck" },
  ]),
  workbench: safeGroup([
    { id: "safe-workbench-project", topic: "项目", zh: "搭建项目进度概览工作台模板", en: "Build a project overview dashboard" },
    { id: "safe-workbench-data", topic: "数据", zh: "创建销售趋势示例仪表盘", en: "Build a sample sales dashboard" },
    { id: "safe-workbench-team", topic: "团队", zh: "搭建团队任务概览看板模板", en: "Build a team task overview dashboard" },
  ]),
});

type SuggestionSource = Readonly<Record<SuggestMode, readonly (readonly Suggestion[])[]>>;

// 六个主题分成两组三元组，交替出现。每次回到同一主题就取下一条，
// 每个主题至少两个可用候选，因而不会与最近两组重复，也无需保存文案或聊天记录。
export function selectSuggestions(mode: SuggestMode, round: number, demo: boolean, source: SuggestionSource = catalog) {
  if (!Number.isSafeInteger(round) || round < 0) return fallback[mode];
  const topics = source[mode] ?? [];
  const cycle = Math.floor(round / 2);
  const start = (round % 2) * 3;
  const selected = topics.slice(start, start + 3).flatMap(items => {
    const available = items.filter(item => (demo || !item.demoOnly) && item.id && item.topic && item.zh && item.en);
    return available.length ? [available[cycle % available.length]] : [];
  });
  if (selected.length !== 3 || (["id", "topic", "zh", "en"] as const).some(key => new Set(selected.map(item => item[key])).size !== 3)) {
    return fallback[mode];
  }
  return selected;
}

export function initialRotation(scope: string) {
  return {
    scope,
    rounds: { default: 0, ppt: 0, workbench: 0 },
    seen: { default: false, ppt: false, workbench: false },
  };
}

export type Rotation = ReturnType<typeof initialRotation>;

export function nextTask(state: Rotation) {
  const next = initialRotation(state.scope);
  for (const mode of Object.keys(state.rounds) as SuggestMode[]) {
    next.rounds[mode] = state.rounds[mode] + Number(state.seen[mode]);
  }
  return next;
}
