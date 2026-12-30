import { useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { PptSlideThumb, PPT_THUMB_WIDTH, PPT_THUMB_HEIGHT, PPT_NAV_WIDTH } from "../components/ppt-slide-thumb";

type NativeDocument = { slideCount: number; slideDimensions: {width:number;height:number}; destroy():void };
type NativeViewer = { ready:Promise<void>; destroy():void };
export type NativePptx = {
  PptxDocument: {open(buffer:ArrayBuffer,options:Record<string,unknown>):Promise<NativeDocument>};
  PptxViewer: {open(doc:NativeDocument,target:HTMLElement,options:Record<string,unknown>):Promise<NativeViewer>};
  RECOMMENDED_ZIP_LIMITS: unknown;
};
const MIN_NAV_WIDTH=560;

type RenderThumb = (page:number, host:HTMLElement, signal:AbortSignal) => Promise<(() => void)|undefined>;
function ThumbnailContent({ page, render }: {page:number;render:RenderThumb}) {
  const host=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const node=host.current;
    if (!node) return;
    let abort:AbortController|undefined;
    let dispose:(()=>void)|undefined;
    const stop=()=>{abort?.abort();abort=undefined;dispose?.();dispose=undefined;};
    const observer=new IntersectionObserver(entries=>{
      if(!entries.some(e=>e.isIntersecting)){stop();return;}
      if(abort) return;
      const ctrl=new AbortController();abort=ctrl;
      void render(page,node,ctrl.signal).then(clean=>{
        if(ctrl.signal.aborted)clean?.();else dispose=clean;
      }).catch(()=>{});
    },{root:node.closest(".ppt-file-navigation"),rootMargin:"100px 0px"});
    observer.observe(node);
    return ()=>{observer.disconnect();stop();};
  },[page,render]);
  return <div ref={host} data-ppt-thumbnail-page={page} style={{width:"100%",height:"100%",position:"relative",overflow:"hidden",background:"#fff"}} />;
}

// This rail lives inside the same opaque sandbox as the real document.
// A second native document is opened only while the rail is visible; a
// single shared parse worker produces the visible thumbnails sequentially,
// and offscreen thumb renderers are released. No file bytes leave the frame.
export function createPptNavigation(file:File, native:NativePptx, workerUrl:string, rootElement:HTMLElement, jump:(page:number)=>void) {
  const layout=document.createElement("div");
  layout.style.cssText="display:flex;align-items:stretch;width:100%;height:100%;overflow:hidden";
  const rail=document.createElement("nav");
  rail.className="ppt-file-navigation";
  rail.setAttribute("aria-label","幻灯片缩略图");
  rail.style.cssText=`display:none;box-sizing:border-box;flex:0 0 ${PPT_NAV_WIDTH}px;width:${PPT_NAV_WIDTH}px;overflow:auto;background:#fff;padding:var(--bc-space-12);flex-direction:column;gap:var(--bc-space-12);align-items:flex-start`;
  rootElement.before(layout);
  layout.append(rail,rootElement);
  rootElement.style.cssText="min-width:0;flex:1 1 0;overflow:hidden;height:100%";
  const navRoot=createRoot(rail);
  let disposed=false;
  let docPromise:Promise<NativeDocument>|undefined;
  const docAbort=new AbortController();
  let total=0, selected=1, previousTotal=-1, previousSelected=-1, previousVisible=false;
  let queue:Promise<unknown>=Promise.resolve();
  const getDoc=()=>docPromise??=(async()=>{
    const bytes=await file.arrayBuffer();
    if(docAbort.signal.aborted)throw Error("closed");
    const doc=await native.PptxDocument.open(bytes,{workerUrl,signal:docAbort.signal,zipLimits:native.RECOMMENDED_ZIP_LIMITS});
    if(disposed){doc.destroy();throw Error("closed");}
    return doc;
  })();
  const renderThumb:RenderThumb=(page,host,signal)=>{
    const operation=queue.then(async()=>{
      if(disposed||signal.aborted)return;
      const doc=await getDoc();
      if(disposed||signal.aborted||page>doc.slideCount)return;
      const width=doc.slideDimensions.width,height=doc.slideDimensions.height;
      if(!width||!height)return;
      const shadow=host.shadowRoot??host.attachShadow({mode:"open"});
      const surface=document.createElement("div");
      const scale=Math.min(PPT_THUMB_WIDTH/width,PPT_THUMB_HEIGHT/height);
      surface.style.cssText=`position:absolute;left:50%;top:50%;width:${width}px;height:${height}px;transform:translate(-50%,-50%) scale(${scale});transform-origin:center center;pointer-events:none;background:white;overflow:hidden`;
      shadow.replaceChildren(surface);
      let viewer:NativeViewer|undefined;
      const clean=()=>{viewer?.destroy();if(shadow.contains(surface))shadow.replaceChildren();delete host.dataset.ready;};
      try{
        viewer=await native.PptxViewer.open(doc,surface,{
          mode:"single",slides:[page],initialSlide:page,styleRoot:shadow,fitMode:"none",zoomPercent:100,
          workerUrl,signal,interactive:false,externalLinkPolicy:"block",mediaProcess:false,
          engineOptions:{mediaProcess:false},lazySlides:false,lazyMedia:true,playback:{animations:false,transitions:false,autoAdvance:false}
        });
        await viewer.ready;
        if(disposed||signal.aborted){clean();return;}
        host.dataset.ready="true";
        return clean;
      }catch{clean();return;}
    });
    queue=operation.catch(()=>{});
    return operation;
  };
  function render(){
    if(disposed)return;
    const visible=window.innerWidth>=MIN_NAV_WIDTH&&total>1;
    if(visible===previousVisible&&total===previousTotal&&selected===previousSelected)return;
    previousVisible=visible;previousTotal=total;previousSelected=selected;
    rail.style.display=visible?"flex":"none";
    navRoot.render(visible?Array.from({length:total},(_,i)=><PptSlideThumb key={i} index={i} active={selected===i+1} onClick={()=>jump(i+1)}><ThumbnailContent render={renderThumb} page={i+1}/></PptSlideThumb>):null);
    if(visible)requestAnimationFrame(()=>{
      if(disposed)return;
      const active=rail.querySelector<HTMLElement>('[aria-current="page"]');
      if(active){const box=active.getBoundingClientRect(),nav=rail.getBoundingClientRect();if(box.top<nav.top||box.bottom>nav.bottom)active.scrollIntoView({block:"nearest"});}
    });
  }
  window.addEventListener("resize",render);
  return {
    update(count:number,page:number){total=count;selected=page;render();return previousVisible ? PPT_NAV_WIDTH : 0;},
    dispose(){disposed=true;window.removeEventListener("resize",render);navRoot.unmount();docAbort.abort();void docPromise?.then(doc=>doc.destroy()).catch(()=>{});}
  };
}
