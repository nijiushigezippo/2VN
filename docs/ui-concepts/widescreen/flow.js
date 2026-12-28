const $=s=>document.querySelector(s),body=document.body,host=window.preview;
const reduced=matchMedia('(prefers-reduced-motion:reduce)');
const play='<svg viewBox="0 0 24 24"><path d="M6 3v18l15-9z"/></svg>';
const fav='<svg viewBox="0 0 24 24"><path d="M12 21 3 12C-2 5 7 0 12 6c5-6 14-1 9 6z"/></svg>';
const likes=new Set([0,3]);
let filter=0,current=0,line=0,timer,origin,closing=false,session=false;
if(host)body.classList.add('native');
const state=()=>body.dataset.state;
function change(s){
  body.dataset.state=s;
  $('main').inert=s!=='library';
  $('#stage').hidden=s==='library';
  if(s!=='library')$('#label').textContent=books[current].t+'　·　'+(s==='loading'?'正在进入故事':s==='reading'?books[current].ch:'阅读体验');
}
function showBooks(){
  const grid=$('#grid');
  grid.replaceChildren();
  books.forEach((b,id)=>{
    if((filter===1&&!b.p)||(filter===2&&!likes.has(id))||!(b.t+b.s).includes($('input').value.trim()))return;
    const el=document.createElement('article'),title=b.t+(b.s?' · '+b.s:''),action=b.p?'继续故事':'开始故事';
    el.innerHTML='<button class="tile '+(id?'':'first')+'"><img alt="" src="art/'+b.img+'.jpg"><span class="letter">'+b.t+(b.s?'<span>'+b.s+'</span>':'')+'</span></button>'+
     '<button aria-label="收藏'+title+'" aria-pressed="'+likes.has(id)+'" class="heart '+(likes.has(id)?'liked':'')+'">'+fav+'</button>'+
     '<div class="meta"><b>'+title+'</b><button>'+play+action+'</button></div>'+
     '<div class="sub"><span>'+b.ch+'</span><span>'+(b.p?'<span class="track"><i style="width:'+b.p+'%"></i></span>'+b.p+'%':'尚未开始')+'</span></div>';
    const card=el.querySelector('.tile');
    card.onclick=()=>enter(id,card,false);
    el.querySelector('.meta button').onclick=()=>enter(id,card,true);
    el.querySelector('.heart').onclick=e=>{
      if(likes.has(id))likes.delete(id);else likes.add(id);
      if(filter===2)return showBooks();
      e.currentTarget.classList.toggle('liked',likes.has(id));
      e.currentTarget.setAttribute('aria-pressed',likes.has(id));
    };
    grid.append(el);
  });
  $('h1').innerHTML=['全部作品','最近阅读','我的收藏'][filter]+'<small>'+grid.childElementCount+' 部</small>';
  if(!grid.childElementCount)grid.textContent='暂无符合条件的作品';
}
function enter(id,card,quick){
  if(state()!=='library')return;
  current=id;origin=card;line=0;
  const b=books[id],r=card.getBoundingClientRect();
  $('#notice').hidden=true;
  $('#poster').src=card.querySelector('img').src;
  $('#name').textContent=b.t+(b.s?' · '+b.s:'');
  $('#info p').textContent=b.ch+(b.p?'　 /　 已读 '+b.p+'%':'');
  $('#play').innerHTML=play+(b.p?'继续故事':'开始故事');
  $('#chapter').textContent=b.ch;
  change('detail');
  host?.theme(true);
  if(!reduced.matches)$('#stage').animate([{clipPath:'inset('+r.top+'px '+(innerWidth-r.right)+'px '+(innerHeight-r.bottom)+'px '+r.left+'px round 21px)'},{clipPath:'inset(0px 0px 0px 0px round 0px)'}],{duration:520,easing:'cubic-bezier(.2,.73,.19,1)'});
  if(quick)start();else $('#play').focus({preventScroll:true});
}
async function start(){
  if(state()!=='detail')return;
  change('loading');$('#notice').hidden=true;
  if(!host){
    timer=setTimeout(()=>{change('reading');$('#lines').textContent=books[current].lines[line];$('#lines').focus({preventScroll:true})},reduced.matches?0:1300);
    return;
  }
  session=true;
  try{if(!await host.start(current))handle('error')}catch{handle('error')}
}
function handle(s){
  if(s==='reading'&&!closing)change('reading');
  if(s==='library'||s==='error'){
    session=false;closing=false;
    if(s==='error'){
      change('detail');host?.theme(true);
      $('#notice').textContent='无法进入故事，请重试或返回作品库。';$('#notice').hidden=false;
    }else back();
  }
}
function back(){
  clearTimeout(timer);
  if(session){if(!closing){closing=true;$('#label').textContent='正在返回作品库';host.close()}return}
  $('#notice').hidden=true;change('library');host?.theme(false);
  origin?.focus({preventScroll:true});
  if(!reduced.matches)$('main').animate([{opacity:.4},{opacity:1}],{duration:300});
}
host?.onStatus(handle);
$('#back').onclick=back;$('#play').onclick=start;
$('#lines').onclick=()=>{if(++line===books[current].lines.length)back();else $('#lines').textContent=books[current].lines[line]};
$('input').oninput=showBooks;
document.querySelectorAll('nav button').forEach((el,i)=>el.onclick=()=>{
  $('nav .active').classList.remove('active');el.classList.add('active');$('input').value='';filter=i;showBooks();
});
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&state()!=='library')back();
  if(!host&&state()==='reading'&&e.key==='ArrowLeft')$('#lines').textContent=books[current].lines[line=Math.max(0,line-1)];
});
showBooks();
