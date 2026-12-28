import { mediaInfo } from './media-ref';
import { IMAGE_MAX_FILE_SIZE_BYTES } from './constants';

export function normalizeBaseUrl(input: string, defaultPath: string = '/v1'): string {
  const url = input.trim();
  if (!url) throw new Error('URL 不能为空');
  if (!/^https?:\/\//i.test(url)) throw new Error('URL 必须以 http:// 或 https:// 开头');
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error('URL 格式无效'); }
    if (parsed.username || parsed.password) throw new Error('URL 中不能包含凭证信息');
    if (parsed.search) throw new Error('URL 中不能包含查询参数（可能泄露密钥）');
    if (parsed.hash) throw new Error('URL 中不能包含片段标记');
    if (parsed.protocol === 'http:' && !isLoopback(url)) throw new Error('远程服务请使用 HTTPS；本机服务可以使用 HTTP');
    let path = parsed.pathname;
    if (path.endsWith('/')) path = path.slice(0, -1);
    // If path already contains or ends with defaultPath, use as-is (full endpoint URL)
    if (path === '' || path === defaultPath) {
      path = defaultPath;
    } else if (path.endsWith(defaultPath) || path.includes(defaultPath + '/')) {
      // Already has the version path segment
    } else {
      // Custom path without the version - append defaultPath
      path = path + defaultPath;
    }
    return `${parsed.protocol}//${parsed.host}${path}`;
}

/** Build full endpoint URL from base + endpoint path. Handles cases where base already includes endpoint. */
export function buildEndpointUrl(base: string, endpoint: string): string {
  const b = base.endsWith('/') ? base.slice(0, -1) : base;
  const ep = endpoint.startsWith('/') ? endpoint : '/' + endpoint;
  // If base already ends with the full endpoint path, don't double it
  if (b.endsWith(ep)) return b;
  return b + ep;
}

export function isLoopback(url: string): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname;
    // WHATWG URL includes brackets for IPv6, strip them for comparison
    const clean = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
    return clean === 'localhost' || clean === '127.0.0.1' || clean === '::1' || clean === '0.0.0.0';
  } catch { return false; }
}

export function sanitizeErrorMessage(message: string, secrets: string[] = []): string {
  let clean = message;
  for (const secret of secrets) if (secret) clean = clean.split(secret).join('[API_KEY_REDACTED]');
  return clean
    .replace(/(sk-[A-Za-z0-9_-]{20,})/g, '[API_KEY_REDACTED]')
    .replace(/(Bearer\s+[A-Za-z0-9_.-]+)/gi, '[AUTH_REDACTED]')
    .replace(/(x-api-key:\s*[^\s]+)/gi, '[API_KEY_HEADER_REDACTED]')
    .replace(/(api[_-]?key[^&]*?=)[^&\s]+/gi, '$1[REDACTED]');
}

export function validateMimeType(contentType: string | null, expectedPrefix: string): boolean {
  if (!contentType) return false;
  return contentType.toLowerCase().startsWith(expectedPrefix.toLowerCase());
}

export function dataUrlFromBase64(base64: string, mimeType: string): string {
  return `data:${mimeType};base64,${base64}`;
}

const ALLOWED_IMAGE_MIME = ['image/png', 'image/jpeg', 'image/webp'];
export function isValidDataImageUrl(url: string, maxBytes: number = IMAGE_MAX_FILE_SIZE_BYTES): boolean {
  if (!url.startsWith('data:image/')) {
    const ref = mediaInfo(url);
    return !!ref && ref.length > 0 && ref.length <= maxBytes;
  }
  const match = url.match(/^data:(image\/[a-z+]+);base64,/);
  if (!match) return false;
  const mimeType = match[1].toLowerCase();
  if (!ALLOWED_IMAGE_MIME.includes(mimeType)) return false;
  const base64Part = url.slice(match[0].length);
  if (base64Part.length === 0) return false;
  const padding = base64Part.endsWith('==') ? 2 : base64Part.endsWith('=') ? 1 : 0;
  const decodedBytes = Math.floor(base64Part.length * 0.75) - padding;
  if (decodedBytes > maxBytes) return false;
  try {
    const bytes=atob(base64Part);
    if(mimeType==='image/png')return bytes.startsWith('\x89PNG\r\n\x1a\n');
    if(mimeType==='image/jpeg')return bytes.startsWith('\xff\xd8\xff');
    return bytes.startsWith('RIFF')&&bytes.slice(8,12)==='WEBP';
  } catch { return false; }
}
