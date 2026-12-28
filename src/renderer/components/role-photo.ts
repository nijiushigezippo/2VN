import type { SelfieSegmentation } from '@mediapipe/selfie_segmentation';

const url='inkasset://selfie/';
let loading:Promise<typeof SelfieSegmentation> | undefined;
function library() {
  if (!loading) loading=new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.src=url+'selfie_segmentation.js';
    script.onload=()=>resolve((window as unknown as {SelfieSegmentation:typeof SelfieSegmentation}).SelfieSegmentation);
    script.onerror=()=>{loading=undefined;reject(Error('本地人像组件加载失败，请确认已完整解压。'));};
    document.head.appendChild(script);
  });
  return loading;
}

function canvas(width:number,height:number) {
  const el=document.createElement('canvas');
  el.width=width;el.height=height;
  return el;
}
export async function photoSource(url:string) {
  const image=new Image();
  image.crossOrigin='anonymous';
  image.src=url;
  await image.decode();
  const scale=Math.min(1,1400/Math.max(image.naturalWidth,image.naturalHeight));
  const source=canvas(Math.max(1,Math.round(image.naturalWidth*scale)),Math.max(1,Math.round(image.naturalHeight*scale)));
  source.getContext('2d')!.drawImage(image,0,0,source.width,source.height);
  return source;
}

// Isolate the WebGL graph to a single user-initiated operation. No external URLs.
export async function removeBackground(input:HTMLCanvasElement) {
  const Engine=await library();
  const model=new Engine({locateFile:file=>url+file});
  const {width:w,height:h}=input;
  const mask=canvas(w,h);
  const ctx=mask.getContext('2d',{willReadFrequently:true})!;
  let done=false;
  try {
    model.setOptions({modelSelection:0});
    model.onResults(result=>{
      ctx.drawImage(result.segmentationMask,0,0,w,h);
      done=true;
    });
    await model.send({image:input});
    if (!done) throw Error('人像识别失败');
    const data=ctx.getImageData(0,0,w,h);
    let top=h,left=w,right=0,bottom=0;
    for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
      const i=(y*w+x)*4;
      const alpha=data.data[i+3]=Math.min(255,Math.max(0,(data.data[i+3]-38)*1.42));
      if (alpha>128) {
        top=Math.min(top,y);left=Math.min(left,x);
        bottom=Math.max(bottom,y);right=Math.max(right,x);
      }
    }
    if (right-left<w*.04 || bottom-top<h*.08) throw Error('未识别到清晰人物，请使用正面半身照或透明 PNG。');
    ctx.putImageData(data,0,0);
    ctx.globalCompositeOperation='source-in';
    ctx.drawImage(input,0,0);
    const cropped=canvas(right-left+1,bottom-top+1);
    cropped.getContext('2d')!.drawImage(mask,-left,-top);
    return cropped;
  } finally { await model.close().catch(()=>{}); }
}

export function composePhoto(input:HTMLCanvasElement,scale:number,x:number,y:number) {
  const out=canvas(768,1024);
  const ctx=out.getContext('2d')!;
  const ratio=Math.min(740/input.width,990/input.height)*scale;
  const w=input.width*ratio,h=input.height*ratio;
  ctx.drawImage(input,(768-w)/2+x*7.68,1024-h+y*10.24,w,h);
  const fade=ctx.createLinearGradient(0,865,0,1024);
  fade.addColorStop(0,'#000');fade.addColorStop(1,'transparent');
  ctx.globalCompositeOperation='destination-in';
  ctx.fillStyle=fade;
  ctx.fillRect(0,0,768,1024);
  return out.toDataURL('image/png');
}
