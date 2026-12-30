import { materialPdfLimits } from "../src/app/chat/material-capacity.mjs";
// Strict current-turn PDF text-layer metadata and evidence projection. This
// validates the submitted page text, not the provenance of original PDF bytes
// (they are never uploaded). File/page text and names are untrusted data.
const plain=value=>typeof value==='string'&&Boolean(value.trim())&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(value)
const exactKeys=(object,keys)=>!!object&&typeof object==='object'&&!Array.isArray(object)&&Object.keys(object).every(key=>keys.includes(key))
export function validatePdfMaterial(item,remaining){
  const pdf=item?.pdf
  if(!/\.pdf$/i.test(item?.name??'')||/[\\/]/u.test(item.name)||item.text!==undefined||item.error!==undefined
      ||!exactKeys(pdf,['pageCount','pages','coverage','reason','unreadFrom'])||!Number.isSafeInteger(pdf.pageCount)||pdf.pageCount<1||pdf.pageCount>Number.MAX_SAFE_INTEGER
      ||!Array.isArray(pdf.pages)||!pdf.pages.length||pdf.pages.length>Math.min(pdf.pageCount,materialPdfLimits.pages))return null
  let chars=0,textPages=0
  const pages=[]
  for(const [index,page] of pdf.pages.entries()){
    if(!exactKeys(page,['page','status','text'])||page.page!==index+1)return null
    if(page.status==='text'){
      if(!plain(page.text))return null
      chars+=page.text.length;textPages++
      if(chars>Math.min(12000,remaining))return null
      pages.push({page:page.page,status:'text',text:page.text})
    }else{
      if(!['no_text','unreadable'].includes(page.status)||page.text!==undefined)return null
      pages.push({page:page.page,status:page.status})
    }
  }
  if(!textPages)return null
  if(pdf.coverage==='complete'){
    if(pdf.reason!=='text_only'||pdf.unreadFrom!==undefined||pages.length!==pdf.pageCount||textPages!==pdf.pageCount)return null
  }else if(pdf.coverage==='partial'){
    if(pdf.reason==='some_pages_unreadable'){
      if(pdf.unreadFrom!==undefined||pages.length!==pdf.pageCount||textPages===pdf.pageCount)return null
    }else if(['items','chars','pages'].includes(pdf.reason)){
      if(pdf.unreadFrom!==pages.length+1||pdf.unreadFrom>pdf.pageCount||(pdf.reason==='pages'&&pages.length!==materialPdfLimits.pages))return null
    }else return null
  }else return null
  return {chars,pdf:{pageCount:pdf.pageCount,pages,coverage:pdf.coverage,reason:pdf.reason,...(pdf.unreadFrom===undefined?{}:{unreadFrom:pdf.unreadFrom})}}
}

const materialLabel=doc=>`「${doc.name}」(${doc.source==='project'?'项目资料':'附件'})`
export function pdfCoverageNotes(documents){
  return documents.filter(doc=>doc.pdf).map(doc=>{
    const {pageCount,pages,unreadFrom}=doc.pdf
    const readable=pages.filter(page=>page.status==='text').map(page=>page.page).join('、')
    const unread=pages.filter(page=>page.status!=='text').map(page=>page.page).join('、')
    return `${materialLabel(doc)}：物理页 ${readable}（共 ${pageCount} 页）取得文字层；未进行 OCR 或版式、图表还原。${unread?`物理页 ${unread} 无可读文字或未能读取。`:''}${unreadFrom?`受读取上限限制，第 ${unreadFrom} 页至最后一页未完成读取。`:''}`
  })
}
export function pdfModelInput(documents){
  return documents.map((doc,index)=>({documentIndex:index+1,name:doc.name,source:doc.source,...(doc.pdf?{pdf:doc.pdf}:{text:doc.text})}))
}

// Quote verification proves only literal provenance in this turn's submitted
// text layer. It is not proof of the model's interpretation/entire answer.
export function verifiedPdfAnswer(raw,documents){
  if(typeof raw!=='string'||raw.length>30000)return {valid:false,quotes:[]}
  let value;try{const cleaned=raw.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i,'$1');value=JSON.parse(cleaned)}catch{return {valid:false,quotes:[]}}
  if(!exactKeys(value,['answer','evidence'])||!plain(value.answer)||value.answer.length>6000||!Array.isArray(value.evidence)||value.evidence.length<1||value.evidence.length>12)return {valid:false,quotes:[]}
  // Page labels are rendered from the validated evidence only, not invented
  // in the free-form model analysis.
  const quotes=[],seen=new Set();let valid=!/(?:第\s*[0-9一二三四五六七八九十百]+\s*页|\b(?:page|p\.)\s*\d+)/iu.test(value.answer)
  for(const evidence of value.evidence){
    if(!exactKeys(evidence,['documentIndex','page','quote'])||!Number.isSafeInteger(evidence.documentIndex)||evidence.documentIndex<1||evidence.documentIndex>documents.length
        ||!plain(evidence.quote)||evidence.quote.length>400){valid=false;continue}
    const doc=documents[evidence.documentIndex-1]
    const page=doc.pdf?doc.pdf.pages.find(p=>p.page===evidence.page&&p.status==='text'):null
    const text=doc.pdf?page?.text:evidence.page===null?doc.text:null
    if(typeof text!=='string'||!text.includes(evidence.quote)){valid=false;continue}
    const id=JSON.stringify([evidence.documentIndex,evidence.page,evidence.quote])
    if(!seen.has(id)){seen.add(id);quotes.push(`${materialLabel(doc)}${doc.pdf?`，物理第 ${page.page} 页`:''}：${evidence.quote}`)}
  }
  // Never show an unsupported interpretation on a failed verification. Even
  // an accepted answer is explicitly labelled as model analysis, not proof.
  return {valid:valid&&quotes.length>0,answer:value.answer,quotes}
}
