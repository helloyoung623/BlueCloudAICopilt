import { useEffect, useState } from "react";
import Lightbox from "yet-another-react-lightbox";
import Inline from "yet-another-react-lightbox/plugins/inline";
import Thumbnails from "yet-another-react-lightbox/plugins/thumbnails";
import Zoom from "yet-another-react-lightbox/plugins/zoom";
import "yet-another-react-lightbox/styles.css";
import "yet-another-react-lightbox/plugins/thumbnails.css";

export default function Gallery({ files, index, select }: { files: File[]; index: number; select: (value: number) => void }) {
  const [slides, setSlides] = useState<{ src: string; alt: string }[]>([]);
  useEffect(() => {
    const items = files.map(file => ({ src: URL.createObjectURL(file), alt: file.name }));
    setSlides(items);
    return () => items.forEach(item => URL.revokeObjectURL(item.src));
  }, [files]);
  if (!slides.length) return null;
  return <Lightbox plugins={[Inline, Zoom, Thumbnails]} index={index} slides={slides}
    inline={{ style: { width: "100%", height: "100%" } }}
    on={{ view: e => select(e.index) }} carousel={{ finite: true }}
    thumbnails={{ width: 64, height: 48, borderRadius: 6, showToggle: false }}
    zoom={{ maxZoomPixelRatio: 5 }} toolbar={{ buttons: ["zoom"] }}
    labels={{ Next: "下一张", Previous: "上一张", "Zoom in": "放大", "Zoom out": "缩小" }}
    styles={{ root: {
      "--yarl__color_backdrop": "var(--bc-bg-gray-default)", "--yarl__color_button": "#333",
      "--yarl__color_button_active": "#1e63f5", "--yarl__button_filter": "none",
      "--yarl__thumbnails_thumbnail_active_border_color": "#1e63f5", "--yarl__icon_size": "24px",
    } }} />;
}
