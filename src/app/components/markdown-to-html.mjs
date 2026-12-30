// Shared Markdown→HTML normalization. Both server and UI use the same safe
// structural parser; rendering continues through the existing React whitelist.
const esc = s => s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
const isFence = s => /^\s*```/.test(s);
const isHeading = s => /^\s*#{1,6}\s+\S/.test(s);
const isQuote = s => /^\s*>\s?/.test(s);
const isRule = s => /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(s);
const listMatch = (s, ordered) => s.match(ordered ? /^\s*\d+[.)]\s+(\S.*)$/ : /^\s*[-*+]\s+(\S.*)$/);

/** Inline formatting never runs within a code span or a generated tag. */
function mdInline(raw, depth = 0) {
  if (depth > 8) return esc(raw);
  const pattern = /(`+)([^\n]+?)\1|\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)|\*\*([^*\n]+)\*\*|~~([^~\n]+)~~|\*(?!\s)([^*\n]*?[^*\s])\*/g;
  let out = "", last = 0;
  for (const m of raw.matchAll(pattern)) {
    out += esc(raw.slice(last,m.index));
    if (m[1]) out += `<code>${esc(m[2])}</code>`;
    else if (m[3]) out += `<a href="${esc(m[4])}">${mdInline(m[3],depth+1)}</a>`;
    else if (m[5]) out += `<strong>${mdInline(m[5],depth+1)}</strong>`;
    else if (m[6]) out += `<del>${mdInline(m[6],depth+1)}</del>`;
    else out += `<em>${mdInline(m[7],depth+1)}</em>`;
    last = m.index + m[0].length;
  }
  return out + esc(raw.slice(last));
}

function splitTableRow(line) {
  const s = line.trim();
  if (!s) return null;
  const cells = []; let buf = "", ticks = 0, separators = 0;
  for (let i = 0; i < s.length; i++) {
    const ch=s[i];
    if (ch==="\\" && s[i+1]==="|") { buf+="|"; i++; continue; }
    if (ch==="`") {
      let n=1; while(s[i+n]==="`")n++;
      if(ticks===0)ticks=n; else if(ticks===n)ticks=0;
      buf+=s.slice(i,i+n);i+=n-1;continue;
    }
    if(ch==="|" && ticks===0){cells.push(buf.trim());buf="";separators++;continue;}
    buf+=ch;
  }
  cells.push(buf.trim());
  if(!separators)return null;
  if(s.startsWith("|")) cells.shift();
  if(s.endsWith("|") && !s.endsWith("\\|"))cells.pop();
  return cells.length>=2 ? cells : null;
}
const nextContent=(lines,i)=>{while(i<lines.length&&!lines[i].trim())i++;return i;};

