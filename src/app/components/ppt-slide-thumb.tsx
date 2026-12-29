import type { ReactNode } from "react";

// Shared with the generated-PPT preview. The inline geometry is also usable
// inside the isolated real-document renderer, which does not load app CSS.
export const PPT_THUMB_WIDTH = 120;
export const PPT_THUMB_HEIGHT = 68;
export const PPT_NAV_WIDTH = 168;

export function PptSlideThumb({ index, active, onClick, children }: {
  index: number; active: boolean; onClick: () => void; children?: ReactNode;
}) {
  return <button type="button" aria-label={`第 ${index + 1} 页`} aria-current={active ? "page" : undefined} onClick={onClick}
    style={{display:"flex",gap:"var(--bc-space-s2)",alignItems:"flex-start",flexShrink:0,cursor:"pointer",textAlign:"left",padding:"var(--bc-space-none)",border:0,background:"transparent",font:"inherit"}}>
    <span className="w-[16px]" style={{fontFamily:'"TCloudNumber:Regular",sans-serif',fontSize:"var(--bc-font-size-number-s2)",lineHeight:"var(--bc-line-height-number-h2)",color:"var(--bc-content-secondary)",textAlign:"center",whiteSpace:"nowrap",width:16,flexShrink:0}}>{index + 1}</span>
    <span style={{position:"relative",display:"block",width:PPT_THUMB_WIDTH,height:PPT_THUMB_HEIGHT,borderRadius:"var(--bc-radius-r3)",background:"white",flexShrink:0}}>
      <span aria-hidden style={{position:"absolute",inset:0,borderRadius:"var(--bc-radius-r3)",overflow:"hidden",pointerEvents:"none"}}>{children}</span>
      <span aria-hidden style={{position:"absolute",inset:0,pointerEvents:"none",borderRadius:"var(--bc-radius-r3)",boxSizing:"border-box",border:active?"2px solid #1c61f1":"1px solid #f2f2f2"}} />
    </span>
  </button>;
}
