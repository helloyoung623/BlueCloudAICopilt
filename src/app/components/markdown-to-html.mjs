// Shared Markdown→HTML normalization. Both server and UI use the same safe
// structural parser; rendering continues through the existing React whitelist.
const esc = s => s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
const isFence = s => /^\s*(?:```|~~~)/.test(s);
const headingMatch = s => s.match(/^\s*(#{1,6})(?:\s+|(?=[\p{Script=Han}]))(\S.*)$/u);
const isHeading = s => !!headingMatch(s);
const setextLevel = (lines,i) => lines[i]?.trim() && !isFence(lines[i]) && !isHeading(lines[i]) && !isQuote(lines[i]) && !listItem(lines[i]) && /^\s*(?:={2,}|-{3,})\s*$/.test(lines[i+1]??"") ? (lines[i+1].trim()[0]==="="?3:4) : null;
const isQuote = s => /^\s*>\s?/.test(s);
const isRule = s => /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(s);
const listMatch = (s, ordered) => { const item=listItem(s); return item?.ordered===ordered?item:null; };

// Delimiters in code and explicit escapes are consumed before emphasis. The
// underscore forms must not match underscores inside ordinary identifiers.
// Recursion lets the outer strong/emphasis form retain nested styles.
const INLINE_PATTERN = /\\(?<escaped>[\\`*_{}\[\]()#+\-.!|>~])|(?<ticks>`+)(?<code>[^\n]+?)\k<ticks>(?!`)|(?<image>!)?\[(?<label>[^\]\n]+)\]\((?<url>https?:\/\/(?:[^()\s]+|\([^()\s]*\))+)(?:\s+"[^"\n]*")?\)|\*\*\*(?<both>[^\s*][^\n]*?)\*\*\*(?!\*)|(?<![A-Za-z0-9_])___(?<bothUnder>[^\s_][^\n]*?)___(?![A-Za-z0-9_])|\*\*(?![\s*])(?<strong>[^\n]+?)(?<!\s)\*\*(?!\*)|(?<![A-Za-z0-9_])__(?![\s_])(?<strongUnder>[^\n]+?)(?<!\s)__(?![A-Za-z0-9_])|~~(?<del>[^~\n]+)~~|(?<!\d)\*(?![\s*])(?<em>(?:\*\*[^*\n]+?\*\*|[^*\n])+?)(?<!\s)\*(?![\d*])|(?<![A-Za-z0-9_])_(?![\s_])(?<emUnder>(?:__[^_\n]+?__|[^_\n])+?)(?<!\s)_(?![A-Za-z0-9_])/g;
const INLINE_CANDIDATE = /[\\`*_~\[]/;

/** Inline formatting never runs within a code span or a generated tag. */
export function markdownInlineToHtml(raw, depth = 0) {
  if (depth > 8) return esc(raw);
  let out = "", last = 0;
  for (const m of raw.matchAll(INLINE_PATTERN)) {
    const g=m.groups;
    out += esc(raw.slice(last,m.index));
    // The marker prevents the later HTML normalization pass from interpreting
    // a deliberately escaped literal as formatting.
    if (g.escaped) out += `<span data-acrt-literal="">${esc(g.escaped)}</span>`;
    else if (g.ticks) out += `<code>${esc(g.code)}</code>`;
    else if (g.label) out += `<a href="${esc(g.url)}">${markdownInlineToHtml(g.label,depth+1)}</a>`;
    else if (g.both || g.bothUnder) out += `<strong><em>${markdownInlineToHtml(g.both??g.bothUnder,depth+1)}</em></strong>`;
    else if (g.strong || g.strongUnder) out += `<strong>${markdownInlineToHtml(g.strong??g.strongUnder,depth+1)}</strong>`;
    else if (g.del) out += `<del>${markdownInlineToHtml(g.del,depth+1)}</del>`;
    else out += `<em>${markdownInlineToHtml(g.em??g.emUnder,depth+1)}</em>`;
    last = m.index + m[0].length;
  }
  return out + esc(raw.slice(last));
}
export function hasInlineMarkdown(src) {
  return INLINE_CANDIDATE.test(src) && markdownInlineToHtml(src) !== esc(src);
}
const mdInline=markdownInlineToHtml;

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
  return cells.length>=1 ? cells : null;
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
    const framed=/^\s*\|.*\|\s*$/.test(lines[at]??"");
    // Explicit, framed short rows are recoverable (including an ellipsis
    // row); pad missing cells, but never silently discard extra content.
    if(!row||row.length>head.length||row.length<head.length&&!framed
      ||at>end&&!framed&&/^\s*\|/.test(lines[i]))break;
    rows.push([...row,...Array(head.length-row.length).fill("")]);end=at+1;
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
    const m=lines[i].match(/^\s*(`{3,}|~{3,})([^\n]*)$/);
    if(!m){out.push(lines[i++]);continue;}
    const start=i++,close=new RegExp("^\\s*"+m[1][0]+"{"+m[1].length+",}\\s*$");
    while(i<lines.length&&!close.test(lines[i]))i++;
    if(i<lines.length)i++;
    out.push(transform(lines.slice(start,i).join("\n"),m[2].trim().toLowerCase()));
  }
  return out.join("\n");
}
/** Find inline code before HTML detection/DOM parsing. Existing HTML code
 * blocks and tag attributes are opaque, so literal markup is kept intact. */
