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
  const font = css.getPropertyValue("--app-font-sans").trim();
  if (font && !/[;{}<>]/.test(font)) declarations.push("--app-font-sans:" + font);
  return declarations.join(";");
}
