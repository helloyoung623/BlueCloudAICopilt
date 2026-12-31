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
const formatList = "(?:Word|PDF|Markdown)(?: / (?:Word|PDF|Markdown))*";
const legacyIntro = new RegExp(`^(<p><strong>【演示模式】<\\/strong>[^<]*<\\/p>)?<p>已根据本轮(?:检索到的(?:资料|标题与摘要)|实际读取的材料)整理成《[^<]*?》(?:，(?:可下载 ${formatList} 文件|已生成 ${formatList} 文件(?:，可下载 ${formatList} 文件)?))?。<\\/p>`);
const advertised = new RegExp(`(?:可下载|已生成) (${formatList}) 文件`);
const oldBasis=/<p>(?:本报告只依据本轮检索结果的标题与摘要整理|本报告依据检索标题、摘要和来源 |本报告依据本轮明确选择并读取的材料文字及实际程序统计整理)[^<]*<\/p>/;
const oldSources=/<h3>参考来源<\/h3><ol>((?:<li>[^<]*<\/li>)*)<\/ol><p>(?:来源编号与上文 \[n\] 一一对应(?:；完整链接见下载文件的「参考来源」)?|编号与本轮材料及读取位置一一对应)。<\/p>/;
const oldNotes=/<h3>资料不足与不确定之处<\/h3><ul>((?:<li>[^<]*<\/li>)*)<\/ul>/;
const pendingTail = new RegExp(`<p>(${formatList}) 格式尚未确认生成成功。<\\/p>$`);
const inlinePending = new RegExp(`<p>(${formatList}) 文件已生成，尚未确认保存。<\\/p>`, "g");
const escapeHtml = (s:string)=>s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
type Source = NonNullable<Message["sources"]>[number];
export function reportPlainText(html:string) {
  return html.replace(/<\/(p|h[1-6]|li|tr|blockquote|pre|div)>/gi,"\n").replace(/<br\s*\/?>/gi,"\n").replace(/<[^>]+>/g,"")
    .replace(/&nbsp;/gi," ").replace(/&lt;/gi,"<").replace(/&gt;/gi,">").replace(/&quot;/gi,'"').replace(/&#39;/gi,"'").replace(/&amp;/gi,"&")
    .replace(/[ \t]+/g," ").replace(/\n{3,}/g,"\n\n").trim();
}
const formatNames = (formats: readonly ReportExtension[]) => REPORT_EXTENSIONS.filter(format=>formats.includes(format)).map(format=>labels[format]).join(" / ");
const formatsFromNames = (names:string) => REPORT_EXTENSIONS.filter(format=>names.split(" / ").includes(labels[format]));
const generatedFormatsOf = (artifacts: readonly TaskArtifact[]) => REPORT_EXTENSIONS.filter(format=>artifacts.some(artifact=>!artifact.deleted&&artifact.extension===format));
export function reportFormatsOf(value: unknown): ReportExtension[] {
  return Array.isArray(value) ? REPORT_EXTENSIONS.filter(format=>value.includes(format)) : [];
}
const legacyFailureTail=(text:string)=>text
  .replace(/<p>((?:Word|PDF|Markdown)(?:、(?:Word|PDF|Markdown))*) 格式这次(?:都)?没有生成成功，(?:其他格式和上面的内容照常可用|报告内容以上面的正文为准|上面的正文仍可使用)。<\/p>$/, "<p>$1 文件未生成成功。</p>")
  .replace(/<p>本次报告文件未生成成功；上面的内容仍可阅读。<\/p>$/, "<p>报告文件未生成成功。</p>");
const stripSummaryNote=(text:string)=>text.replace(/（以上取自下列带来源编号[^）<]*(?:）|(?=<\/p>))/gu,"");

/** Only normalize our own old deterministic report layout. A normal model
 * answer or quoted text must never be rewritten just because it has numbers. */
export function normalizeLegacyReportText(text:string,sources?:readonly Source[],known=false):string {
  const first=text.match(legacyIntro);
  if(!first||(!known&&!oldBasis.test(text)&&!oldSources.test(text)))return text;
  const material=first[0].includes("实际读取的材料");
  const fallback=/<h3>检索到的资料（仅(?:列标题|标题，未读取正文)）<\/h3>/.test(text)&&/本轮没有完成可核对的归纳/.test(text);
  const basis=text.match(oldBasis)?.[0]??"";
  const referenced=text.match(oldSources)?.[1]??"";
  const titles=Array.from(referenced.matchAll(/<li>([^<]*)<\/li>/g),m=>reportPlainText(m[1]));
  const refName=(index:number)=>{
    const title=titles[index-1]??sources?.[index-1]?.title??"";
    return material?title.replace(/^(?:资料|材料)\d+\s*·\s*/u,""):title.length>32?title.slice(0,31)+"…":title;
  };
  const refLink=(index:number)=>{
    const title=titles[index-1]??sources?.[index-1]?.title??"";
    const label=escapeHtml(refName(index));
    if(!label)return "";
    const indexed=sources?.[index-1];
    const matches=sources?.filter(item=>item.title===title)??[];
    const source=!titles.length||indexed?.title===title?indexed:matches.length===1?matches[0]:undefined;
    if(!material&&source?.url)try{
      const url=new URL(source.url);
      if(["http:","https:"].includes(url.protocol))return '<a href="'+escapeHtml(url.href)+'">'+label+'</a>';
    }catch{}
    return label;
  };
  const scope=material?"仅依据提供的材料，未联网核验。":basis.includes("没有读取网页正文")?"本次仅取得资料标题或摘要，未读取网页正文。":basis?"网页资料仅含标题、摘要或正文摘录。":"";
  const parsedNotes=Array.from((text.match(oldNotes)?.[1]??"").matchAll(/<li>([^<]*)<\/li>/g),m=>reportPlainText(m[1]));
  const notes=parsedNotes.map(note=>{
    if(/^(?:未核实（助手草稿|结构化整理没有完成：|本报告只依据本轮检索结果的标题与摘要整理|本报告依据检索标题、摘要和来源 |本报告依据本轮明确选择并读取的材料文字及实际程序统计整理|部分要求未完成核验，尚无法确认全部交付)/u.test(note))return "";
    const reason=/^(?:与资料原文相反|资料不足|未能核实)（([\s\S]*?)）：/u.exec(note)?.[1];
    if(reason!==undefined){
      const quotes=/原文写的是([\s\S]+)$/u.exec(reason)?.[1];
      if(quotes)return "现有资料原文为"+quotes+"，不支持相反说法。";
      const missing=/没有出现「([^」]+)」/u.exec(reason)?.[1];
      if(missing)return "现有资料未提供「"+missing+"」的依据。";
      if(/跨年对比/.test(reason))return "未取得同口径的跨年对比数据，无法确认年份、数值与指标的对应关系。";
      if(/数字、年份是否对应同一事实/.test(reason))return "现有资料无法确认数字、年份与指标的对应关系。";
      if(/未知或未公布/.test(reason))return "对应资料尚未公布具体数值。";
      if(/不能据此判断全文/.test(reason))return "仅凭已取得的资料，无法判断全文是否包含相关内容。";
      return "部分说法缺少本轮资料的直接依据。";
    }
    return note.replace(/\[(\d+)\]/g,(mark,n)=>refName(Number(n))?"「"+refName(Number(n))+"」":mark);
  }).filter(Boolean);
  if(scope&&!notes.some(note=>note===scope||/未读取(?:网页)?正文|没有读取(?:网页)?正文/.test(note)))notes.push(scope);
  if(first[1])notes.push("【演示模式】结果不应作为正式依据。");
  let body=stripSummaryNote(text.replace(legacyIntro,"").replace(oldBasis,"").replace(oldNotes,"").replace(oldSources,""));
  if(fallback){
    // Discard the previously duplicated title/summary list, but retain real
    // file-state tails below the report body.
    const firstStatus=body.indexOf("<p>",body.indexOf("</ul>")+5);
    body="<p>本轮只整理出资料清单，尚不能形成有依据的调研结论。</p>"+(firstStatus>=0?body.slice(firstStatus):"");
  }else{
    body=body.replace(/ ((?:\[\d+\])+)<\/li>/g,(whole,marks:string)=>{
      const links=Array.from(marks.matchAll(/\[(\d+)\]/g),m=>refLink(Number(m[1]))).filter(Boolean);
      // Do not remove a real citation if its old reference list is missing.
      return links.length?"（来源："+links.join("、")+"）</li>":whole;
    });
  }
  const tailMatch=body.match(/(<p>(?:(?:Word|PDF|Markdown)[^<]*|本次报告文件未生成成功[^<]*)<\/p>)$/);
  const tail=tailMatch?.[1]??"";
  if(tail)body=body.slice(0,-tail.length);
  if(notes.length)body+="<h3>资料限制</h3><ul>"+[...new Set(notes)].map(note=>"<li>"+escapeHtml(note)+"</li>").join("")+"</ul>";
  return legacyFailureTail(body+tail);
}

function inlinePendingText(formats:readonly ReportExtension[]) {
  return formats.length?`<p>${formatNames(formats)} 文件已生成，尚未确认保存。</p>`:"";
}
/** A generated file is not a downloadable file until actual storage succeeds.
 * Keep only unmet availability as a short status, never a success preamble. */
export function inlineReportText(text:string, generated:readonly ReportExtension[], artifacts:readonly TaskArtifact[], sources?:readonly Source[]) {
  const match=text.match(legacyIntro);
  const oldAdvertised=match?.[0].match(advertised)?.[1];
  const unconfirmed=oldAdvertised?formatsFromNames(oldAdvertised).filter(format=>!generated.includes(format)):[];
  const pending=generated.filter(format=>!generatedFormatsOf(artifacts).includes(format));
  const content=normalizeLegacyReportText(text,sources,true).replace(inlinePending,"").replace(pendingTail,"");
  return content+inlinePendingText(pending)+(unconfirmed.length?`<p>${formatNames(unconfirmed)} 格式尚未确认生成成功。</p>`:"");
}
// Late storage acknowledgments remove only the short pending status for the
// actual saved artifact; no success announcement is put back into body text.
export function addInlineReportAvailability(message:Message, artifacts:TaskArtifact[]): Partial<Message> {
  const pending=Array.from(message.text.matchAll(inlinePending),m=>formatsFromNames(m[1])).flat();
  const oldGenerated=message.text.match(legacyIntro)?.[0].match(/已生成 ((?:Word|PDF|Markdown)(?: \/ (?:Word|PDF|Markdown))*) 文件/)?.[1];
  if(oldGenerated)pending.push(...formatsFromNames(oldGenerated));
  if(!pending.length)return {};
  const ready=generatedFormatsOf(artifacts);
  let text=normalizeLegacyReportText(message.text,message.sources,true).replace(inlinePending,"");
  text+=inlinePendingText([...new Set(pending)].filter(format=>!ready.includes(format)));
  return text===message.text?{}:{text,html:undefined,plainText:reportPlainText(text)};
}

export function backgroundReportText(text:string, formats:readonly ReportExtension[], sources?:readonly Source[]) {
  if(!formats.length)return text;
  // Queue/progress cards already own this status; repeating pending formats in
  // the answer makes every research answer look incomplete until it finishes.
  return normalizeLegacyReportText(text,sources,true).replace(pendingTail,"");
}

function reportOutcomeTail(job:ReportJob,ready:TaskArtifact[]):string {
  const available=generatedFormatsOf(ready);
  const completed=job.completedFormats;
  const missing=job.formats.filter(format=>!available.includes(format));
  const processed=missing.filter(format=>completed?.includes(format));
  const remaining=missing.filter(format=>!processed.includes(format));
  const lines:string[]=[];
  if(processed.length)lines.push(`<p>${formatNames(processed)} 格式已生成，当前没有可下载文件。</p>`);
  if(remaining.length&&job.state==="failed")lines.push(completed!==undefined
    ?`<p>${formatNames(remaining)} 格式未生成成功。</p>`
    :`<p>${formatNames(remaining)} 格式尚未确认生成成功。</p>`);
  return lines.join("");
}

export function projectReportMessage(message:Message,ready:TaskArtifact[],known:boolean,job?:ReportJob):Message {
  if(message.role!=="ai"||!known)return message;
  const artifacts=[...(message.artifacts??[])];
  ready.forEach(artifact=>{if(!artifacts.some(item=>item.id===artifact.id))artifacts.push(artifact);});
  artifacts.sort((a,b)=>REPORT_EXTENSIONS.indexOf(a.extension as ReportExtension)-REPORT_EXTENSIONS.indexOf(b.extension as ReportExtension));
  let text=normalizeLegacyReportText(message.text,message.sources,true);
  let removed=true;
  while(removed){
    removed=false;
    for(const suffix of obsolete)if(text.endsWith(suffix)){text=text.slice(0,-suffix.length);removed=true;break;}
  }
  if(job)text=text.replace(pendingTail,"")+reportOutcomeTail(job,ready);
  else text=text.replace(pendingTail,(_,names:string)=>{
    const remaining=formatsFromNames(names).filter(format=>!generatedFormatsOf(artifacts).includes(format));
    return remaining.length?`<p>${formatNames(remaining)} 格式尚未确认生成成功。</p>`:"";
  });
  return {...message,text,...(text!==message.text?{html:undefined,plainText:reportPlainText(text)}:{}),artifacts};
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
  messages.forEach((message,index)=>{
    if(message.role!=="ai")return;
    const text=normalizeLegacyReportText(message.text,message.sources);
    if(text!==message.text){result??=[...messages];result[index]={...message,text,html:undefined,plainText:reportPlainText(text)};}
  });
  for(const [requestKey,index] of anchors){
    const message=result?.[index]??messages[index];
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