export function mapInlineCode(src, transform) {
  const text=String(src??"");
  if(!text.includes("`"))return text;
  const pattern=/<(?<tag>pre|code|script|style|textarea)\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/\k<tag>\s*>|<\/?[a-z][\w:-]*(?:[^>"']|"[^"]*"|'[^']*')*>|\\`|(?<ticks>`+)(?<code>[^\n]+?)\k<ticks>(?!`)/gi;
  return text.replace(pattern,(match,...args)=>{
    const groups=args.at(-1);
    // A legacy server may have wrapped each line of a fenced block in
    // separate paragraphs; leave those fences to the block normalizer.
    if(groups?.ticks?.length>=3 && /<\/p>\s*<p\b|<br\b/i.test(groups.code??""))return match;
    return groups?.ticks?transform(match):match;
  });
}

export function hasMarkdownBlockStructure(src) {
  const lines=String(src??"").replace(/\r/g,"").split("\n");
  return lines.some((s,i)=>isFence(s)||isHeading(s)||setextLevel(lines,i)||isQuote(s)||isRule(s)||listMatch(s,true)||listMatch(s,false)||markdownTableAt(lines,i));
}
export function hasMarkdownStructure(src) {
  return hasMarkdownBlockStructure(src) || hasInlineMarkdown(String(src??""));
}

function listItem(line){
  const m=line.match(/^(\s*)(?:(\d+)[.)]\s+|(\d{1,3})、\s*|([-*+])\s+|(•)\s*)(\S.*)$/);
  if(!m)return null;
  const number=m[2]??m[3];
  return {indent:m[1].replace(/\t/g,"    ").length,ordered:Boolean(number),number:Number(number??1),text:m[6]};
}
function renderList(lines,start,depth=0){
  const first=listItem(lines[start]);let i=start;const rows=[];
  if(!first)return null;
  const tag=first.ordered?"ol":"ul";
  while(i<lines.length){
    const item=listItem(lines[i]);
    if(!item||item.indent!==first.indent||item.ordered!==first.ordered)break;
    const task=!item.ordered && item.text.match(/^\[([ xX])\]\s+(\S.*)$/);
    let html=mdInline(task?task[2]:item.text);i++;
    while(i<lines.length){
      const child=listItem(lines[i]);
      if(!child||child.indent<=first.indent||depth>=8)break;
      const nested=renderList(lines,i,depth+1);if(!nested||nested.end<=i)break;
      html+=nested.html;i=nested.end;
    }
    rows.push(`<li${task?` data-task="${task[1].toLowerCase()==="x"?"done":"pending"}"`:""}>${html}</li>`);
    const next=nextContent(lines,i),nextItem=listItem(lines[next]??"");
    if(nextItem&&nextItem.indent===first.indent&&nextItem.ordered===first.ordered)i=next;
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
      const open=line.match(/^\s*(`{3,}|~{3,})([^\n]*)$/);
      const lang=(open?.[2]??"").trim().replace(/[^\w+#-]/g,"");
      const fenceLen=open?.[1].length??3;
      const close=new RegExp("^\\s*"+(open?.[1][0]??"`")+"{"+fenceLen+",}\\s*$");
      const code=[];i++;while(i<lines.length&&!close.test(lines[i]))code.push(lines[i++]);
      if(i<lines.length)i++;
      const cls=lang?` class="language-${esc(lang)}"`:"";
      out.push(`<pre><code${cls}>${esc(code.join("\n"))}</code></pre>`);continue;
    }
    const heading=headingMatch(line);
    if(isHeading(line)&&heading){
      const level=Math.min(6,heading[1].length+2);
      out.push(`<h${level}>${mdInline(heading[2].trim().replace(/\s+#+\s*$/,""))}</h${level}>`);i++;continue;
    }
    const level=setextLevel(lines,i);
    if(level){out.push(`<h${level}>${mdInline(line.trim())}</h${level}>`);i+=2;continue;}
    const table=markdownTableAt(lines,i);
    if(table){out.push(renderTable(table));i=table.end;continue;}
    if(listItem(line)){
      const list=renderList(lines,i);
      if(list&&list.end>i){out.push(list.html);i=list.end;continue;}
    }
    if(isQuote(line)){
      const quote=[];while(i<lines.length&&isQuote(lines[i])){
        quote.push(lines[i++].replace(/^\s*>\s?/,""));
        const next=nextContent(lines,i);if(next>i&&next<lines.length&&isQuote(lines[next])){quote.push("");i=next;}
      }
      out.push(`<blockquote>${markdownToHtml(quote.join("\n"))}</blockquote>`);continue;
    }
    if(isRule(line)){out.push("<hr>");i++;continue;}
    // Always consume at least one ordinary line, including a partially streamed marker.
    const para=[mdInline(lines[i++])];
    while(i<lines.length&&lines[i].trim()&&!isFence(lines[i])&&!isHeading(lines[i])&&!isQuote(lines[i])
      &&!setextLevel(lines,i)&&!isRule(lines[i])&&!listMatch(lines[i],true)&&!listMatch(lines[i],false)&&!markdownTableAt(lines,i))para.push(mdInline(lines[i++]));
    out.push(`<p>${para.join("<br>")}</p>`);
  }
  return out.join("");
}
