export function isOtherOption(option) {
  return /^其[他它](?:选项|补充(?:内容|说明|问题)?|内容|[（(]请(?:填写|说明|注明)(?:具体内容)?[）)])?$/.test(option.trim())
}