export function markdownTableAt(lines, i) {
  const head=splitTableRow(lines[i]??"");
  if(!head)return null;
  const sepIndex=nextContent(lines,i+1);
  const sep=splitTableRow(lines[sepIndex]??"");
  if(!sep||sep.length!==head.length||!sep.every(c=>/^:?-{3,}:?$/.test(c)))return null;
  const rows=[];let end=sepIndex+1;
  while(end<lines.length) {
    const at=nextContent(lines,end),row=splitTableRow(lines[at]??"");
    // Never discard extra cells or consume ordinary paragraphs containing pipes.
    if(!row||row.length!==head.length)break;
    rows.push(row);end=at+1;
  }
  return {head,sep,rows,end};
}
function renderTable({head,sep,rows}) {
  const align=i=>sep[i].endsWith(":")&&!sep[i].startsWith(":")?' data-align="right"':"";
  return `<table><thead><tr>${head.map((c,i)=>`<th${align(i)}>${mdInline(c)}</th>`).join("")}</tr></thead><tbody>${rows.map(r=>`<tr>${r.map((c,i)=>`<td${align(i)}>${mdInline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}
/** Transform complete or streaming fenced blocks without interpreting their contents. */
export function mapFencedCode(src, transform) {
  const lines=String(src??"").replace(/\r/g,"").split("\n"),out=[];
  for(let i=0;i<lines.length;){
    const m=lines[i].match(/^\s*(`{3,})([^\n]*)$/);
    if(!m){out.push(lines[i++]);continue;}
    const start=i++,close=new RegExp("^\\s*`{"+m[1].length+",}\\s*$");
    while(i<lines.length&&!close.test(lines[i]))i++;
    if(i<lines.length)i++;
    out.push(transform(lines.slice(start,i).join("\n"),m[2].trim().toLowerCase()));
  }
  return out.join("\n");
}
export function hasMarkdownStructure(src) {
  const lines=String(src??"").replace(/\r/g,"").split("\n");
  return lines.some((s,i)=>isFence(s)||isHeading(s)||isQuote(s)||isRule(s)||listMatch(s,true)||listMatch(s,false)||markdownTableAt(lines,i))
    || /\*\*[^*\n]+\*\*|~~[^~\n]+~~|`[^`\n]+`|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)|\*[^*\n]+\*/.test(src);
}

function listItem(line){
  const m=line.match(/^(\s*)(?:(\d+)[.)]|([-*+]))\s+(\S.*)$/);
  if(!m)return null;
  return {indent:m[1].replace(/\t/g,"    ").length,ordered:Boolean(m[2]),number:Number(m[2]??1),text:m[4]};
}
function renderList(lines,start,depth=0){
  const first=listItem(lines[start]);let i=start;const rows=[];
  if(!first)return null;
  const tag=first.ordered?"ol":"ul";
  while(i<lines.length){
    const item=listItem(lines[i]);
    if(!item||item.indent!==first.indent||item.ordered!==first.ordered)break;
    let html=mdInline(item.text);i++;
    while(i<lines.length){
      const child=listItem(lines[i]);
      if(!child||child.indent<=first.indent||depth>=8)break;
      const nested=renderList(lines,i,depth+1);if(!nested||nested.end<=i)break;
      html+=nested.html;i=nested.end;
    }
    rows.push(`<li>${html}</li>`);
  }
  const attr=first.ordered&&first.number>1&&Number.isSafeInteger(first.number)?` start="${first.number}"`:"";
  return {html:`<${tag}${attr}>${rows.join("")}</${tag}>`,end:i};
}
export function markdownToHtml(src) {
  const lines=String(src??"").replace(/\r/g,"").split("\n");const out=[];let i=0;
  while(i<lines.length){
    const line=lines[i];
    if(!line.trim()){i++;continue;}
    if(isFence(line)){
      const open=line.match(/^\s*(`{3,})([^\n]*)$/);
      const lang=(open?.[2]??"").trim().replace(/[^\w+#-]/g,"");
      const fenceLen=open?.[1].length??3;
      const close=new RegExp("^\\s*`{"+fenceLen+",}\\s*$");
      const code=[];i++;while(i<lines.length&&!close.test(lines[i]))code.push(lines[i++]);
      if(i<lines.length)i++;
      const cls=lang?` class="language-${esc(lang)}"`:"";
      out.push(`<pre><code${cls}>${esc(code.join("\n"))}</code></pre>`);continue;
    }
    const heading=line.match(/^\s*(#{1,6})\s+(.+)$/);
    if(isHeading(line)&&heading){
      const level=Math.min(6,heading[1].length+2);
      out.push(`<h${level}>${mdInline(heading[2].trim())}</h${level}>`);i++;continue;
    }
    const table=markdownTableAt(lines,i);
    if(table){out.push(renderTable(table));i=table.end;continue;}
    if(listItem(line)){
      const list=renderList(lines,i);
      if(list&&list.end>i){out.push(list.html);i=list.end;continue;}
    }
    if(isQuote(line)){
      const quote=[];while(i<lines.length&&isQuote(lines[i]))quote.push(mdInline(lines[i++].replace(/^\s*>\s?/,"")));
      out.push(`<blockquote>${quote.map(q=>`<p>${q}</p>`).join("")}</blockquote>`);continue;
    }
    if(isRule(line)){out.push("<hr>");i++;continue;}
    // Always consume at least one ordinary line, including a partially streamed marker.
    const para=[mdInline(lines[i++])];
    while(i<lines.length&&lines[i].trim()&&!isFence(lines[i])&&!isHeading(lines[i])&&!isQuote(lines[i])
      &&!isRule(lines[i])&&!listMatch(lines[i],true)&&!listMatch(lines[i],false)&&!markdownTableAt(lines,i))para.push(mdInline(lines[i++]));
    out.push(`<p>${para.join("<br>")}</p>`);
  }
  return out.join("");
}
