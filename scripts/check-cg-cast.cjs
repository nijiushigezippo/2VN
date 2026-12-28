// Read only the JSON manifest. Never load a user key, request art or write to the book.
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {buildSync}=require('esbuild');
const compiled=buildSync({stdin:{contents:`export * from './src/shared/cg-cast'; export * from './src/shared/cg-references';`,resolveDir:process.cwd()},platform:'node',bundle:true,format:'cjs',write:false});
const api={};
new Function('module','require',compiled.outputFiles[0].text)(api,require);
const {castForShot,cgPlan,cgPrompt}=api.exports;
const file=process.argv[2];
if (!file) throw new Error('Specify a local .2VN or legacy .inkscene file');
const fd=fs.openSync(file,'r');
function read(n) {
  const buf=Buffer.alloc(n);
  assert.equal(fs.readSync(fd,buf),n);
  return buf;
}
let book;
try {
  if (read(18).toString()==='INKSCENE-BUNDLE-1\n') {
    const length=read(4).readUInt32LE();
    assert.ok(length>0 && length<=256*1024*1024);
    book=JSON.parse(read(length).toString()).project;
  } else book=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
} finally {fs.closeSync(fd);}
const shots=book.scenes.filter(s=>s.type==='illustration');
const roles=shots.map(s=>castForShot(book,s));
console.log({shots:shots.length,legacyWithoutIds:shots.filter(s=>!s.presentCharacters.length && !s.cgCast).length,
  withCast:roles.filter(r=>r.length).length,multiActor:roles.filter(r=>r.length>1).length});
if(process.argv[3]) {
  const index=shots.findIndex(s=>s.id===process.argv[3]);
  assert.ok(index>=0);
  const names=roles[index].map(r=>book.characters.find(c=>c.id===r.characterId).name);
  assert.deepEqual(names,process.argv.slice(4));
  const shot=shots[index];
  console.log(shot.id,names);
  const available=cgPlan(book,shot);
  console.log({currentReferences:available.refs.length});
  // Exercise the exact same old shot with unrelated, pre-existing test bytes.
  // Only this in-memory view has mock portraits, never the file on disk.
  const candidates=roles[index].slice(0,3);
  const mock={...book,characters:book.characters.map(c=>{
    const i=candidates.findIndex(r=>r.characterId===c.id);
    if (i<0) return c;
    const name=['rain-overlay','snow-overlay','fog'][i];
    const dataUrl='data:image/png;base64,'+fs.readFileSync('src/atmosphere/'+name+'.png').toString('base64');
    return {...c,basePortrait:{dataUrl,meta:{id:'offline-'+i,kind:'base',prompt:'offline',
      status:'approved',styleVersion:book.visualStyle.version,designVersion:c.visualDesign.version}}};
  })};
  const plan=cgPlan(mock,shot);
  const prompt=cgPrompt(shot.prompt,plan);
  for (const {name,number} of plan.actors) {
    assert.ok(number && prompt.includes('图'+number+'对应'+name));
  }
  console.log({offlineOnly:true, bindings:plan.actors.map(({name,number})=>[number,name])});
}
