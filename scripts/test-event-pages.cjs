// Offline probe. Arguments are local UTF-8 JSON files {name, genre, text, targets?}.
// No user projects, provider calls or image files are written by this script.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.join(__dirname,'..');
const entry = ['closeup-plan','presentation-scene','visual-shot-resolver','reading-pages']
  .map(key=>"export * from './src/shared/"+key+"'").join(';');
const build = require('esbuild').buildSync({
  stdin:{contents:entry+";export * from './tests/helpers/visual-fixture'",resolveDir:root},
  platform:'node',bundle:true,write:false,loader:{'.png':'dataurl'}
});
const compiled={exports:{}};
new Function('module','exports','require',build.outputFiles[0].text)(compiled,compiled.exports,require);
const api=compiled.exports;
const files=process.argv.slice(2);
assert(files.length,'请提供本地测试作品 JSON 路径');
let total=0;
for(const file of files) {
  const data=JSON.parse(fs.readFileSync(file,'utf8'));
  const book=api.approvedStyle(api.baseProject(data.text.replaceAll('^{}','').replace(/一作「[^」]*」/gu,'')));
  book.visualStyle.genre=data.genre;
  const plan=api.planCloseups(book,0,book.novel.paragraphs.length,'smart');
  assert(plan.scenes.length<=plan.budget.target);
  const drawn=plan.scenes.map(s=>({...s,prompt:'阅读页测试占位',promptStatus:'approved',
    image:{dataUrl:api.PNG_A,meta:{id:'cg-'+s.id,kind:'scene',status:'approved',
      styleVersion:book.visualStyle.version,promptVersion:s.promptVersion,designVersion:0}}}));
  const next=api.attachCloseups(book,drawn,'smart');
  assert.equal(next.scenes.length,drawn.length);
  const seen=new Set();
  for(const [i,p] of next.novel.paragraphs.entries()) {
    let start=p.start;
    for(const cut of api.renpySourceReadingEnds(p.text)) {
      const end=p.start+cut;
      const cg=api.resolveVisualPresentation(next,i,start,{start,end}).cg;
      assert(cg.length<=1,'同页冲突');
      for(const {scene} of cg) {
        const at=api.exactSourceQuoteEnd(book,scene.evidenceRefs[0]);
        assert(start<at && at<=end,'揭露页错位');
        assert(!seen.has(scene.id),'重复显示');
        seen.add(scene.id);
      }
      start=end;
    }
  }
  assert.equal(seen.size,drawn.length,data.name+' 存在未能显示的入选镜头');
  total+=seen.size;
  console.log(data.name,seen.size+'/'+plan.budget.target,data.targets??'',
    drawn.map(s=>(s.paragraphStartIdx+1)+' '+s.closeupFocus).join(' | '));
}
console.log(files.length+' 篇，'+total+' 个插画测试位通过页码核对。');
