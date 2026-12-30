// Explicit file delivery intent only. The locator is never authorization;
// the server independently verifies the already saved current user operation.
export const requestsDataMarkdownFile=text=>/(?:生成|导出|制作|输出|保存|写成|整理成).{0,20}(?:Markdown|\.md\b|\bMD\b)/iu.test(String(text??''))
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
export function dataTaskExportRequest({text,owner,demo,operationUnconfirmed,conversationId,operationId}){
  return requestsDataMarkdownFile(text)&&uuid.test(owner??'')&&demo===false&&operationUnconfirmed!==true
    &&Number.isSafeInteger(conversationId)&&conversationId>0&&uuid.test(operationId??'')
    ?{conversationId,operationId}:undefined
}

export const hasExplicitDataArray=text=>!/https?:\/\//i.test(String(text??''))&&/\[\s*[-+]?\d+(?:\.\d+)?\s*(?:[,，]\s*[-+]?\d+(?:\.\d+)?\s*){2,}\]/u.test(String(text??''))
export function dataTaskOperationRequest({text,structuredData,owner,demo,operationUnconfirmed,conversationId,operationId}){
  return (structuredData===true||hasExplicitDataArray(text))&&uuid.test(owner??'')&&demo===false&&operationUnconfirmed!==true
    &&Number.isSafeInteger(conversationId)&&conversationId>0&&uuid.test(operationId??'')
    ?{conversationId,operationId}:undefined
}
