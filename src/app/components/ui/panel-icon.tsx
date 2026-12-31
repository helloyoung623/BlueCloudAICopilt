import type { ImgHTMLAttributes } from "react";
import { BundledIcon, iconData } from "./bundled-icon";
import { SystemIcon } from "./system-icon";
import asset0 from "/assets/taskpanel-refresh.svg?raw";
import asset1 from "/assets/taskpanel-done.svg?raw";
import asset2 from "/assets/taskpanel-expand.svg?raw";
import asset3 from "/assets/taskpanel-collapse.svg?raw";
import asset4 from "/assets/download-line-header.svg?raw";
import asset5 from "/assets/automation-back-left.svg?raw";

// Only imported by already lazy-loaded preview and import panels.
const icons: Readonly<Record<string, string>> = {
  "/assets/taskpanel-refresh.svg": asset0,
  "/assets/taskpanel-done.svg": asset1,
  "/assets/taskpanel-expand.svg": asset2,
  "/assets/taskpanel-collapse.svg": asset3,
  "/assets/download-line-header.svg": asset4,
  "/assets/automation-back-left.svg": asset5,
};

export function panelIconData(src:string) { return iconData(icons,src); }

export function PanelIcon({src,...props}: ImgHTMLAttributes<HTMLImageElement> & {src:string}) {
  const data = iconData(icons,src);
  return data ? <BundledIcon {...props} src={src} bundled={data} /> : <SystemIcon {...props} src={src} />;
}
