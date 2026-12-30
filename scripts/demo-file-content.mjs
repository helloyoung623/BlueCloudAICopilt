// 按文件名与业务主题组装完整、可读的合成文件内容结构。
// 所有数据来自 scripts/demo-file-topics.mjs 的虚构示例，不含任何真实用户或企业资料。
import { FILE_TOPIC, ORG, TOPICS } from "./demo-file-topics.mjs";

const extOf = name => name.split(".").pop()?.toLowerCase() ?? "";
const stemOf = name => name.replace(/\.[^.]+$/, "");

function documentCode(name) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
  return `YL-${String((hash % 9000) + 1000)}`;
}

function buildEmail(topic, mapping, name) {
  const variant = mapping.email ?? "review-outgoing";
  const [fromName, toName] = variant === "review-incoming"
    ? ["澄明咨询（虚构）", "云岚科技法务组"]
    : [topic.owner, "云岚科技项目评审组"];
  const subject = variant === "review-incoming"
    ? `Re: ${stemOf(name)} — 关于保密期限与付款条款的回复`
    : variant === "project-update"
      ? `项目进展通知：${topic.label}本周联调与验收安排`
      : `合同审阅请求：${topic.label}（虚构示例）`;
  const body = [
    `${toName} 各位同事：`,
    "",
    `关于「${topic.label}」（${topic.period}）的审阅与同步事项如下：`,
    "",
    variant === "review-incoming"
      ? "感谢贵方发送年度服务合同审阅稿。我方已完成条款核对，现就两处细节反馈如下："
      : variant === "project-update"
        ? "同步本周项目进展与下周安排，请各责任人按时间节点推进："
        : "现将年度服务合同审阅稿发给大家，请重点核对服务范围、交付节点与付款条件：",
    "",
    ...topic.decisions.map((item, index) => `${index + 1}. ${item}`),
    "",
    "关键指标与明细如下（虚构演示数据）：",
    ...topic.kpis.map(([label, value, target, delta]) => `・${label}：本期 ${value}，目标 ${target}，变化 ${delta}`),
    "",
    "待办与责任分工：",
    ...topic.nextSteps.map(([action, owner, due]) => `・${action}（${owner}，${due}）`),
    "",
    "附件为同主题的正式文件，可直接打开查看完整正文与表格。本邮件及附件均为虚构示例，不含真实业务资料。",
    "",
    "顺祝工作顺利",
    `${fromName}`,
    `云岚科技 · ${topic.period}`,
  ].join("\r\n");
  return {
    from: `${fromName} <sender@example.invalid>`,
    to: `${toName} <recipient@example.invalid>`,
    date: "Thu, 24 Dec 2026 09:30:00 +0800",
    subject,
    body,
    attachments: [
      { name: `${stemOf(name)}.txt`, content: `${stemOf(name)}\n${ORG}\n${topic.label}\n\n${topic.context}\n\n${topic.goal}\n` },
      { name: `关键指标.txt`, content: topic.kpis.map(row => row.join("\t")).join("\n") + "\n" },
    ],
  };
}

function buildVisual(topic, mapping, name) {
  const kind = mapping.visual ?? "design-reference";
  const paletteMap = {
    "design-reference": ["#1E63F5", "#E9F0FF", "#FF8A4C"],
    "research-board": ["#20905A", "#E9FAF0", "#FFD666"],
    "ui-screenshot": ["#1E63F5", "#F5F7FA", "#22C55E"],
    "icon-sheet": ["#EC7A1E", "#FFF3E6", "#1E63F5"],
    "poster": ["#BE285A", "#FFF0F5", "#FFC44A"],
    "flowchart": ["#0F766E", "#E6FAF8", "#1E63F5"],
    "site-photo": ["#2C6E91", "#E6F1F7", "#F2A93B"],
    "acceptance-form": ["#2D5AA0", "#EEF3FB", "#22A06B"],
    "dashboard": ["#1E63F5", "#EEF3FF", "#12C2C2"],
    "architecture": ["#5B4BD6", "#F1EEFF", "#22A06B"],
  };
  return {
    kind,
    title: stemOf(name),
    subtitle: `${topic.label} · ${topic.period}`,
    footnote: `${ORG} · 虚构演示素材 · 不含真实资料`,
    palette: paletteMap[kind] ?? ["#1E63F5", "#E9F0FF", "#FF8A4C"],
    kpis: topic.kpis,
    rows: topic.rows,
    columns: topic.columns,
    milestones: topic.milestones,
    decisions: topic.decisions,
  };
}

