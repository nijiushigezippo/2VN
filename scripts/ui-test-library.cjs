// Build actual book bundles in the disposable desktop profile, never in the user's library.
const path = require('node:path');
const fs = require('node:fs');
const {createHash} = require('node:crypto');

module.exports = async function seedLibrary(dir, titles, prepare = () => {}) {
  const root = path.resolve(__dirname, '..');
  const fixture = path.join(dir, 'library-fixture.cjs');
  require('esbuild').buildSync({stdin:{contents:[
    'export {createProject} from "./src/shared/project-utils";',
    'export {writeProjectBundle} from "./src/main/project-bundle";',
    'export {snapshotKey} from "./src/main/work-snapshots";',
    'export {bookPathKey} from "./src/main/portable-profile";',
    'export {summarizeBook} from "./src/shared/bookshelf";'
  ].join('\n'),resolveDir:root},platform:'node',bundle:true,outfile:fixture});
  const {createProject, writeProjectBundle, snapshotKey, bookPathKey, summarizeBook} = require(fixture);
  const records = [];
  for (const [i,title] of titles.entries()) {
    const filePath = path.join(dir, i+'.2VN');
    const book = createProject(['第一章　钟楼', ...Array.from({length:18},(_,n)=>'第'+(n+1)+'声钟响。'),
      '第二章　白夜','故事结束了。'].join('\n'),title);
    book.readingMode = 'text';
    const overrides = prepare(book,i);
    await writeProjectBundle(filePath,book);
    const id = createHash('sha256').update(bookPathKey(filePath)).digest('hex').slice(0,32);
    records.push({id,filePath,recoveryKey:snapshotKey(book),...summarizeBook(book),...overrides});
  }
  fs.writeFileSync(path.join(dir,'recent-projects.json'),JSON.stringify(records));
  return records;
};
