import {directory,part,xml,attr} from './docx-material-extract.mjs';
const S="http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const R="http://schemas.openxmlformats.org/package/2006/relationships";
const O="http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const CT="http://schemas.openxmlformats.org/package/2006/content-types";
const typeBase="application/vnd.openxmlformats-officedocument.spreadsheetml.";
const fail=s=>{throw Error(s)};
const is=(t,k)=>t?.uri===S&&t.local===k;
const rId=t=>Object.values(t.attributes).find(a=>a.local==="id"&&a.uri===O)?.value;
const positive=s=>typeof s==="string"&&/^[1-9]\d{0,6}$/.test(s)?Number(s):fail("invalid index");
const flag=s=>s===undefined||s==="0"||s==="false"?false:s==="1"||s==="true"?true:fail("invalid flag");
const clean=s=>typeof s==="string"&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(s);
function rels(text){
 const out=new Map();
 xml(text,(t,s)=>{
  if(s.length===1){if(t.uri!==R||t.local!=="Relationships")fail("relationship root");return}
  if(s.length!==2||t.uri!==R||t.local!=="Relationship")fail("relationship structure");
  const id=attr(t,"Id"),type=attr(t,"Type"),target=attr(t,"Target"),mode=attr(t,"TargetMode");
  if(!id||!type||!target||out.has(id))fail("invalid relationship");
  if(mode!==undefined&&mode!=="Internal")fail("unsupported external relationship");
  out.set(id,{type,target});
 });
 return out
}
function contentTypes(text){
 const out=new Map();
 xml(text,(t,s)=>{
  if(s.length===1){if(t.uri!==CT||t.local!=="Types")fail("content root");return}
  if(s.length!==2||t.uri!==CT||!["Default","Override"].includes(t.local))fail("content structure");
  const type=attr(t,"ContentType");
  if(!type||/macroenabled|vba|activex|oleobject/i.test(type))fail("unsupported active content");
  if(t.local==="Override"){
   const part=attr(t,"PartName");
   if(!part?.startsWith("/")||out.has(part))fail("invalid part type");
   out.set(part,type)
  }
 });
 return out
}
function workbook(text){
 const names=new Set(),ids=new Set(),sheetIds=new Set(),sheets=[];
 xml(text,(t,s)=>{
  if(s.length===1&&(!is(t,"workbook")))fail("workbook root");
  if(t.uri!==S)fail("unsupported workbook namespace");
  if(["externalReferences","externalReference","oleSize","pivotCaches","webPublishing","customWorkbookViews"].includes(t.local))fail("unsupported workbook construct");
  if(is(t,"sheet")){
   if(s.length!==3||!is(s[1],"sheets"))fail("sheet location");
   const name=attr(t,"name"),id=rId(t),sheetId=positive(attr(t,"sheetId")),state=attr(t,"state")??"visible";
   if(!name||name.length>31||/[\[\]:/\\?*\x00-\x1f]/u.test(name)||!id||names.has(name.toLowerCase())||ids.has(id)||sheetIds.has(sheetId)||!["visible","hidden","veryHidden"].includes(state))fail("invalid sheet");
   names.add(name.toLowerCase());ids.add(id);sheetIds.add(sheetId);sheets.push({name,id,state});
  }
 });
 if(!sheets.length||sheets.length>128)fail("sheet count");
 return sheets
}
function sharedStrings(text,limits){
 const strings=[];let current=null;
 xml(text,(t,s)=>{
  if(s.length===1&&!is(t,"sst"))fail("shared strings root");
  if(t.uri!==S)fail("unsupported shared strings namespace");
  if(is(t,"si")){
   if(s.length!==2||current!==null||strings.length>=(limits?.strings??1000))fail("shared string limit");
   current="";
  }
 },(t)=>{if(is(t,"si")){strings.push(current);current=null}},(value,s)=>{
 const last=s.at(-1),parent=s.at(-2);
 if(current!==null&&is(last,"t")&&(is(parent,"si")||is(parent,"r")&&is(s.at(-3),"si"))){
  if(!clean(value)||current.length+value.length>12000)fail("shared string limit");current+=value
 }
 },limits);
 return strings
}
function columnNumber(letters){let n=0;for(const ch of letters)n=n*26+ch.charCodeAt(0)-64;return n}
function scalar(c,strings){
 if(c.formula&&c.inline!==null)fail("unsupported formula representation");
 if(c.formula&&(c.value===null||c.value===""))return {kind:"unknown",formulaCache:"missing"};
 if(c.type==="inlineStr"){
  if(c.value!==null||c.inline===null)fail("invalid inline string");
  if(!c.inline.trim())return null;
  if(!clean(c.inline))fail("invalid cell text");return {kind:"text",value:c.inline};
 }
 if(c.inline!==null)fail("invalid inline string");
 if(c.value===null||c.value==="")return null;
 let kind,value=c.value;
 if(c.type==="s"){
  if(!/^(?:0|[1-9]\d{0,3})$/.test(value)||Number(value)>=strings.length)fail("invalid shared string index");
  value=strings[Number(value)];kind="text";if(!value.trim()&&!c.formula)return null;
 }else if(c.type==="str"){kind="text";}
 else if(c.type==="n"){
  if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)||!Number.isFinite(Number(value)))fail("invalid numeric value");
  kind="number";
 }else if(c.type==="b"){if(!["0","1"].includes(value))fail("invalid boolean");kind="boolean";}
 else if(c.type==="e"){if(!value.startsWith("#")||value.length>32)fail("invalid error");kind="error";}
 else fail("unsupported cell type");
 if(!clean(value)||value.length>12000)fail("invalid cell text");
 return {kind,value,...(c.formula?{formulaCache:"stored"}:{})}
}
function worksheet(text,strings,budget,sheet){
 const {limits}=budget;
 const cells=[],hiddenColumns=[],columnRanges=[];let row=0,lastCol=0,cell=null,rowHidden=false,hiddenRows=0,hiddenCells=0,sheetData=0;
 xml(text,(t,s)=>{
  if(s.length===1&&!is(t,"worksheet"))fail("worksheet root");
  if(t.uri!==S)fail("unsupported worksheet namespace");
  if(["hyperlinks","drawing","legacyDrawing","legacyDrawingHF","oleObjects","controls","tableParts","pivotTableParts","extLst","mergeCells"].includes(t.local))fail("unsupported worksheet construct");
  if(is(t,"sheetFormatPr")&&flag(attr(t,"zeroHeight")))fail("unsupported default hidden rows");
  if(is(t,"col")){
   if(s.length!==3||!is(s[1],"cols")||sheetData)fail("column structure");
   const min=positive(attr(t,"min")),max=positive(attr(t,"max"));if(max<min||max>16384)fail("column range");
   if(columnRanges.some(([a,b])=>min<=b&&max>=a))fail("ambiguous column range");
   columnRanges.push([min,max]);
   if(flag(attr(t,"hidden")))hiddenColumns.push([min,max]);
  }
  if(is(t,"sheetData")){if(s.length!==2||++sheetData!==1)fail("sheet data location")}
  if(is(t,"row")){
   if(s.length!==3||!is(s[1],"sheetData"))fail("row location");
   const n=positive(attr(t,"r"));if(n<=row||n>1048576)fail("row order");
   row=n;lastCol=0;rowHidden=flag(attr(t,"hidden"));if(rowHidden)hiddenRows++;
  }
  if(is(t,"c")){
   if(s.length!==4||!is(s[2],"row")||cell)fail("cell location");
   const address=attr(t,"r"),m=/^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(address??"");
   if(!m||Number(m[2])!==row)fail("cell address");
   const col=columnNumber(m[1]);if(col<=lastCol||col>16384)fail("column order");lastCol=col;
   const hidden=rowHidden||hiddenColumns.some(([a,b])=>col>=a&&col<=b);
   cell={address,col,hidden,type:attr(t,"t")??"n",value:null,formula:false,inline:null};
  }
  if(cell&&s.length===5){
   if(is(t,"v")){if(cell.value!==null)fail("duplicate value");cell.value=""}
   else if(is(t,"f")){if(cell.formula)fail("duplicate formula");cell.formula=true}
   else if(is(t,"is")){if(cell.inline!==null)fail("duplicate inline string");cell.inline=""}
   else fail("unsupported cell construct");
  }
 },t=>{
  if(is(t,"c")){
   if(!cell)fail("invalid cell");
   if(cell.hidden){hiddenCells++;cell=null;return}
   const value=scalar(cell,strings);
   if(value){
    if(row>(limits?.rows??200)||cell.col>(limits?.columns??40)||++budget.cells>(limits?.cells??500)){
      if(!limits)fail("visible cell limit");
      budget.cut??={truncated:true,reason:"cells",unreadFrom:{sheet,cell:cell.address}};
    }
    budget.chars+=(value.value?.length??0);
    if(budget.chars>budget.maxChars){
      if(!limits)fail("text limit");
      budget.cut??={truncated:true,reason:"chars",unreadFrom:{sheet,cell:cell.address}};
    }
    if(!budget.cut)cells.push({address:cell.address,...value})
   }
   cell=null;
  }
 },(value,s)=>{
  if(!cell||cell.hidden)return;
  if(s.length===5&&is(s.at(-1),"v"))cell.value+=value;
  else if(cell.inline!==null&&is(s.at(-1),"t")&&(s.length===6&&is(s.at(-2),"is")||s.length===7&&is(s.at(-2),"r")&&is(s.at(-3),"is")))cell.inline+=value;
  if((cell.value?.length??0)>12000||(cell.inline?.length??0)>12000)fail("cell text limit");
 },limits);
 if(sheetData!==1)fail("missing sheet data");
 return {cells,excludedHidden:{rows:hiddenRows,columnRanges:hiddenColumns.length,cells:hiddenCells}}
}
export async function readXlsx(a,maxChars=12000,limits){
 if(!Number.isInteger(maxChars)||maxChars<1||maxChars>(limits?.chars??12000))fail("text limit");
 const dir=directory(a,limits),selected=new Set();let selectedBytes=0;
 const read=async name=>{
  if(!selected.has(name)){selected.add(name);selectedBytes+=dir.get(name)?.us??0}
  if(selectedBytes>(limits?.selected??512*1024))fail("selected XML limit");
  return part(a,dir,name);
 };
 const types=contentTypes(await read("[Content_Types].xml"));
 if(types.get("/xl/workbook.xml")!==typeBase+"sheet.main+xml")fail("not XLSX");
 const root=rels(await read("_rels/.rels"));
 const office=[...root.values()].filter(r=>r.type===O+"/officeDocument");
 if(office.length!==1||!["xl/workbook.xml","/xl/workbook.xml"].includes(office[0].target))fail("unsupported workbook relationship");
 const sheets=workbook(await read("xl/workbook.xml"));
 const relationships=rels(await read("xl/_rels/workbook.xml.rels"));
 const visible=sheets.filter(s=>s.state==="visible");
 if(!visible.length||visible.length>(limits?.sheets??5))fail("visible sheet limit");
 const stringRel=[...relationships.values()].filter(r=>r.type===O+"/sharedStrings");
 if(stringRel.length>1)fail("sharedStrings ambiguity");
 let strings=[];
 if(stringRel.length){
  if(!["sharedStrings.xml","/xl/sharedStrings.xml"].includes(stringRel[0].target)||types.get("/xl/sharedStrings.xml")!==typeBase+"sharedStrings+xml")fail("unsupported sharedStrings relationship");
  strings=sharedStrings(await read("xl/sharedStrings.xml"),limits);
 }
 // Validate the package identity of hidden sheets too, but never inflate
 // their worksheet data. Ambiguous paths cannot turn a hidden sheet visible.
 const sheetPaths=new Map(),paths=new Set();
 for(const s of sheets){
  const link=relationships.get(s.id);const m=/^(?:\/xl\/)?(worksheets\/[A-Za-z0-9_-]+\.xml)$/.exec(link?.target??"");
  if(link?.type!==O+"/worksheet"||!m)fail("unsupported worksheet relationship");
  const path="xl/"+m[1];
  if(paths.has(path)||types.get("/"+path)!==typeBase+"worksheet+xml"||!dir.has(path))fail("ambiguous worksheet");
  paths.add(path);sheetPaths.set(s.id,path);
 }
 const results=[],budget={cells:0,chars:0,maxChars,limits};
 for(const s of visible){
  const path=sheetPaths.get(s.id),relPath=path.replace(/\/([^/]+)$/,"/_rels/$1.rels");
  if(dir.has(relPath))fail("unsupported worksheet link");
  results.push({name:s.name,...worksheet(await read(path),strings,budget,s.name)});
 }
 if(!results.some(s=>s.cells.length))fail(budget.cut?"visible cell limit":"no readable cells");
 return {coverage:"visible_cells_only",formulaPolicy:"stored_cache_may_be_stale_no_recalculation",excludedHiddenSheets:sheets.length-visible.length,sheets:results,...budget.cut};
}
