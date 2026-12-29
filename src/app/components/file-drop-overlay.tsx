import { useLocale } from "../i18n";
import { SIZE_LIMITS_MB } from "./attachment-tray";

// The supported limits are read from the same configuration used by actual validation.
const formatGroup = (extensions: string[]) => `${extensions.join("、")}≤${SIZE_LIMITS_MB[extensions[0]]}M`;
const FILE_LIMIT_LINES = [
  [["png", "jpeg", "jpg", "webp"], ["pdf", "ppt", "pptx"]],
  [["doc", "docx"], ["txt", "md"]],
  [["xls", "xlsx", "csv"], ["html"], ["eml", "msg"]],
].map(line => line.map(formatGroup).join("；"));

export function FileDropOverlay() {
  const { t } = useLocale();
  return <div data-file-drop-overlay className="pointer-events-none absolute inset-0 z-[100] flex items-center justify-center bg-white/[0.012] backdrop-blur-[35px]">
    <div className="flex max-w-full flex-col items-center gap-[16px] px-[12px] text-center">
      <img alt="" src="/assets/file-drop-upload.svg" width={80} height={80} className="shrink-0" />
      <div className="flex flex-col items-center gap-[8px]">
        <p className="text-[20px] font-medium leading-[28px] tracking-[0.02px] text-[color:var(--bc-content-primary)]">{t("松手即可上传文件")}</p>
        <div className="text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[color:var(--bc-content-secondary)]">
          <p>{t("支持以下文件格式及大小：")}</p>
          {FILE_LIMIT_LINES.map(line => <p key={line}>{line}；</p>)}
        </div>
      </div>
    </div>
  </div>;
}
