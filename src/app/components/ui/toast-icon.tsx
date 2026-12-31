import type { ImgHTMLAttributes } from "react";
import { BundledIcon, iconData } from "./bundled-icon";
import asset0 from "/assets/3486a.svg?raw";
import asset1 from "/assets/c60ad.svg?raw";
import asset2 from "/assets/ad55b.svg?raw";
import asset3 from "/assets/c6dca.svg?raw";
import asset4 from "/assets/afd96.svg?raw";
import asset5 from "/assets/ec4ff.svg?raw";

// Six status glyphs in the public/login bundle.
const icons: Readonly<Record<string, string>> = {
  "/assets/3486a.svg": asset0,
  "/assets/c60ad.svg": asset1,
  "/assets/ad55b.svg": asset2,
  "/assets/c6dca.svg": asset3,
  "/assets/afd96.svg": asset4,
  "/assets/ec4ff.svg": asset5,
};

export function ToastIcon({src,...props}: ImgHTMLAttributes<HTMLImageElement> & {src:string}) {
  return <BundledIcon {...props} src={src} bundled={iconData(icons,src)} />;
}
