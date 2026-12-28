import type { Character } from './schema';

// Longest match wins. Ambiguous and unconfirmed labels block shorter matches.
export function castNames(cast: Character[]) {
  const owners = new Map<string,string | null>();
  const ambiguous=new Set<string>();
  const candidates=new Map<string,string>();
  for (const c of cast) {
    const known = new Set([c.name,...c.resolvedAliases ?? [],...c.mergedNames ?? []]);
    for (const label of [...known,...c.aliases]) {
      const value = label.trim();
      if (!value || value.length > 120) continue;
      if (candidates.has(value) && candidates.get(value)!==c.id) ambiguous.add(value);
      candidates.set(value,c.id);
      if (!known.has(label)) {
        if (!owners.has(value)) owners.set(value,null);
        continue;
      }
      const existing = owners.get(value);
      owners.set(value, existing === undefined || existing === c.id ? c.id : null);
    }
  }
  const byFirst = new Map<string,string[]>();
  for (const s of owners.keys()) {
    if (!byFirst.has(s[0])) byFirst.set(s[0],[]);
    byFirst.get(s[0])!.push(s);
  }
  for (const options of byFirst.values()) options.sort((a,b)=>b.length-a.length);
  return (text:string, visit:(id:string,label:string,at:number)=>void) => {
    for (let i=0;i<text.length;i++) {
      const label = byFirst.get(text[i])?.find(value=>text.startsWith(value,i));
      if (!label) continue;
      const owner=owners.get(label);
      if (owner && !ambiguous.has(label) && label.length>1 && !(/^[a-z0-9]/i.test(label) && /[a-z0-9]/i.test(text[i-1] || '')) &&
        !(/[a-z0-9]$/i.test(label) && /[a-z0-9]/i.test(text[i+label.length] || ''))) visit(owner,label,i);
      i+=label.length-1;
    }
  };
}
