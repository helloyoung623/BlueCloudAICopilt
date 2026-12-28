// Figma 14322:23763: TXT/MD share the document glyph, while HTML alone is code.
// Keep the existing native card and list slots; all category resolution is shared.
type FileType = "doc" | "table" | "slide" | "pdf" | "code" | "image" | "email" | "other";
const cardIcons: Record<FileType,string> = {
  doc:"attachment-word.svg", table:"attachment-excel.svg", slide:"fe2e1.svg", pdf:"attachment-pdf.svg",
  code:"03e9e.svg", image:"file-type-image.svg", email:"attachment-email.svg", other:"select-file-other.svg",
};
const listIcons: Record<FileType,string> = {
  doc:"file-type-doc.svg", table:"file-type-table.svg", slide:"file-type-slide.svg", pdf:"18532.svg",
  code:"file-type-code.svg", image:"file-type-image.svg", email:"file-type-email.svg", other:"file-type-other.svg",
};
export const ATTACHMENT_CARD_ICON_NAMES = [...new Set(Object.values(cardIcons))];
function category(extension: string): FileType {
  const ext=extension.toLowerCase();
  if (["doc","docx","txt","md"].includes(ext)) return "doc";
  if (["xls","xlsx","csv"].includes(ext)) return "table";
  if (["ppt","pptx"].includes(ext)) return "slide";
  if (ext==="pdf") return "pdf";
  if (ext==="html") return "code";
  if (["png","jpeg","jpg","webp"].includes(ext)) return "image";
  if (["eml","msg"].includes(ext)) return "email";
  return "other";
}
export function getAttachmentIcon(extension: string, size:24|32=32) {
  return "/assets/"+(size===24?listIcons:cardIcons)[category(extension)];
}
export function getAttachmentIconName(extension:string,size:24|32=32) {
  return getAttachmentIcon(extension,size).slice("/assets/".length,-".svg".length);
}
