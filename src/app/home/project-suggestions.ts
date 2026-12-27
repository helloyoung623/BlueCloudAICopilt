import type { ProjectItem } from "../projects/types";
import { canSuggestProjectSources } from "../chat/materials.ts";
import type { Suggestion, SuggestMode } from "./suggestion-catalog.ts";
import { selectSuggestions } from "./suggestion-selection.ts";

// 同一任务目标保留同一个 ID。没有可引用的来源时只提供模板，不暗示掌握项目实情。
type ProjectGoal = [id: string, zh: string, en: string, fromSources?: string];
type ProjectTopic = [topic: string, ...goals: ProjectGoal[]];
const projects: Record<SuggestMode, ProjectTopic[]> = {
  default: [
    ["计划",
      ["milestone-plan", "列一份项目里程碑计划模板", "Draft a milestone plan template", "梳理全部项目资料，列出里程碑"],
      ["risk-list", "设计项目风险排查清单", "Draft a project risk checklist", "分析全部项目资料，列出风险"],
      ["deliveries", "列一份项目交付清单模板", "Draft a deliverables checklist", "梳理全部项目资料，列出交付项"]],
    ["协作",
      ["roles", "设计项目团队分工表", "Create a project roles table"],
      ["kickoff", "拟一份项目启动会议程", "Plan a project kickoff meeting"],
      ["changes", "设计跨团队需求变更流程", "Plan a change request workflow"]],
    ["汇报",
      ["status", "写一份项目进度周报模板", "Draft a weekly status template"],
      ["blocker", "起草项目阻塞问题上报邮件", "Draft a blocker escalation email"],
      ["acceptance", "设计项目验收报告框架", "Outline an acceptance report"]],
  ],
  ppt: [
    ["进展汇报",
      ["progress", "生成项目阶段汇报 PPT 模板", "Create a project update deck"],
      ["review", "制作项目中期评审 PPT 模板", "Create a midproject review deck"],
      ["closure", "生成项目结项复盘 PPT 模板", "Create a project recap deck"]],
    ["实施计划",
      ["timeline", "做一份项目排期 PPT 模板", "Make a project timeline deck"],
      ["staffing", "制作项目资源计划 PPT 模板", "Make a resource planning deck"],
      ["rollout", "生成项目试点推广 PPT 模板", "Make a pilot rollout deck"]],
    ["团队沟通",
      ["alignment", "制作团队启动会 PPT 模板", "Create a team kickoff deck"],
      ["handover", "生成项目交接培训 PPT 模板", "Make a handover training deck"],
      ["coordination", "做一份跨部门协作机制 PPT", "Make cross-team workflow slides"]],
  ],
  workbench: [
    ["进度",
      ["schedule", "搭建项目排期看板模板", "Build a timeline dashboard template"],
      ["gates", "创建项目验收清单看板", "Build a sign-off checklist dashboard"],
      ["sprint", "构建迭代进度概览看板", "Build a sprint overview dashboard"]],
    ["协作",
      ["owners", "创建团队任务分工看板", "Build a team responsibilities dashboard"],
      ["dependencies", "搭建跨团队依赖概览看板", "Build a dependency overview dashboard"],
      ["decisions", "构建会议决议概览看板", "Build a decision overview dashboard"]],
    ["监控",
      ["risks", "搭建项目风险等级看板", "Build a risk level overview dashboard"],
      ["spending", "创建项目预算执行仪表盘模板", "Build a project spend dashboard template"],
      ["issues", "构建项目阻塞问题概览看板", "Build a project blocker overview dashboard"]],
  ],
};

export function homeSuggestions(
  mode: SuggestMode, round: number, demo: boolean,
  project: ProjectItem | undefined, cloudReady: boolean,
): readonly Suggestion[] {
  if (!project || project.archived) return selectSuggestions(mode, round, demo);

  // 只按当前能力切换，切项目不推进轮次、不保存项目 ID。文件授权指令目前仅支持中文普通对话。
  const canRead = mode === "default" && canSuggestProjectSources(project, demo, cloudReady);
  return projects[mode].map(([topic, ...goals]) => {
    const [id, zh, en, fromSources] = goals[round % goals.length];
    return { id: `project-${mode}-${id}`, topic, zh: canRead && fromSources ? fromSources : zh, en };
  });
}
