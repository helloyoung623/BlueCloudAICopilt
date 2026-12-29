// An opaque-origin preview frame cannot inherit custom properties from the host.
// Copy only the app-owned, resolved design tokens required by email presentation.
const MAIL_COLOR_TOKENS = [
  "--bc-content-primary", "--bc-content-secondary", "--bc-content-tertiary",
  "--bc-bg-gray-container", "--bc-bg-gray-default", "--bc-bg-gray-hover",
  "--bc-line-gray-light", "--bc-line-gray-default", "--bc-functional-link-default",
  "--bc-functional-link-hover", "--bc-functional-warning-default", "--bc-functional-warning-low",
] as const;

export function previewThemeDeclarations(element: Element = document.documentElement): string {
  const css = getComputedStyle(element);
  const declarations: string[] = [];
  for (const key of MAIL_COLOR_TOKENS) {
    const value = css.getPropertyValue(key).trim();
    // Only CSS colors from the centralized palette are allowed in the srcdoc.
    if (/^(?:#[0-9a-f]{3,8}|rgba?\([0-9.,% /]+\))$/i.test(value) && CSS.supports("color", value)) {
      declarations.push(key + ":" + value);
    }
  }
  const dimensions = ["--bc-radius-none", "--bc-radius-r1", "--bc-radius-r2", "--bc-radius-r3", "--bc-radius-r4", "--bc-radius-r5", "--bc-radius-r6", "--bc-radius-r7", "--bc-radius-full", "--bc-space-none", "--bc-space-s1", "--bc-space-s2", "--bc-space-s3", "--bc-space-s4", "--bc-space-s5", "--bc-space-s6", "--bc-space-s7", "--bc-space-s8", "--bc-space-s9", "--bc-font-size-default-s1", "--bc-font-size-default-s2", "--bc-font-size-default-s3", "--bc-font-size-default-s4", "--bc-font-size-default-s5", "--bc-font-size-default-s6", "--bc-font-size-default-s7", "--bc-line-height-default-h1", "--bc-line-height-default-h2", "--bc-line-height-default-h3", "--bc-line-height-default-h4", "--bc-line-height-default-h5", "--bc-line-height-default-h6", "--bc-line-height-default-t7", "--bc-font-size-number-s1", "--bc-font-size-number-s2", "--bc-font-size-number-s3", "--bc-font-size-number-s4", "--bc-font-size-number-s5", "--bc-font-size-number-s6", "--bc-font-size-number-s7", "--bc-line-height-number-h1", "--bc-line-height-number-h2", "--bc-line-height-number-h3", "--bc-line-height-number-h4", "--bc-line-height-number-h5", "--bc-line-height-number-h6", "--bc-line-height-number-h7"] as const;
  for (const key of dimensions) {
    const value = css.getPropertyValue(key).trim();
    if (/^\d+(?:\.\d+)?px$/.test(value)) declarations.push(key + ":" + value);
  }
  const font = css.getPropertyValue("--app-font-sans").trim();
  if (font && !/[;{}<>]/.test(font)) declarations.push("--app-font-sans:" + font);
  return declarations.join(";");
}
