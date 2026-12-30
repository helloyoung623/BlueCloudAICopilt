import type { Message } from "./types";
import type { TaskArtifact } from "../components/task-artifacts";
import type { ReportJob } from "./report-jobs";
import { REPORT_EXTENSIONS, type ReportExtension } from "./report-file";

const labels: Record<ReportExtension,string> = {docx:"Word",pdf:"PDF",md:"Markdown"};
// Exact paragraphs written by the older background-export implementation.
// Only remove them from a positively correlated report answer, at its tail.
const obsolete = [
  "<p>报告内容已整理，文件会在后台导出。关闭网页不影响已经启动的导出；状态、文件及重试入口在本会话下方。</p>",
  "<p>后台导出提交结果暂无法确认，请重新打开本会话检查状态；不要重复生成同一份文件。</p>",
  "<p>后台导出暂不可用；以上报告正文仍可使用，本次未确认生成文件。</p>",
  "<p>任务已保存，但队列通知尚未确认；请在状态卡中恢复导出。</p>",
  "<p>这次报告已经提交过后台导出，请查看本会话下方的任务状态及文件，不会重复生成。</p>",
];
const intro = /^<p>(已根据本轮检索到的(?:资料|标题与摘要)整理成《[^<]*?》)(?:，可下载 (?:Word|PDF|Markdown)(?: \/ (?:Word|PDF|Markdown))* 文件)?。<\/p>/;
export function reportPlainText(html:string) {
  return html.replace(/<\/(p|h[1-6]|li|tr|blockquote|pre|div)>/gi,"\n").replace(/<br\s*\/?>/gi,"\n").replace(/<[^>]+>/g,"")
    .replace(/&nbsp;/gi," ").replace(/&lt;/gi,"<").replace(/&gt;/gi,">").replace(/&quot;/gi,'"').replace(/&#39;/gi,"'").replace(/&amp;/gi,"&")
    .replace(/[ \t]+/g," ").replace(/\n{3,}/g,"\n\n").trim();
}
const formatNames = (formats: readonly ReportExtension[]) => REPORT_EXTENSIONS.filter(format=>formats.includes(format)).map(format=>labels[format]).join(" / ");
const formatList = "(?:Word|PDF|Markdown)(?: / (?:Word|PDF|Markdown))*";
// 只识别服务端确定性生成的报告首段（演示横幅可在前面），不替换正文中的引用或普通回答。
const inlineIntro = new RegExp(`^(<p><strong>【演示模式】<\\/strong>[^<]*<\\/p>)?<p>(已根据本轮(?:检索到的(?:资料|标题与摘要)|实际读取的材料)整理成《[^<]*?》)，(?:可下载 (${formatList}) 文件|已生成 (${formatList}) 文件(?:，可下载 ${formatList} 文件)?)。<\\/p>`);
const pendingTail = new RegExp(`<p>(${formatList}) 格式尚未确认生成成功。<\\/p>$`);
const generatedFormatsOf = (artifacts: readonly TaskArtifact[]) => REPORT_EXTENSIONS.filter(format=>artifacts.some(artifact=>artifact.extension===format));
export function reportFormatsOf(value: unknown): ReportExtension[] {
  return Array.isArray(value) ? REPORT_EXTENSIONS.filter(format=>value.includes(format)) : [];
}

/** 同步生成的字节与保存成功分开；仅由本轮实际 report.file 事件调用。 */
export function inlineReportText(text: string, generated: readonly ReportExtension[], artifacts: readonly TaskArtifact[]) {
  const ready = generatedFormatsOf(artifacts).filter(format=>generated.includes(format));
  const names = formatNames(generated);
  const match = text.match(inlineIntro);
  if (!match) return text;
  const advertised = (match[3]??match[4]).split(" / ");
  const unconfirmed = REPORT_EXTENSIONS.filter(format=>advertised.includes(labels[format])&&!generated.includes(format));
  const content = text.replace(inlineIntro, (_,banner,prefix)=>`${banner??""}<p>${prefix}${names?`，已生成 ${names} 文件`:""}${ready.length?`，可下载 ${formatNames(ready)} 文件`:""}。</p>`)
    .replace(/(<p>(?:Word|PDF|Markdown)(?:、(?:Word|PDF|Markdown))* 格式这次没有生成成功)，其他格式和上面的内容照常可用。<\/p>$/, "$1，上面的正文仍可使用。</p>");
  return content+(unconfirmed.length?`<p>${formatNames(unconfirmed)} 格式尚未确认生成成功。</p>`:"");
}
// 补挂晚到文件时，仅更新本轮已被转换过的确定性首段（不推断其它历史）。
export function addInlineReportAvailability(message: Message, artifacts: TaskArtifact[]): Partial<Message> {
  const matched = message.text.match(inlineIntro);
  if (!matched?.[4]) return {};
  const formats = REPORT_EXTENSIONS.filter(format=>matched[4].split(" / ").includes(labels[format]));
  const text = inlineReportText(message.text, formats, artifacts);
  return text===message.text ? {} : {text,html:undefined,plainText:reportPlainText(text)};
}

export function backgroundReportText(text: string, formats: readonly ReportExtension[]) {
  if (!intro.test(text) || !formats.length) return text;
  return text.replace(pendingTail,"")+`<p>${formatNames(formats)} 格式尚未确认生成成功。</p>`;
}

function reportOutcomeTail(job: ReportJob, ready: TaskArtifact[]): string {
  const available = generatedFormatsOf(ready);
  const completed = job.completedFormats;
  const missing = job.formats.filter(format=>!available.includes(format));
  const processed = missing.filter(format=>completed?.includes(format));
  const remaining = missing.filter(format=>!processed.includes(format));
  const lines = [];
  if (processed.length) lines.push(`<p>${formatNames(processed)} 格式已生成，当前没有可下载文件。</p>`);
  if (remaining.length) lines.push(job.state==="failed" && completed!==undefined
    ? `<p>${formatNames(remaining)} 格式未生成成功。</p>`
    : `<p>${formatNames(remaining)} 格式尚未确认生成成功。</p>`);
  return lines.join("");
}

export function projectReportMessage(message: Message, ready: TaskArtifact[], known: boolean, job?: ReportJob): Message {
  if (message.role!=="ai" || !known) return message;
  const artifacts = [...(message.artifacts??[])];
  ready.forEach(artifact=>{ if (!artifacts.some(item=>item.id===artifact.id)) artifacts.push(artifact); });
  // Original report-intent order (Word / PDF / Markdown), not UUID or arrival order.
  artifacts.sort((a,b)=>REPORT_EXTENSIONS.indexOf(a.extension as ReportExtension)-REPORT_EXTENSIONS.indexOf(b.extension as ReportExtension));
  let text = message.text;
  let removed=true;
  while(removed){
    removed=false;
    for(const suffix of obsolete) if(text.endsWith(suffix)){text=text.slice(0,-suffix.length);removed=true;break;}
  }
  const formats=REPORT_EXTENSIONS.filter(format=>artifacts.some(artifact=>artifact.extension===format));
  text=text.replace(intro,(_,prefix)=>`<p>${prefix}${formats.length?`，可下载 ${formats.map(format=>labels[format]).join(" / ")} 文件`:""}。</p>`);
  // 缺少可信当前 job 时，保留原正文的未知语义，不由卡片缺失推断失败。
  if (job && intro.test(text)) text=text.replace(pendingTail,"")+reportOutcomeTail(job,ready);
  else if (intro.test(text)) text=text.replace(pendingTail,(_,names: string)=>{
    const remaining=REPORT_EXTENSIONS.filter(format=>names.split(" / ").includes(labels[format])&&!formats.includes(format));
    return remaining.length?`<p>${formatNames(remaining)} 格式尚未确认生成成功。</p>`:"";
  });
  return {...message,text, ...(text!==message.text?{html:undefined,plainText:reportPlainText(text)}:{}), artifacts};
}

export type ReportMessageProjection = { messages: readonly Message[]; pendingRows: ReadonlySet<number>; researchRows?: ReadonlyMap<number,ReportJob> };
export function projectReportMessages(messages: readonly Message[], data: {
  readyByKey: ReadonlyMap<string,TaskArtifact[]>;
  known: ReadonlySet<string>;
  pending: ReadonlySet<string>;
  checked: boolean;
  jobs?: readonly ReportJob[];
  statusVerified?: boolean;
}): ReportMessageProjection {
  const anchors = new Map<string,number>();
  let key: string | undefined;
  let answer = -1;
  const finish = () => { if (key && answer>=0) anchors.set(key,answer); };
  messages.forEach((message,index)=>{
    if (message.role==="user"){
      finish(); key=message.reportExportKey; answer=-1;
    } else if(key&&message.role==="ai"&&!message.approval&&!message.intentConfirmation
      &&(answer<0||messages[answer].reportJobKey!==key||message.reportJobKey===key)) answer=index;
  });
  finish();
  const pendingRows=new Set<number>();
  const researchRows=new Map<number,ReportJob>();
  let result: Message[]|undefined;
  for(const [requestKey,index] of anchors){
    const message=messages[index];
    const known=data.known.has(requestKey)||message.reportJobKey===requestKey;
    const ready=data.readyByKey.get(requestKey)??[];
    const job=data.statusVerified?data.jobs?.find(job=>job.requestKey===requestKey):undefined;
    if(job?.researchProgress)researchRows.set(index,job);
    if(data.pending.has(requestKey)||(message.reportJobKey===requestKey&&!data.checked&&!ready.length))pendingRows.add(index);
    if(!known)continue;
    result??=[...messages];
    result[index]=projectReportMessage(message,ready,known,data.statusVerified ? data.jobs?.find(job=>job.requestKey===requestKey) : undefined);
  }
  return {messages:result??messages,pendingRows,...(researchRows.size?{researchRows}:{})};
}
