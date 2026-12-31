import type { ImgHTMLAttributes } from "react";
import { BundledIcon, iconData } from "./bundled-icon";
import { SystemIcon } from "./system-icon";
import asset0 from "/assets/attachment-word.svg?raw";
import asset1 from "/assets/attachment-excel.svg?raw";
import asset2 from "/assets/fe2e1.svg?raw";
import asset3 from "/assets/attachment-pdf.svg?raw";
import asset4 from "/assets/03e9e.svg?raw";
import asset5 from "/assets/file-type-image.svg?raw";
import asset6 from "/assets/attachment-email.svg?raw";
import asset7 from "/assets/select-file-other.svg?raw";
import asset8 from "/assets/attachment-loading.svg?raw";
import asset9 from "/assets/attachment-remove-hover.svg?raw";
import asset10 from "/assets/attachment-remove.svg?raw";

// Known formats and upload states only; actual user thumbnails/data use normal URLs.
const icons: Readonly<Record<string, string>> = {
  "/assets/attachment-word.svg": asset0,
  "/assets/attachment-excel.svg": asset1,
  "/assets/fe2e1.svg": asset2,
  "/assets/attachment-pdf.svg": asset3,
  "/assets/03e9e.svg": asset4,
  "/assets/file-type-image.svg": asset5,
  "/assets/attachment-email.svg": asset6,
  "/assets/select-file-other.svg": asset7,
  "/assets/attachment-loading.svg": asset8,
  "/assets/attachment-remove-hover.svg": asset9,
  "/assets/attachment-remove.svg": asset10,
};

export function FileUiIcon({src,...props}: ImgHTMLAttributes<HTMLImageElement> & {src:string}) {
  const data = iconData(icons,src);
  return data ? <BundledIcon {...props} src={src} bundled={data} /> : <SystemIcon {...props} src={src} />;
}
