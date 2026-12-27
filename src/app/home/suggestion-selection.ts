import { catalog, type SuggestMode } from "./suggestion-catalog.ts";

// 六个主题分成两组三元组，交替出现。每次回到同一主题就取下一条，
// 每个主题至少两个可用候选，因而不会与最近两组重复，也无需保存文案或聊天记录。
export function selectSuggestions(mode: SuggestMode, round: number, demo: boolean) {
  const topics = catalog[mode];
  const cycle = Math.floor(round / 2);
  const start = (round % 2) * 3;
  return topics.slice(start, start + 3).map(items => {
    const available = items.filter(item => demo || !item.demoOnly);
    return available[cycle % available.length];
  });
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
