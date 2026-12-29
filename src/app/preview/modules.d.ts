declare module "virtual:preview/*" {
  const code: string;
  export default code;
}

declare module "virtual:preview/manifest" {
  const urls: Partial<Record<"image" | "pdf" | "docx" | "pptx" | "xlsx" | "email", string>>;
  export default urls;
}
