// Deterministic synthetic RFC 5322 MIME and Outlook MSG/MS-OXMSG fixtures.
// No personal or external email content; the remote URI is deliberately invalid.
const from = "Synthetic Sender <sender@example.invalid>";
const to = "Synthetic Recipient <recipient@example.invalid>";
const attachment = Buffer.from("Synthetic attachment, no confidential content.\n","utf8");
export const mailAttachment = attachment;
export const unknownMailAttachment = Buffer.from("Synthetic unknown format attachment.\n");
export function makeMailPdf() {
  const body = "BT /F1 18 Tf 64 700 Td (Synthetic attached PDF) Tj ET";
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>","<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>","<< /Length "+Buffer.byteLength(body)+" >>\nstream\n"+body+"\nendstream",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>"];
  let text="%PDF-1.4\n",offsets=[0];
  objects.forEach((obj,i)=>{offsets.push(Buffer.byteLength(text));text+=(i+1)+" 0 obj\n"+obj+"\nendobj\n";});
  const xref=Buffer.byteLength(text);
  text+="xref\n0 "+offsets.length+"\n0000000000 65535 f \n"+offsets.slice(1).map(n=>String(n).padStart(10,"0")+" 00000 n \n").join("")+"trailer\n<< /Size "+offsets.length+" /Root 1 0 R >>\nstartxref\n"+xref+"\n%%EOF\n";
  return Buffer.from(text);
}
export function makeEml() {
  return Buffer.from([
    "From: "+from,"To: "+to,"Date: Thu, 24 Dec 2026 09:30:00 +0000","Subject: Synthetic EML preview",
    "Message-ID: <eml-fixture@example.invalid>","MIME-Version: 1.0",'Content-Type: multipart/mixed; boundary="outer"',"",
    "--outer",'Content-Type: multipart/alternative; boundary="inner"',"",
    "--inner","Content-Type: text/plain; charset=UTF-8","","Synthetic EML body.","--inner","Content-Type: text/html; charset=UTF-8","","<p>Synthetic EML body.</p><img src=\"https://external.invalid/tracker\"><script>window.top.location='https://external.invalid/never'</script><a href=\"https://external.invalid/link\">External link</a>","--inner--","--outer",'Content-Type: text/plain; name="note.txt"','Content-Disposition: attachment; filename="note.txt"',"Content-Transfer-Encoding: base64","",attachment.toString("base64"),"--outer",'Content-Type: application/pdf; name="report.pdf"','Content-Disposition: attachment; filename="report.pdf"',"Content-Transfer-Encoding: base64","",makeMailPdf().toString("base64"),"--outer",'Content-Type: application/octet-stream; name="info.dat"','Content-Disposition: attachment; filename="info.dat"',"Content-Transfer-Encoding: base64","",unknownMailAttachment.toString("base64"),"--outer",'Content-Type: application/pdf; name="broken.pdf"','Content-Disposition: attachment; filename="broken.pdf"',"Content-Transfer-Encoding: base64","",Buffer.from("Corrupted synthetic PDF").toString("base64"),"--outer--",""
  ].join("\r\n"),"utf8");
}
export function makeTwoAttachmentEml() {
  return Buffer.from(["From: "+from,"To: "+to,"Date: Thu, 24 Dec 2026 09:30:00 +0000","Subject: Synthetic mail with two attachments","MIME-Version: 1.0",'Content-Type: multipart/mixed; boundary="two"',"","--two","Content-Type: text/plain; charset=UTF-8","","Two actual attachments.","--two",'Content-Type: text/plain; name="note.txt"','Content-Disposition: attachment; filename="note.txt"',"Content-Transfer-Encoding: base64","",attachment.toString("base64"),"--two",'Content-Type: application/pdf; name="report.pdf"','Content-Disposition: attachment; filename="report.pdf"',"Content-Transfer-Encoding: base64","",makeMailPdf().toString("base64"),"--two--",""].join("\r\n"));
}
export function makeNoAttachmentEml() {
  return Buffer.from(["From: "+from,"To: "+to,"Date: Thu, 24 Dec 2026 09:30:00 +0000","Subject: Synthetic mail without attachments","Content-Type: text/plain; charset=UTF-8","","An email with no attachments.",""].join("\r\n"));
}
const FREE=0xffffffff, END=0xfffffffe, FAT=0xfffffffd, sector=512, mini=64;
const tagName=tag=>"__substg1.0_"+tag.toString(16).padStart(8,"0").toUpperCase();
const utf16=value=>Buffer.from(value+"\0","utf16le");
const variable=(tag,bytes)=>({tag,bytes});
const fixed=(tag,value)=>({tag,value});
function storage(name, props, root=false, recipients=0, attachments=0) {
  const header=root?32:8;
  const property=Buffer.alloc(header+props.length*16);
  if(root){property.writeUInt32LE(recipients,8);property.writeUInt32LE(attachments,12);property.writeUInt32LE(recipients,16);property.writeUInt32LE(attachments,20)}
  props.forEach((p,i)=>{const off=header+i*16;property.writeUInt32LE(p.tag,off);property.writeUInt32LE(6,off+4);
    if(p.bytes)property.writeUInt32LE(p.bytes.length,off+8);
    else if(typeof p.value==="bigint")property.writeBigUInt64LE(p.value,off+8);else property.writeUInt32LE(p.value,off+8);
  });
  return {name,type:root?5:1,children:[{name:"__properties_version1.0",type:2,bytes:property},...props.filter(p=>p.bytes).map(p=>({name:tagName(p.tag),type:2,bytes:p.bytes}))]};
}
export function makeMsg() {
  const epoch=BigInt(Date.parse("2026-12-24T09:30:00Z"))*10000n+116444736000000000n;
  const root=storage("Root Entry",[
    variable(0x001a001f,utf16("IPM.Note")),variable(0x0037001f,utf16("Synthetic MSG preview")),
    variable(0x0c1a001f,utf16("Synthetic Sender")),variable(0x0c1e001f,utf16("SMTP")),variable(0x0c1f001f,utf16("sender@example.invalid")),
    variable(0x0e04001f,utf16("Synthetic Recipient")),variable(0x1000001f,utf16("Synthetic MSG body.")),
    variable(0x007d001f,utf16("From: "+from+"\r\nTo: "+to+"\r\nDate: Thu, 24 Dec 2026 09:30:00 +0000\r\nSubject: Synthetic MSG preview\r\n")),
    fixed(0x00390040,epoch),
  ],true,1,1);
  root.children.push(storage("__recip_version1.0_#00000000",[
    fixed(0x0c150003,1),variable(0x3001001f,utf16("Synthetic Recipient")),variable(0x3002001f,utf16("SMTP")),variable(0x3003001f,utf16("recipient@example.invalid")),variable(0x39fe001f,utf16("recipient@example.invalid")),
  ]),storage("__attach_version1.0_#00000000",[
    fixed(0x37050003,1),fixed(0x0e200003,attachment.length),variable(0x3703001f,utf16(".txt")),variable(0x3704001f,utf16("note.txt")),variable(0x3707001f,utf16("note.txt")),variable(0x370e001f,utf16("text/plain")),variable(0x37010102,attachment),
  ]));
  // MS-CFB v3 directory, red/black sibling trees, FAT and MiniFAT streams.
  const entries=[];
  function register(node){node.id=entries.length;node.left=FREE;node.right=FREE;node.child=FREE;node.color=1;entries.push(node);for(const c of node.children??[])register(c);}
  register(root);
  function tree(children){const list=[...children].sort((a,b)=>a.name.length-b.name.length||a.name.toUpperCase().localeCompare(b.name.toUpperCase(),"en"));let deepest=0,levels=[];
    function branch(lo,hi,depth){if(lo>=hi)return FREE;const m=(lo+hi)>>1,n=list[m];levels.push([n,depth]);deepest=Math.max(deepest,depth);n.left=branch(lo,m,depth+1);n.right=branch(m+1,hi,depth+1);return n.id;}
    const id=branch(0,list.length,0);if(deepest>0)for(const [n,d] of levels)if(d===deepest)n.color=0;return id;
  }
  for(const n of entries)if(n.children?.length)n.child=tree(n.children);
  const miniParts=[],miniFat=[];
  for(const n of entries)if(n.type===2){n.start=miniFat.length;const count=Math.ceil(n.bytes.length/mini);for(let i=0;i<count;i++){miniFat.push(i===count-1?END:n.start+i+1);const part=Buffer.alloc(mini);n.bytes.copy(part,0,i*mini,(i+1)*mini);miniParts.push(part);}}
  const miniStream=Buffer.concat(miniParts);
  const dirCount=Math.ceil(entries.length/4),miniFatCount=Math.ceil(miniFat.length/128),miniStreamCount=Math.ceil(miniStream.length/sector);
  const miniFatStart=dirCount,miniStart=miniFatStart+miniFatCount,fatId=miniStart+miniStreamCount;
  if(fatId>=128)throw Error("Synthetic fixture size exceeds one FAT sector");
  const output=Buffer.alloc((fatId+2)*sector);
  const header=output.subarray(0,sector);Buffer.from("d0cf11e0a1b11ae1","hex").copy(header);
  header.writeUInt16LE(0x3e,24);header.writeUInt16LE(3,26);header.writeUInt16LE(0xfffe,28);header.writeUInt16LE(9,30);header.writeUInt16LE(6,32);
  header.writeUInt32LE(1,44);header.writeUInt32LE(0,48);header.writeUInt32LE(4096,56);
  header.writeUInt32LE(miniFatStart,60);header.writeUInt32LE(miniFatCount,64);header.writeUInt32LE(END,68);
  for(let i=76;i<512;i+=4)header.writeUInt32LE(FREE,i);header.writeUInt32LE(fatId,76);
  const getSector=id=>output.subarray((id+1)*sector,(id+2)*sector);
  const dirs=output.subarray(sector,(dirCount+1)*sector);
  for(const n of entries){const offset=n.id*128;const name=utf16(n.name);name.copy(dirs,offset);dirs.writeUInt16LE(name.length,offset+64);dirs[offset+66]=n.type;dirs[offset+67]=n.color;dirs.writeUInt32LE(n.left,offset+68);dirs.writeUInt32LE(n.right,offset+72);dirs.writeUInt32LE(n.child,offset+76);
    if(n===root){Buffer.from("0b0d020000000000c000000000000046","hex").copy(dirs,offset+80);dirs.writeUInt32LE(miniStart,offset+116);dirs.writeUInt32LE(miniStream.length,offset+120);}
    else if(n.type===2){dirs.writeUInt32LE(n.start,offset+116);dirs.writeUInt32LE(n.bytes.length,offset+120);}
  }
  const miniFatBuffer=output.subarray((miniFatStart+1)*sector,(miniStart+1)*sector);miniFatBuffer.fill(0xff);miniFat.forEach((id,i)=>miniFatBuffer.writeUInt32LE(id,i*4));miniStream.copy(output,(miniStart+1)*sector);
  const fatSector=getSector(fatId);fatSector.fill(0xff);function chain(start,count){for(let i=0;i<count;i++)fatSector.writeUInt32LE(i===count-1?END:start+i+1,(start+i)*4);}
  chain(0,dirCount);chain(miniFatStart,miniFatCount);chain(miniStart,miniStreamCount);fatSector.writeUInt32LE(FAT,fatId*4);
  return output;
}
