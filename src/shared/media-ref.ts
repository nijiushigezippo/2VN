// Session URLs are opaque outside the application. Only the desktop process
// can resolve them to bytes. They must never be serialized into portable files.
export const MEDIA_PREFIX = 'inkasset://media/';
let registered: (url: string) => boolean = () => false;
export function setMediaValidator(check: (url: string) => boolean) { registered = check; }
export function mediaInfo(url: string) {
  if (!url.startsWith(MEDIA_PREFIX) || url.length > 260) return;
  const match = /^inkasset:\/\/media\/([a-f0-9]{32})\/([a-f0-9]{64})\/(png|jpeg|webp)\/(\d{1,9})\/(src1-\d+-[a-f0-9]{28})$/.exec(url);
  if (!match || !registered(url)) return;
  return { hash: match[2], mime: 'image/' + match[3], length: Number(match[4]), fingerprint: match[5] };
}
