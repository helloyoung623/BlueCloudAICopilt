import type { ImgHTMLAttributes } from "react";
import { BundledIcon, iconData } from "./bundled-icon";
import asset0 from "/assets/81b0c.svg?raw";
import asset1 from "/assets/200cc.svg?raw";
import asset2 from "/assets/0c886.svg?raw";
import asset3 from "/assets/a4798.svg?raw";
import asset4 from "/assets/a8ef3.svg?raw";
import asset5 from "/assets/automation-close.svg?raw";
import asset6 from "/assets/ed737.svg?raw";
import asset7 from "/assets/6bcaa.svg?raw";
import asset8 from "/assets/bf868.svg?raw";
import asset9 from "/assets/question-down.svg?raw";
import asset10 from "/assets/sidebar-project-chevron-right.svg?raw";
import asset11 from "/assets/automation-nav-clock.svg?raw";
import asset12 from "/assets/f7258.svg?raw";
import asset13 from "/assets/workbench-nav-meeting.svg?raw";
import asset14 from "/assets/extensions-nav.svg?raw";
import asset15 from "/assets/workbench-nav-more.svg?raw";
import asset16 from "/assets/workbench-menu-unsubscribe.svg?raw";
import asset17 from "/assets/sidebar-task-chat.svg?raw";
import asset18 from "/assets/project-add.svg?raw";
import asset19 from "/assets/sidebar-collapse.svg?raw";
import asset20 from "/assets/4fe43.svg?raw";
import asset21 from "/assets/49891.svg?raw";
import asset22 from "/assets/67fe6.svg?raw";
import asset23 from "/assets/4363a.svg?raw";
import asset24 from "/assets/e2b81.svg?raw";
import asset25 from "/assets/ae0d0.svg?raw";
import asset26 from "/assets/5ff6b.svg?raw";
import asset27 from "/assets/c29c9.svg?raw";
import asset28 from "/assets/search-dialog-close.svg?raw";
import asset29 from "/assets/send-loading.svg?raw";

// Small, shared high-frequency navigation / common controls only.
const icons: Readonly<Record<string, string>> = {
  "/assets/81b0c.svg": asset0,
  "/assets/200cc.svg": asset1,
  "/assets/0c886.svg": asset2,
  "/assets/a4798.svg": asset3,
  "/assets/a8ef3.svg": asset4,
  "/assets/automation-close.svg": asset5,
  "/assets/ed737.svg": asset6,
  "/assets/6bcaa.svg": asset7,
  "/assets/bf868.svg": asset8,
  "/assets/question-down.svg": asset9,
  "/assets/sidebar-project-chevron-right.svg": asset10,
  "/assets/automation-nav-clock.svg": asset11,
  "/assets/f7258.svg": asset12,
  "/assets/workbench-nav-meeting.svg": asset13,
  "/assets/extensions-nav.svg": asset14,
  "/assets/workbench-nav-more.svg": asset15,
  "/assets/workbench-menu-unsubscribe.svg": asset16,
  "/assets/sidebar-task-chat.svg": asset17,
  "/assets/project-add.svg": asset18,
  "/assets/sidebar-collapse.svg": asset19,
  "/assets/4fe43.svg": asset20,
  "/assets/49891.svg": asset21,
  "/assets/67fe6.svg": asset22,
  "/assets/4363a.svg": asset23,
  "/assets/e2b81.svg": asset24,
  "/assets/ae0d0.svg": asset25,
  "/assets/5ff6b.svg": asset26,
  "/assets/c29c9.svg": asset27,
  "/assets/search-dialog-close.svg": asset28,
  "/assets/send-loading.svg": asset29,
};

export function SystemIcon({src,...props}: ImgHTMLAttributes<HTMLImageElement> & {src:string}) {
  return <BundledIcon {...props} src={src} bundled={iconData(icons,src)} />;
}
