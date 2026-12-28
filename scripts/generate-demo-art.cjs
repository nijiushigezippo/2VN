const fs=require('node:fs');
const path=require('node:path');
const {_electron}=require('@playwright/test');
(async()=>{
  const root=path.resolve(__dirname,'..');
  const app=await _electron.launch({executablePath:require('electron'),args:[root],cwd:root,env:{...process.env,INKSCENE_TEST_USER_DATA:path.join(root,'.task','art-profile')}});
  try{
    const page=await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    const art=await page.evaluate(()=>{
      const background=(courtyard)=>{
        const c=document.createElement('canvas');c.width=1280;c.height=720;const x=c.getContext('2d');
        const fill=(color,...r)=>{x.fillStyle=color;x.fillRect(...r);};
        const poly=(color,points)=>{x.fillStyle=color;x.beginPath();points.forEach(([a,b],i)=>i?x.lineTo(a,b):x.moveTo(a,b));x.closePath();x.fill();};
        const sky=x.createLinearGradient(0,0,0,720);sky.addColorStop(0,'#7faaa7');sky.addColorStop(.55,'#e4dac2');sky.addColorStop(1,'#3e6f6e');fill(sky,0,0,1280,720);
        x.fillStyle='#f8e3aa';x.beginPath();x.arc(930,145,67,0,Math.PI*2);x.fill();
        poly('#789b93',[[0,370],[160,220],[290,310],[490,190],[760,360],[1070,210],[1280,350],[1280,550],[0,550]]);
        if(courtyard){
          fill('#c1bb9f',0,290,1280,240);fill('#6a7e70',0,510,1280,210);
          fill('#cbbda0',260,240,780,300);poly('#354d4d',[[210,260],[340,190],[970,190],[1090,260]]);
          fill('#293f40',530,330,170,210);fill('#a38e6b',549,350,132,190);
          for(const at of [310,800]){fill('#3b5350',at,320,135,125);for(let a=0;a<4;a++)fill('#c5b78e',at+a*35,320,4,125);for(let a=0;a<4;a++)fill('#c5b78e',at,320+a*39,135,4);}
          poly('#b0ada0',[[565,540],[665,540],[900,720],[230,720]]);
          for(let i=0;i<5;i++)fill('#788d81',0,560+i*33,1280,2);
          x.strokeStyle='#536a55';x.lineWidth=21;x.beginPath();x.moveTo(140,590);x.lineTo(164,210);x.stroke();
          for(let i=0;i<8;i++){x.fillStyle=i%2?'#6b8c68':'#8ca47b';x.beginPath();x.ellipse(90+(i%3)*70,150+Math.floor(i/3)*56,87,48,i*.4,0,Math.PI*2);x.fill();}
        }else{
          poly('#8da7a0',[[590,390],[690,390],[1170,720],[90,720]]);
          for(let side=0;side<2;side++)for(let i=0;i<5;i++){
            const w=205-i*22,h=300-i*39,left=side?1280-(i*104+w):i*104,top=205+i*33;
            fill(side?'#9baf9d':'#b4b29b',left,top,w,h);
            poly('#354b4c',[[left-26,top],[left+w*.5,top-70+i*5],[left+w+30,top],[left+w+24,top+20],[left-22,top+20]]);
            fill('#4c6260',left+34,top+55,w*.39,h-55);fill('#98aaa0',left+40,top+60,w*.3,18);
            fill('#667d72',left,top+h-12,w,15);
          }
          x.strokeStyle='#5d827f';x.lineWidth=2;
          for(let i=0;i<8;i++){x.beginPath();x.moveTo(625,390);x.lineTo(160+i*140,720);x.stroke();}
          for(let i=0;i<10;i++){const y=400+i*i*3.3;x.beginPath();x.moveTo(450-(y-400),y);x.lineTo(830+(y-400),y);x.stroke();}
          x.fillStyle='#b5ccbb';for(let i=0;i<7;i++){x.beginPath();x.ellipse(350+i*100,540+(i%3)*54,32+i*5,4+i%3,0,0,Math.PI*2);x.fill();}
        }
        const haze=x.createLinearGradient(0,200,0,590);haze.addColorStop(0,'#d4e4c800');haze.addColorStop(.55,'#d4e4c844');haze.addColorStop(1,'#d4e4c800');fill(haze,0,0,1280,720);
        return c.toDataURL('image/png');
      };
      const portrait=(color,kind)=>{
        const c=document.createElement('canvas');c.width=460;c.height=680;const x=c.getContext('2d');
        const ellipse=(color,a,b,w,h)=>{x.fillStyle=color;x.beginPath();x.ellipse(a,b,w,h,0,0,Math.PI*2);x.fill();};
        const polygon=(color,pts)=>{x.fillStyle=color;x.beginPath();pts.forEach(([a,b],i)=>i?x.lineTo(a,b):x.moveTo(a,b));x.closePath();x.fill();};
        ellipse('#203c3f',230,205,95,144);
        if(kind===1)ellipse('#203c3f',230,64,42,34);
        if(kind===2){ellipse('#243e3f',139,135,30,32);ellipse('#243e3f',321,135,30,32);}
        polygon(color,[[155,320],[305,320],[375,415],[420,650],[40,650],[84,416]]);
        polygon('#d3d8cb',[[189,318],[230,367],[270,318],[256,446],[205,446]]);
        polygon('#476a6a',[[190,327],[230,376],[279,327],[265,349],[230,401],[179,348]]);
        ellipse('#e8cdb1',230,219,67,87);ellipse('#e8cdb1',230,321,22,35);
        polygon('#203c3f',[[157,193],[171,126],[242,113],[299,171],[297,218],[267,158],[230,191],[189,169]]);
        if(kind!==1){polygon('#203c3f',[[157,181],[177,201],[168,375],[141,423],[140,264]]);polygon('#203c3f',[[293,179],[285,209],[304,369],[330,412],[320,262]]);}
        for(const at of [205,256]){ellipse('#3a4f4b',at,227,5,6);ellipse('#f2e0c8',at-1,225,1.5,2);}
        x.strokeStyle='#936f61';x.lineWidth=2;x.beginPath();x.moveTo(219,264);x.quadraticCurveTo(230,272,241,264);x.stroke();
        x.strokeStyle='#405d5d';x.lineWidth=3;x.beginPath();x.moveTo(115,415);x.lineTo(163,585);x.moveTo(345,415);x.lineTo(299,585);x.stroke();
        polygon('#526f70',[[120,487],[340,487],[330,518],[130,518]]);
        if(kind===1){ellipse('#9ab2a0',290,525,12,19);x.strokeStyle='#c8b98d';x.beginPath();x.moveTo(290,505);x.lineTo(290,563);x.stroke();}
        return c.toDataURL('image/png');
      };
      return {street:background(false),courtyard:background(true),linxi:portrait('#729ea5',0),suheng:portrait('#d5d7c8',1),ahe:portrait('#b5a16f',2),zhoushi:portrait('#947b72',3)};
    });
    fs.writeFileSync(path.join(root,'src/shared/demo-art.ts'),'// Procedural illustration assets for the original offline demo. Not AI-generated.\nexport const demoArt = '+JSON.stringify(art)+';\n');
    console.log('Created six offline procedural illustration assets.');
  }finally{await app.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
