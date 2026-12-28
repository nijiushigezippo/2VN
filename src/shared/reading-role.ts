import type { Character,Project } from './schema';
import { castNames } from './cast-names';
import { worldKnownPerson, worldPortraitCharacter } from './worldbible';
import { compilePresentationSegments } from './novel-presentation';

const indexes = new WeakMap<Character[], ReturnType<typeof castNames> | null>();
function scanner(book:Project) {
  if (!indexes.has(book.characters)) indexes.set(book.characters,
    book.characters.some(c=>c.readingRole?.name) ? castNames(book.characters) : null);
  return indexes.get(book.characters);
}

// Work in source UTF-16 offsets. Only the final display string may change length.
export function roleText(book:Project, index:number, start:number, end:number) {
  const p=book.novel.paragraphs[index];
  const text=book.novel.fullText.slice(start,end);
  const scan=scanner(book);
  if (!scan || !p) return text;
  let rendered='', cursor=0;
  const segments=compilePresentationSegments(book,p);
  scan(text,(id,label,i)=>{
    const offset=start+i;
    const actor=worldPortraitCharacter(book,id,offset+label.length,label);
    const role=actor?.readingRole;
    if (!actor || !role?.name || (label!==actor.name && book.worldBible &&
        !worldKnownPerson(book,id,label,offset+label.length))) return;
    const segment=segments.find(s=>p.start+s.start<=offset && offset+label.length<=p.start+s.end);
    if (!segment || !(segment.type==='dialogue' ? role.speech : role.narration)) return;
    rendered+=text.slice(cursor,i)+role.name;
    cursor=i+label.length;
  });
  return rendered+text.slice(cursor);
}

export function roleSpeaker(actor:Character | undefined, name:string|null|undefined) {
  const role=actor?.readingRole;
  return role?.speech && role.name && name ? role.name : name;
}

// Explicit boundary before handing a project to providers, including reference-image jobs.
export function forModels(book:Project):Project {
  if (!book.series && !book.characters.some(c=>c.readingRole)) return book;
  const {series:_,...source}=book;
  return {...source,characters:book.characters.map(({readingRole,...c})=>c)};
}
