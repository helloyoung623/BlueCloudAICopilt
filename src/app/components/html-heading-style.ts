// Shared Figma HTML heading specification (2759:15863). This is independent
// of the public product UI typography scale.
export function htmlHeadingStyle(scope: string) {
  return `
${scope} h1,${scope} h2,${scope} h3,${scope} h4,${scope} h5,${scope} h6{
  color:var(--bc-content-primary);font-family:var(--app-font-sans);margin:0;
}
/* 标题层级严格按 Figma 2759:15863：26/24/22/20/18/16，上边距 24/24/24/16/16/16 */
${scope} h1{font-size:26px;line-height:34px;font-weight:600;margin-top:24px}
${scope} h2{font-size:24px;line-height:32px;font-weight:600;margin-top:24px}
${scope} h3{font-size:22px;line-height:30px;font-weight:600;margin-top:24px}
${scope} h4{font-size:20px;line-height:28px;font-weight:var(--font-weight-medium);margin-top:16px}
${scope} h5{font-size:18px;line-height:26px;font-weight:var(--font-weight-medium);margin-top:16px}
${scope} h6{font-size:16px;line-height:24px;font-weight:var(--font-weight-medium);margin-top:16px}
/* 正文之后的标题必须留白；避免模型把小节标题紧跟在引导句后面时“挨在一起” */
${scope} p+h1,${scope} p+h2,${scope} p+h3{margin-top:24px}
${scope} p+h4,${scope} p+h5,${scope} p+h6{margin-top:16px}
${scope}>:first-child,${scope} blockquote>:first-child{margin-top:0}
`;
}