/** 生成某份文件的完整结构化内容规格。 */
export function getContentSpec(name, source = "演示模式") {
  const mapping = FILE_TOPIC[name];
  if (!mapping) throw new Error(`没有为 ${name} 配置业务内容主题`);
  const topic = TOPICS[mapping.topic];
  if (!topic) throw new Error(`没有为 ${name} 配置主题 ${mapping.topic}`);
  const note = mapping.note ?? `本文件为「${name}」，主题为${topic.label}。`;
  const extension = extOf(name);
  const code = documentCode(name);
  const title = mapping.title ?? stemOf(name);

  const sections = [
    {
      heading: "一、文件说明与摘要",
      paragraphs: [
        note,
        topic.context,
        topic.goal,
      ],
      bullets: [
        `文件编号：${code} ｜ 业务主题：${topic.label} ｜ 归属领域：${topic.domain}`,
        `统计周期：${topic.period} ｜ 编制：${topic.owner} ｜ 复核：${topic.reviewer}`,
        `来源场景：${source} ｜ 数据声明：本文全部为虚构示例数据，不含真实用户或企业资料。`,
      ],
    },
    {
      heading: "二、关键指标与当前状态",
      paragraphs: [
        `围绕${topic.label}的核心目标，本期共跟踪 ${topic.kpis.length} 项指标。下表列出本期值、目标值与环比变化，用于快速判断达成度与波动方向。`,
        "指标口径与项目数据字典保持一致，数值均为便于演示而构造的虚构样本。",
      ],
      table: { headers: ["指标", "本期", "目标", "环比"], rows: topic.kpis },
    },
    {
      heading: "三、业务明细与执行记录",
      paragraphs: [
        `以下为「${topic.label}」对应的明细记录，共 ${topic.rows.length} 行。每行给出${topic.columns.join("、")}等字段，可直接用于核对、筛选与后续汇总。`,
      ],
      table: { headers: topic.columns, rows: topic.rows },
    },
    {
      heading: "四、阶段安排与交付物",
      paragraphs: [
        `本文件对应的工作按 ${topic.milestones.length} 个阶段推进，每个阶段均明确起止时间、责任人与交付物，便于在周例会中核对进度。`,
      ],
      table: { headers: ["阶段", "起止", "负责人", "状态", "交付物"], rows: topic.milestones },
    },
    {
      heading: "五、风险识别与应对措施",
      paragraphs: [
        "针对执行过程中可能影响进度与质量的因素，提前登记风险等级、影响范围与应对措施，并按周复核关闭状态。",
      ],
      table: { headers: ["风险", "等级", "影响", "应对措施"], rows: topic.risks },
    },
    {
      heading: "六、结论与后续行动",
      paragraphs: [
        `综合本期指标与明细记录，形成「${topic.label}」的主要结论与下一步行动。`,
      ],
      bullets: [
        ...topic.decisions.map(item => `结论：${item}`),
        ...topic.nextSteps.map(([action, owner, due]) => `行动：${action}（责任人：${owner}，截止：${due}）`),
      ],
    },
  ];

  const sheets = [
    {
      name: "概览",
      rows: [
        [`${title} — 概览`],
        ["文件编号", code, "业务主题", topic.label],
        ["归属领域", topic.domain, "统计周期", topic.period],
        ["编制", topic.owner, "复核", topic.reviewer],
        ["来源场景", source, "数据声明", "虚构示例数据"],
        [],
        ["指标", "本期", "目标", "环比"],
        ...topic.kpis,
      ],
    },
    {
      name: "明细",
      rows: [topic.columns, ...topic.rows],
    },
    {
      name: "里程碑",
      rows: [["阶段", "起止", "负责人", "状态", "交付物"], ...topic.milestones],
    },
    {
      name: "风险与行动",
      rows: [
        ["风险", "等级", "影响", "应对措施"],
        ...topic.risks,
        [],
        ["后续行动", "责任人", "截止时间"],
        ...topic.nextSteps,
      ],
    },
  ];

  const slides = [
    {
      title: name,
      subtitle: `${topic.label} · ${topic.period}`,
      bullets: [`${ORG} · 虚构演示内容`, `编制：${topic.owner} ｜ 复核：${topic.reviewer}`, `文件编号：${code}`],
      footer: note,
    },
    {
      title: "背景与目标",
      subtitle: topic.domain,
      bullets: [topic.context, topic.goal, ...topic.decisions.slice(0, 2)],
      footer: `${topic.label} · 第 2 页`,
    },
    {
      title: "关键指标",
      subtitle: "本期 vs 目标",
      bullets: topic.kpis.map(([label, value, target, delta]) => `${label}：${value}（目标 ${target}，${delta}）`),
      footer: `${topic.label} · 第 3 页`,
    },
    {
      title: "明细速览",
      subtitle: topic.columns.join(" / "),
      bullets: topic.rows.slice(0, 6).map(row => row.slice(0, 4).join(" ｜ ")),
      footer: `完整 ${topic.rows.length} 行明细请查看同主题表格文件 · 第 4 页`,
    },
    {
      title: "阶段安排与风险",
      subtitle: "里程碑与应对措施",
      bullets: [
        ...topic.milestones.map(row => `${row[0]}（${row[1]}，${row[3]}）：${row[4]}`),
        ...topic.risks.map(row => `风险 ${row[1]}：${row[0]} → ${row[3]}`),
      ],
      footer: `${topic.label} · 第 5 页`,
    },
    {
      title: "结论与下一步",
      subtitle: "可追踪行动项",
      bullets: [...topic.decisions, ...topic.nextSteps.map(([action, owner, due]) => `${action}（${owner} / ${due}）`)],
      footer: `${ORG} · 虚构演示内容 · 第 6 页`,
    },
  ];

  const markdown = [
    `# ${title}`,
    "",
    `> ${topic.label} ｜ ${topic.period} ｜ 编号 ${code} ｜ 编制 ${topic.owner} ｜ 复核 ${topic.reviewer}`,
    "",
    ...sections.flatMap(section => [
      `## ${section.heading}`,
      "",
      ...(section.paragraphs ?? []).flatMap(paragraph => [paragraph, ""]),
      ...(section.bullets ?? []).map(item => `- ${item}`),
      ...(section.bullets?.length ? [""] : []),
      ...(section.table ? [
        `| ${section.table.headers.join(" | ")} |`,
        `| ${section.table.headers.map(() => "---").join(" | ")} |`,
        ...section.table.rows.map(row => `| ${row.map(cell => String(cell).replaceAll("|", "\\|")).join(" | ")} |`),
        "",
      ] : []),
    ]),
    `> ${ORG} · 虚构演示数据，不含真实用户或企业资料。`,
    "",
  ].join("\n");

  const csvRows = [
    [`# ${title}`, topic.label, topic.period, code],
    topic.columns,
    ...topic.rows,
    [],
    ["指标", "本期", "目标", "环比"],
    ...topic.kpis,
    [],
    ["后续行动", "责任人", "截止时间"],
    ...topic.nextSteps,
  ];

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${title}</title>
<style>
body{font:14px/1.7 'PingFang SC',sans-serif;color:#181818;max-width:960px;margin:0 auto;padding:28px}
h1{font-size:24px;margin:0 0 8px}h2{font-size:17px;margin:24px 0 10px;border-bottom:1px solid #e5e7eb;padding-bottom:6px}
.meta{color:#667085;background:#f7f8fa;padding:10px 14px;border-radius:8px}
table{border-collapse:collapse;width:100%;margin:10px 0 18px;font-size:13px}
th,td{border:1px solid #e5e7eb;padding:7px 10px;text-align:left}th{background:#f2f5ff}
ul{padding-left:20px}li{margin:4px 0}footer{color:#98a2b3;font-size:12px;margin-top:28px}
</style>
</head>
<body>
<h1>${title}</h1>
<div class="meta">${topic.label} ｜ ${topic.period} ｜ 文件编号 ${code} ｜ 编制 ${topic.owner} ｜ 复核 ${topic.reviewer} ｜ ${source}</div>
${sections.map(section => `<h2>${section.heading}</h2>
${(section.paragraphs ?? []).map(p => `<p>${p}</p>`).join("\n")}
${section.bullets?.length ? `<ul>${section.bullets.map(item => `<li>${item}</li>`).join("")}</ul>` : ""}
${section.table ? `<table><thead><tr>${section.table.headers.map(h => `<th>${h}</th>`).join("")}</tr></thead><tbody>${section.table.rows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join("")}</tr>`).join("")}</tbody></table>` : ""}`).join("\n")}
<footer>${ORG} · 虚构演示数据，不含真实用户或企业资料。</footer>
</body>
</html>
`;

  return {
    name,
    extension,
    title,
    source,
    code,
    topic,
    note,
    sections,
    sheets,
    slides,
    markdown,
    csvRows,
    html,
    email: buildEmail(topic, mapping, name),
    visual: buildVisual(topic, mapping, name),
  };
}

/** 供脚本快速确认所有文件名都已覆盖。 */
export function hasContentSpec(name) {
  return Boolean(FILE_TOPIC[name] && TOPICS[FILE_TOPIC[name].topic]);
}
