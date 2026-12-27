import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {zipSync,strToU8}=createRequire(require.resolve('docx'))('fflate');
const S='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const R='http://schemas.openxmlformats.org/package/2006/relationships';
const O='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT='http://schemas.openxmlformats.org/package/2006/content-types';
const T='application/vnd.openxmlformats-officedocument.spreadsheetml.';
const ov=(path,type)=>'<Override PartName="/'+path+'" ContentType="'+T+type+'+xml"/>';
const rel=(id,type,target,extra='')=>'<Relationship Id="'+id+'" Type="'+O+'/'+type+'" Target="'+target+'" '+extra+'/>';
const rs=(...children)=>'<Relationships xmlns="'+R+'">'+children.join('')+'</Relationships>';
const sheet=(body,cols='')=>'<worksheet xmlns="'+S+'">'+cols+'<sheetData>'+body+'</sheetData></worksheet>';
const r=(n,body,extra='')=>'<row r="'+n+'" '+extra+'>'+body+'</row>';
const c=(addr,body,type='n')=>'<c r="'+addr+'" t="'+type+'">'+body+'</c>';
const inline=(addr,text)=>c(addr,'<is><t>'+text+'</t></is>','inlineStr');
const visible=sheet(r(1,inline('A1','合成营收')+c('B1','<v>0</v>','s')+c('C1','<f>10+20</f><v>999</v>')+c('D1','<f>10+20</f>')+c('E1','<v>1</v>','b')+c('F1','<v>#N/A</v>','e')+inline('G1','HIDDEN COLUMN SECRET'))+r(2,inline('A2','HIDDEN ROW SECRET'),'hidden="1"')+r(4,c('B4','<v>001.50</v>')),'<cols><col min="7" max="7" hidden="1"/></cols>');
const entries={
 '[Content_Types].xml':'<Types xmlns="'+CT+'">'+ov('xl/workbook.xml','sheet.main')+ov('xl/worksheets/sheet1.xml','worksheet')+ov('xl/worksheets/sheet2.xml','worksheet')+ov('xl/worksheets/sheet3.xml','worksheet')+ov('xl/sharedStrings.xml','sharedStrings')+'</Types>',
 '_rels/.rels':rs(rel('rId1','officeDocument','xl/workbook.xml')),
 'xl/workbook.xml':'<workbook xmlns="'+S+'" xmlns:r="'+O+'"><sheets><sheet name="销售" sheetId="1" r:id="rId1"/><sheet name="不读取" sheetId="2" state="veryHidden" r:id="rId2"/><sheet name="汇总" sheetId="3" r:id="rId3"/></sheets></workbook>',
 'xl/_rels/workbook.xml.rels':rs(rel('rId1','worksheet','worksheets/sheet1.xml'),rel('rId2','worksheet','worksheets/sheet2.xml'),rel('rId3','worksheet','/xl/worksheets/sheet3.xml'),rel('rId4','sharedStrings','sharedStrings.xml')),
 'xl/sharedStrings.xml':'<sst xmlns="'+S+'"><si><r><t>实际共享</t></r><r><t>字符串</t></r></si><si><t>UNREFERENCED SECRET</t></si></sst>',
 'xl/worksheets/sheet1.xml':visible,
 'xl/worksheets/sheet2.xml':sheet(r(1,inline('A1','HIDDEN SHEET SECRET'))),
 'xl/worksheets/sheet3.xml':sheet(r(3,inline('B3','汇总资料'))),
};
const make=(overrides={},level=6)=>zipSync(Object.fromEntries(Object.entries({...entries,...overrides}).map(([k,v])=>[k,strToU8(v)])),{level});
export const valid=make();
export const expected={
 coverage:'visible_cells_only',
 formulaPolicy:'stored_cache_may_be_stale_no_recalculation',
 excludedHiddenSheets:1,
 sheets:[
  {name:'销售',cells:[
   {address:'A1',kind:'text',value:'合成营收'},
   {address:'B1',kind:'text',value:'实际共享字符串'},
   {address:'C1',kind:'number',value:'999',formulaCache:'stored'},
   {address:'D1',kind:'unknown',formulaCache:'missing'},
   {address:'E1',kind:'boolean',value:'1'},
   {address:'F1',kind:'error',value:'#N/A'},
   {address:'B4',kind:'number',value:'001.50'},
  ],excludedHidden:{rows:1,columnRanges:1,cells:2}},
  {name:'汇总',cells:[{address:'B3',kind:'text',value:'汇总资料'}],excludedHidden:{rows:0,columnRanges:0,cells:0}},
 ],
};
export const negatives=[
 ['truncated',valid.subarray(0,-3)],
 ['oversize',new Uint8Array(65537)],
 ['wrong A1 row',make({'xl/worksheets/sheet1.xml':sheet(r(1,inline('A2','wrong')))})],
 ['duplicate A1',make({'xl/worksheets/sheet1.xml':sheet(r(1,inline('A1','first')+inline('A1','second')))})],
 ['visible row limit',make({'xl/worksheets/sheet1.xml':sheet(r(201,inline('A201','limit')))})],
 ['visible column limit',make({'xl/worksheets/sheet1.xml':sheet(r(1,inline('AO1','limit')))})],
 ['bad shared index',make({'xl/worksheets/sheet1.xml':sheet(r(1,c('A1','<v>9</v>','s')))})],
 ['macro content type',make({'[Content_Types].xml':entries['[Content_Types].xml'].replace(T+'sheet.main+xml','application/vnd.ms-excel.sheet.macroEnabled.main+xml')})],
 ['external relationship',make({'xl/_rels/workbook.xml.rels':entries['xl/_rels/workbook.xml.rels'].replace('Target="worksheets/sheet1.xml"','Target="https://example.invalid/data.xml" TargetMode="External"')})],
 ['DTD rejected',make({'xl/worksheets/sheet1.xml':'<!DOCTYPE worksheet>'+entries['xl/worksheets/sheet1.xml']})],
 ['unsupported merged layout',make({'xl/worksheets/sheet1.xml':entries['xl/worksheets/sheet1.xml'].replace('</worksheet>','<mergeCells><mergeCell ref="A1:B1"/></mergeCells></worksheet>')})],
 ['unknown entity',make({'xl/worksheets/sheet1.xml':sheet(r(1,inline('A1','&nbsp;')))})],
 ['ambiguous hidden worksheet path',make({'xl/_rels/workbook.xml.rels':entries['xl/_rels/workbook.xml.rels'].replace('Target="worksheets/sheet2.xml"','Target="worksheets/sheet1.xml"')})],
 ['text limit',make({'xl/worksheets/sheet1.xml':sheet(r(1,inline('A1','a'.repeat(12001))))})],
];

export const unknownOnly=make({'xl/worksheets/sheet1.xml':sheet(r(1,c('A1','<f>10+20</f>'))),'xl/worksheets/sheet3.xml':sheet(r(3,c('B3','<f>1+2</f>')))})
export const otherProject=make({'xl/worksheets/sheet1.xml':sheet(r(1,inline('A1','OTHER PROJECT SECRET')))})
export const busy=make({'xl/worksheets/sheet1.xml':sheet(Array.from({length:150},(_,i)=>r(i+1,inline('A'+(i+1),'合成忙碌单元'+i)+inline('B'+(i+1),'合成测试内容'+i)+inline('C'+(i+1),'合成边界数据'+i))).join(''))})
