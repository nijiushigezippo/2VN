import { describe, it, expect } from 'vitest';
import { normalizeBaseUrl, buildEndpointUrl, isLoopback, sanitizeErrorMessage, isValidDataImageUrl } from '../../src/shared/url-utils';

describe('url-utils', () => {
  describe('normalizeBaseUrl', () => {
    it('adds default /v1 to bare domain', () => {
      expect(normalizeBaseUrl('https://api.openai.com')).toBe('https://api.openai.com/v1');
    });

    it('preserves existing /v1', () => {
      expect(normalizeBaseUrl('https://api.openai.com/v1')).toBe('https://api.openai.com/v1');
    });

    it('handles trailing slash', () => {
      expect(normalizeBaseUrl('https://api.openai.com/')).toBe('https://api.openai.com/v1');
    });

    it('handles custom path + appends /v1', () => {
      expect(normalizeBaseUrl('https://example.com/proxy')).toBe('https://example.com/proxy/v1');
    });

    it('preserves full endpoint URL that already includes /v1/chat', () => {
      const result = normalizeBaseUrl('https://example.com/v1/chat');
      expect(result).toBe('https://example.com/v1/chat');
    });

    it('rejects URL with credentials', () => {
      expect(() => normalizeBaseUrl('https://user:pass@example.com')).toThrow(/凭证/);
    });

    it('rejects URL with query params', () => {
      expect(() => normalizeBaseUrl('https://example.com?key=secret')).toThrow(/查询参数/);
    });

    it('rejects non-http(s) URL', () => {
      expect(() => normalizeBaseUrl('ftp://example.com')).toThrow(/http/);
    });

    it('rejects empty URL', () => {
      expect(() => normalizeBaseUrl('')).toThrow(/不能为空/);
    });
  });

  describe('buildEndpointUrl', () => {
    it('appends endpoint to base', () => {
      expect(buildEndpointUrl('https://api.openai.com/v1', '/chat/completions'))
        .toBe('https://api.openai.com/v1/chat/completions');
    });

    it('does not double endpoint if base already contains it', () => {
      expect(buildEndpointUrl('https://api.openai.com/v1/chat/completions', '/chat/completions'))
        .toBe('https://api.openai.com/v1/chat/completions');
    });

    it('handles localhost', () => {
      expect(buildEndpointUrl('http://localhost:1234/v1', '/chat/completions'))
        .toBe('http://localhost:1234/v1/chat/completions');
    });
  });

  describe('isLoopback', () => {
    it('detects localhost', () => {
      expect(isLoopback('http://localhost:1234/v1')).toBe(true);
    });

    it('detects 127.0.0.1', () => {
      expect(isLoopback('http://127.0.0.1:8080/')).toBe(true);
    });

    it('detects IPv6 ::1 with brackets', () => {
      expect(isLoopback('http://[::1]:1234/v1')).toBe(true);
    });

    it('detects 0.0.0.0', () => {
      expect(isLoopback('http://0.0.0.0:8000/')).toBe(true);
    });

    it('returns false for remote domain', () => {
      expect(isLoopback('https://api.openai.com/v1')).toBe(false);
    });

    it('returns false for invalid URL', () => {
      expect(isLoopback('not a url')).toBe(false);
    });
  });

  describe('sanitizeErrorMessage', () => {
    it('redacts OpenAI-style API keys', () => {
      const msg = 'Error with key sk-abc123def456ghi789jkl012mnop in request';
      const result = sanitizeErrorMessage(msg);
      expect(result).toContain('[API_KEY_REDACTED]');
      expect(result).not.toContain('sk-abc123');
    });

    it('redacts Bearer tokens', () => {
      const msg = 'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9';
      const result = sanitizeErrorMessage(msg);
      expect(result).toContain('[AUTH_REDACTED]');
    });
  });

  describe('isValidDataImageUrl', () => {
    it('accepts PNG data URL', () => {
      const png = 'data:image/png;base64,iVBORw0KGgo=';
      expect(isValidDataImageUrl(png)).toBe(true);
    });

    it('accepts JPEG data URL', () => {
      const jpg = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
      expect(isValidDataImageUrl(jpg)).toBe(true);
    });

    it('accepts WebP data URL', () => {
      const webp = 'data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA';
      expect(isValidDataImageUrl(webp)).toBe(true);
    });

    it('rejects SVG data URL', () => {
      const svg = 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=';
      expect(isValidDataImageUrl(svg)).toBe(false);
    });

    it('rejects non-base64 data URL', () => {
      expect(isValidDataImageUrl('data:image/png,hello')).toBe(false);
    });

    it('rejects empty base64', () => {
      expect(isValidDataImageUrl('data:image/png;base64,')).toBe(false);
    });

    it('rejects non-image data URL', () => {
      expect(isValidDataImageUrl('data:text/plain;base64,aGVsbG8=')).toBe(false);
    });

    it('rejects URLs exceeding size limit', () => {
      // 4 chars base64 = ~3 bytes; 20KB base64 = ~15KB decoded
      const big = Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.alloc(15000)]).toString('base64');
      const url = `data:image/png;base64,${big}`;
      // This small fixture fits the default image budget.
      expect(isValidDataImageUrl(url)).toBe(true);
      // But with small limit it should fail
      expect(isValidDataImageUrl(url, 1000)).toBe(false);
    });
  });
});
