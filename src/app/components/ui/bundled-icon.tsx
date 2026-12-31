import type { ImgHTMLAttributes } from "react";

// Decode only the SVGs a surface actually renders. The source is always the
// original, versioned asset; repeated renders reuse the encoded URL.
const encoded = new Map<string,string>();
export function svgIconData(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  let url = encoded.get(raw);
  if (!url) { url = `data:image/svg+xml,${encodeURIComponent(raw)}`; encoded.set(raw,url); }
  return url;
}

/** Keep the native img, CSS and accessible name. Only its delivery changes. */
type Props = ImgHTMLAttributes<HTMLImageElement> & { src: string; bundled?: string };
export function BundledIcon({ src, bundled, ...props }: Props) {
  return <img {...props} data-icon-source={bundled ? src : undefined} src={bundled ?? src} />;
}

export function iconData(icons: Readonly<Record<string,string>>,src:string):string|undefined {
  return Object.prototype.hasOwnProperty.call(icons,src) ? svgIconData(icons[src]) : undefined;
}
