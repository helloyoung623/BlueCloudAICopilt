import { parser } from "sax";
const W="http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R="http://schemas.openxmlformats.org/package/2006/relationships";
const CT="http://schemas.openxmlformats.org/package/2006/content-types";
const MAIN="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
const DOCREL="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument";
const fail=(s)=>{throw new Error(s)};
const crc32=(a)=>{let c=0xffffffff;for(const b of a){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0)}return (c^0xffffffff)>>>0};
const decode=a=>new TextDecoder("utf-8",{fatal:true}).decode(a);
function directory(a,limits){
 if(a.length>(limits?.bytes??65536)||a.length<22)fail("size");
 const d=new DataView(a.buffer,a.byteOffset,a.byteLength), u16=i=>d.getUint16(i,true),u32=i=>d.getUint32(i,true);
 const bound=(i,n,end=a.length)=>{if(i<0||n<0||i+n>end)fail("zip bounds")};
 // Conservative: no archive comment, ZIP64 or multi-disk archives.
 const e=a.length-22;
 if(u32(e)!==0x06054b50||u16(e+4)||u16(e+6)||u16(e+8)!==u16(e+10)||u16(e+20))fail("zip end");
 const count=u16(e+10),start=u32(e+16),size=u32(e+12);
 if(count<1||count>(limits?.entries??128)||start+size!==e)fail("zip directory");
 let p=start,total=0;const files=new Map(),ranges=[],names=new Set();
 for(let k=0;k<count;k++){
  bound(p,46,e);if(u32(p)!==0x02014b50)fail("zip entry");
  const flags=u16(p+8),method=u16(p+10),crc=u32(p+16),cs=u32(p+20),us=u32(p+24),nl=u16(p+28),xl=u16(p+30),cl=u16(p+32),off=u32(p+42);
  if((flags & ~0x0800)!==0||![0,8].includes(method)||u16(p+34)||u32(p+20)===0xffffffff||u32(p+24)===0xffffffff||off===0xffffffff)fail("unsupported zip");
  if(method===0&&cs!==us)fail("size");
  bound(p+46,nl+xl+cl,e);
  const name=decode(a.subarray(p+46,p+46+nl));
  if(!/^[A-Za-z0-9_[\].\-_]+(?:\/[A-Za-z0-9_[\].\-_]+)*\/?$/.test(name)||name.length>160||name.split("/").some(s=>s===".."||s===".")||names.has(name.toLowerCase()))fail("zip name");
  if(/(?:vbaProject|activeX|embeddings|externalLinks)/i.test(name))fail("unsupported active package");
  names.add(name.toLowerCase());
  const checkExtra=(q,n)=>{let j=q;while(j<q+n){bound(j,4,q+n);const id=u16(j),len=u16(j+2);if(id===1)fail("zip64");bound(j+4,len,q+n);j+=4+len}};
  checkExtra(p+46+nl,xl);
  total+=us;if(total>(limits?.expanded??2*1024*1024)||(limits&&us>131072&&us>limits.ratio*cs))fail("archive limit");
  bound(off,30,start);if(u32(off)!==0x04034b50||u16(off+6)!==flags||u16(off+8)!==method||u32(off+14)!==crc||u32(off+18)!==cs||u32(off+22)!==us||u16(off+26)!==nl)fail("local header");
  const lx=u16(off+28),data=off+30+nl+lx;bound(off+30,nl+lx,start);checkExtra(off+30+nl,lx);
  if(decode(a.subarray(off+30,off+30+nl))!==name)fail("local name");
  bound(data,cs,start);ranges.push([off,data+cs]);files.set(name,{method,crc,cs,us,data,limits});p+=46+nl+xl+cl;
 }
 if(p!==e)fail("directory length");
 ranges.sort((a,b)=>a[0]-b[0]);if(ranges[0][0]!==0||ranges.some((r,i)=>i&&r[0]!==ranges[i-1][1])||ranges.at(-1)[1]!==start)fail("archive range");
 return files;
}
async function part(a,m,name){
 const f=m.get(name),max=f?.limits?.xml??131072;if(!f||f.us>max)fail("missing or oversized XML");
 const x=a.subarray(f.data,f.data+f.cs);let out;
 if(f.method===0)out=x;
 else{
  const chunk=f.limits?1024:256;let i=0;const src=new ReadableStream({pull(c){if(i>=x.length){c.close();return}c.enqueue(x.slice(i,i+chunk));i+=chunk}});
  const reader=src.pipeThrough(new DecompressionStream("deflate-raw")).getReader(), chunks=[];let n=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>f.us||n>max){await reader.cancel();fail("expanded limit")}chunks.push(value)}}finally{reader.releaseLock()}
  out=new Uint8Array(n);let off=0;for(const c of chunks){out.set(c,off);off+=c.length}
 }
 if(out.length!==f.us||crc32(out)!==f.crc)fail("CRC or length");
 return decode(out)
}
function xml(s,open,close,text,limits){
 // Deliberately reject declarations/foreign processing instructions before handing any bytes to the parser.
 if(/<!|<\?(?!xml\s)|\u0000/i.test(s))fail("unsupported XML declaration");
 if(/^\uFEFF?\s*<\?xml[^?]*encoding\s*=\s*["'](?!utf-8["'])/i.test(s))fail("encoding");
 if((s.match(/<\?/g)||[]).length>1)fail("processing instructions");
 const p=parser(true,{xmlns:true,strictEntities:true}),stack=[];let nodes=0,roots=0;
 p.onerror=()=>fail("invalid XML");
 p.onopentag=t=>{
  if(++nodes>(limits?.nodes??20000)||stack.length>=64||Object.keys(t.attributes).length>64||Object.values(t.attributes).some(v=>v.value.length>4096))fail("XML limits");
  if(!stack.length&&++roots!==1)fail("multiple roots");
  stack.push(t);open(t,stack)
 };
 p.onclosetag=()=>{const t=stack.at(-1);close?.(t,stack);stack.pop()};
 p.ontext=v=>{if(!stack.length&&v.trim())fail("root text");text?.(v,stack)};
 p.ondoctype=()=>fail("DTD");
 if(limits){
  for(let i=0;i<s.length;i+=65536)p.write(s.slice(i,i+65536));
  p.close();
 }else p.write(s).close();
 if(roots!==1||stack.length)fail("XML incomplete");
}
const attr=(t,key)=>Object.values(t.attributes).find(a=>a.local===key&&!a.uri)?.value;
export async function readDocx(a, maxChars = 12000, limits){
 if(!Number.isInteger(maxChars)||maxChars<1||maxChars>(limits?.chars??12000))fail("text limit");
 const m=directory(a,limits);let content=false,rel=0;
 const selected=["[Content_Types].xml","_rels/.rels","word/_rels/document.xml.rels","word/styles.xml","word/document.xml"];
 if(selected.reduce((sum,name)=>sum+(m.get(name)?.us??0),0)>(limits?.selected??512*1024))fail("selected XML limit");
 xml(await part(a,m,"[Content_Types].xml"),(t,s)=>{
  if(s.length===1&&(t.uri!==CT||t.local!=="Types"))fail("content root");
  const type=attr(t,"ContentType")||"";if(/macroEnabled|vba|activex|oleobject/i.test(type))fail("active content");
  if(t.uri===CT&&t.local==="Override"&&attr(t,"PartName")==="/word/document.xml") {if(content||type!==MAIN)fail("content type");content=true}
 });
 xml(await part(a,m,"_rels/.rels"),(t,s)=>{
  if(s.length===1&&(t.uri!==R||t.local!=="Relationships"))fail("relationship root");
  if(t.uri===R&&t.local==="Relationship"&&attr(t,"Type")===DOCREL){if(attr(t,"TargetMode")||!["word/document.xml","/word/document.xml"].includes(attr(t,"Target")))fail("external or unsupported main");rel++}
 });
 if(!content||rel!==1)fail("not DOCX");
 // The document main relationship is verified above. Never dereference any
 // relationship; external document relationships and alternate style paths
 // are outside this deliberately narrow first reader.
 if(m.has("word/_rels/document.xml.rels")){
   let styleLinks=0;
   xml(await part(a,m,"word/_rels/document.xml.rels"),(t,s)=>{
     if(s.length===1&&(t.uri!==R||t.local!=="Relationships"))fail("relationship root");
     if(t.uri!==R||t.local!=="Relationship"||s.length!==2)return;
     if(attr(t,"TargetMode")==="External")fail("unsupported external relationship");
     if(attr(t,"Type")==="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles"){
       if(++styleLinks>1||!["styles.xml","/word/styles.xml"].includes(attr(t,"Target"))||!m.has("word/styles.xml"))fail("unsupported alternate styles");
     }
   });
 }
 // Text-only scope, never interpret layout, fields, tracked changes or linked
 // resources. Reject visibility controls even in unused styles (conservative).
 // This is not a Word renderer; it cannot claim rendered-visible text.
 const hidden = new Set(["vanish","webHidden","specVanish","hidden"]);
 if(m.has("word/styles.xml")){
   xml(await part(a,m,"word/styles.xml"),t=>{
     if(t.uri===W&&hidden.has(t.local))fail("unsupported hidden styles");
   });
 }
 const blocks=[];let cut;let para=0,table=0,row=0,cell=0,cellPara=0,buffer=null,anchor=null,chars=0,body=0;
 const direct=(n,k)=>n?.uri===W&&n.local===k;
 const disallowed = new Set(["del","moveFrom","ins","moveTo","altChunk","object","subDoc","sdt","drawing","pict","fldSimple","fldChar","instrText","hyperlink","gridSpan","vMerge","hMerge","tblpPr","customXml"]);
 const blockParents = new Set(["body","tc"]);
 xml(await part(a,m,"word/document.xml"),(t,s)=>{
   const w=t.uri===W,k=t.local,parent=s.at(-2);
   if(s.length===1&&(!w||k!=="document"))fail("Word root");
   if(w&&k==="body"){if(s.length!==2||!direct(parent,"document"))fail("unsupported body location");body++;}
   const inside=direct(s[1],"body");
   if(!inside)return;
   if(!w||hidden.has(k)||disallowed.has(k))fail("unsupported body construct");
   if(k==="tbl"){
     if(!direct(parent,"body"))fail("nested table");table++;row=0;cell=0;
   }
   if(k==="tr"){
     if(!direct(parent,"tbl"))fail("unsupported row");row++;cell=0;
   }
   if(k==="tc"){
     if(!direct(parent,"tr"))fail("unsupported cell");cell++;cellPara=0;
   }
   if(k==="p"){
     if(buffer!==null||parent?.uri!==W||!blockParents.has(parent.local))fail("unsupported paragraph");
     anchor=direct(parent,"tc")?"T"+table+"R"+row+"C"+cell+"P"+(++cellPara):"P"+(++para);
     buffer="";
   }
   if(k==="r"&&!direct(parent,"p"))fail("unsupported run");
   if(k==="t"&&(!direct(parent,"r")||buffer===null))fail("unsupported text");
   if(buffer!==null&&(k==="tab"||k==="br")&&direct(parent,"r"))buffer+=k==="tab"?"\t":"\n";
 },(t)=>{
   if(direct(t,"p")&&buffer!==null){
     if(buffer.trim()){
       chars+=buffer.length;
       if(chars>maxChars||blocks.length>=(limits?.blocks??500)){
         if(!limits||!blocks.length)fail("text limit");
         cut??={truncated:true,reason:chars>maxChars?"chars":"blocks",unreadFrom:anchor};
       }
       if(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(buffer))fail("invalid text");
       if(!cut)blocks.push({anchor,text:buffer});
     }
     buffer=null;anchor=null;
   }
 },(v,s)=>{
   if(buffer!==null&&direct(s.at(-1),"t")){
     buffer+=v;if(buffer.length>maxChars)fail("text limit");
   }
 },limits);
 if(body!==1||!blocks.length)fail("no readable body text");
 return {coverage:"body_text_only",blocks,...cut};
}

// Reused by the equally bounded XLSX worker; no change to Word parsing.
export {directory,part,xml,attr};
