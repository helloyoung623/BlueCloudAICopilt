import type { Message } from "./types";
import type { TaskArtifact } from "../components/task-artifacts";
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
function plain(html:string) {
  return html.replace(/<\/(p|h[1-6]|li|tr|blockquote|pre|div)>/gi,"\n").replace(/<br\s*\/?>/gi,"\n").replace(/<[^>]+>/g,"")
    .replace(/&nbsp;/gi," ").replace(/&lt;/gi,"<").replace(/&gt;/gi,">").replace(/&quot;/gi,'"').replace(/&#39;/gi,"'").replace(/&amp;/gi,"&")
    .replace(/[ \t]+/g," ").replace(/\n{3,}/g,"\n\n").trim();
}
export function projectReportMessage(message: Message, ready: TaskArtifact[], known: boolean): Message {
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
  return {...message,text, ...(text!==message.text?{html:undefined,plainText:plain(text)}:{}), artifacts};
}
