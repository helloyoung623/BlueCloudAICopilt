import { useMemo } from "react";
import { useLocale } from "../i18n";
import { workbenchIconSrc } from "../components/workbench-info-dialog";
import {
  NAV_MAX_DISPLAYED,
  NAV_WORKBENCH_PREFIX,
  useNavLayout,
  useNavWorkbenches,
  type NavLayout,
} from "../workbench/navigation-store";

/**
 * 侧栏导航项（「新任务」以下、可自定义顺序的那一列）。
 * 内置项 + 用户添加到导航的工作台共用一份顺序，前 displayed 个显示在侧栏，其余折叠进「更多」。
 */
export type NavEntry = {
  /** order 里的 id：内置项是 projects/automation/library/meeting/extensions，工作台是 wb:<artifact id>。 */
  id: string;
  label: string;
  icon: string;
  /** 只有自定义工作台才有，用来「取消导航」；内置项删不掉。 */
  workbenchId?: string;
};

/** 内置项：图标与 Figma 侧栏一致，顺序来自 store。 */
const BUILTIN_ICONS: Record<string, string> = {
  projects: "/assets/6bcaa.svg",
  automation: "/assets/automation-nav-clock.svg",
  library: "/assets/f7258.svg",
  meeting: "/assets/workbench-nav-meeting.svg",
  extensions: "/assets/extensions-nav.svg",
};

export function useNavEntries(cloudWorkbenchSources?:Record<string,unknown>) {
  const { t } = useLocale();
  const layout = useNavLayout();
  const workbenches = useNavWorkbenches();

  return useMemo(() => {
    const labels: Record<string, string> = {
      projects: t("项目"),
      automation: t("自动化任务"),
      library: t("资料库"),
      meeting: t("会议助手"),
      extensions: t("技能·专家·连接器"),
    };
    const entries: NavEntry[] = [];
    const byId = new Map<string, NavEntry>();
    layout.order.forEach(id => {
      if (id.startsWith(NAV_WORKBENCH_PREFIX)) {
        const workbenchId = id.slice(NAV_WORKBENCH_PREFIX.length);
        if(cloudWorkbenchSources&&!Object.prototype.hasOwnProperty.call(cloudWorkbenchSources,workbenchId))return;
        const workbench = workbenches.find(item => item.id === workbenchId);
        if (!workbench) return;
        const entry: NavEntry = { id, label: workbench.name, icon: workbenchIconSrc(workbench.icon), workbenchId };
        entries.push(entry);
        byId.set(id, entry);
        return;
      }
      const icon = BUILTIN_ICONS[id];
      if (!icon) return;
      const entry: NavEntry = { id, label: labels[id] ?? id, icon };
      entries.push(entry);
      byId.set(id, entry);
    });
    const count = Math.min(layout.displayed, NAV_MAX_DISPLAYED, entries.length);
    return { entries, byId, layout, count, displayed: entries.slice(0, count), collapsed: entries.slice(count) };
  }, [layout, t, workbenches,cloudWorkbenchSources]);
}

/** 按编辑器里的临时顺序（拖动中）计算两段：显示区 / 折叠区。 */
export function splitNavRows(byId: Map<string, NavEntry>, draft: NavLayout) {
  const rows: NavEntry[] = [];
  draft.order.forEach(id => {
    const entry = byId.get(id);
    if (entry) rows.push(entry);
  });
  const count = Math.min(draft.displayed, NAV_MAX_DISPLAYED, rows.length);
  return { rows, displayed: rows.slice(0, count), collapsed: rows.slice(count) };
}
