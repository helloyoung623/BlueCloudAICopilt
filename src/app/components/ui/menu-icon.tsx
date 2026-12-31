import type { ImgHTMLAttributes } from "react";
import { BundledIcon, iconData } from "./bundled-icon";
import { SystemIcon } from "./system-icon";
import asset0 from "/assets/afee9.svg?raw";
import asset1 from "/assets/f811e.svg?raw";
import asset2 from "/assets/fb6a4.svg?raw";
import asset3 from "/assets/add-menu-skill.svg?raw";
import asset4 from "/assets/add-menu-expert.svg?raw";
import asset5 from "/assets/connector-plug.svg?raw";
import asset6 from "/assets/d6cab.svg?raw";
import asset7 from "/assets/ec778.svg?raw";
import asset8 from "/assets/1d8f2.svg?raw";
import asset9 from "/assets/connector-warning.svg?raw";
import asset10 from "/assets/connector-switch-on.svg?raw";
import asset11 from "/assets/connector-switch-off.svg?raw";
import asset12 from "/assets/connector-manage-icon.svg?raw";
import asset13 from "/assets/search-dialog-search.svg?raw";
import asset14 from "/assets/search-dialog-search-default.svg?raw";
import asset15 from "/assets/f802d.svg?raw";
import asset16 from "/assets/msg-fold-down.svg?raw";
import asset17 from "/assets/ecd73.svg?raw";
import asset18 from "/assets/file-drill-right.svg?raw";
import asset19 from "/assets/29219.svg?raw";
import asset20 from "/assets/d70fd.svg?raw";
import asset21 from "/assets/cc7e9.svg?raw";
import asset22 from "/assets/9c4f2.svg?raw";

// These assets travel with the add-content / connector / file picker components.
const icons: Readonly<Record<string, string>> = {
  "/assets/afee9.svg": asset0,
  "/assets/f811e.svg": asset1,
  "/assets/fb6a4.svg": asset2,
  "/assets/add-menu-skill.svg": asset3,
  "/assets/add-menu-expert.svg": asset4,
  "/assets/connector-plug.svg": asset5,
  "/assets/d6cab.svg": asset6,
  "/assets/ec778.svg": asset7,
  "/assets/1d8f2.svg": asset8,
  "/assets/connector-warning.svg": asset9,
  "/assets/connector-switch-on.svg": asset10,
  "/assets/connector-switch-off.svg": asset11,
  "/assets/connector-manage-icon.svg": asset12,
  "/assets/search-dialog-search.svg": asset13,
  "/assets/search-dialog-search-default.svg": asset14,
  "/assets/f802d.svg": asset15,
  "/assets/msg-fold-down.svg": asset16,
  "/assets/ecd73.svg": asset17,
  "/assets/file-drill-right.svg": asset18,
  "/assets/29219.svg": asset19,
  "/assets/d70fd.svg": asset20,
  "/assets/cc7e9.svg": asset21,
  "/assets/9c4f2.svg": asset22,
};

export function MenuIcon({src,...props}: ImgHTMLAttributes<HTMLImageElement> & {src:string}) {
  const data = iconData(icons,src);
  return data ? <BundledIcon {...props} src={src} bundled={data} /> : <SystemIcon {...props} src={src} />;
}
