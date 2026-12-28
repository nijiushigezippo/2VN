Now I have a thorough understanding of the codebase. Let me compile the audit report.

---

# Independent Code Review Report — InkScene V0.1.0

**Scope:** Static review of `src/**`, tests, `package.json`, Vite/TS configs  
**Method:** Read-only source audit; no builds or runtime tests executed  
**Status label:** All findings are from static review

---

## Release Blockers (HIGH)

**None confirmed.** No data-loss, crash, or security-critical issues found that would prevent a V0.1.0 release.

---

## Confirmed Actionable Findings

### MED-1: `normalizeBaseUrl` return value discarded — URLs validated but not normalized
**Severity:** Medium | **File:** `src/main/settings.ts:41-42`

**Trigger:** User saves settings after editing the text or image provider base URL (e.g., entering `https://api.openai.com` without trailing `/v1`).

**Consequence:** `normalizeBaseUrl()` runs (and correctly throws on invalid URLs like credential-bearing ones), but its return value is never assigned back to `validated.textProvider.baseUrl` / `validated.imageProvider.baseUrl`. The raw user-entered URL is saved as-is. This means path normalization (auto-appending `/v1`, trimming trailing slashes, fixing bare domains) never takes effect. Users who enter a bare domain like `https://api.openai.com` will get broken API calls (hitting `https://api.openai.com/chat/completions` instead of `/v1/chat/completions`). The default value in the Zod schema includes `/v1`, so this only triggers on user edits — but that is a common workflow.

**Fix:** Assign the return values:
```ts
validated.textProvider.baseUrl = normalizeBaseUrl(validated.textProvider.baseUrl);
validated.imageProvider.baseUrl = normalizeBaseUrl(validated.imageProvider.baseUrl);
```

---

### MED-2: `handleAnalyze` uses stale closure `project` — edits during analysis are lost
**Severity:** Medium | **File:** `src/renderer/App.tsx:130-140`

**Trigger:** User starts AI analysis, then (while analysis runs) navigates to Characters/Scenes page and edits a prompt. Navigation items are not disabled by `busy`, and prompt textareas are not disabled either.

**Consequence:** `handleAnalyze` captures `project` from the closure at call time. When the async IPC completes, `mergeAnalysis(project, r.data)` merges into the stale snapshot, then `setProject(...)` replaces state with the merged result — overwriting any edits the user made during the analysis. The `busy` flag blocks IPC operations but not local state edits.

**Fix:** Use functional setState so the merge operates on current state:
```ts
setProject(prev => {
  if (!prev) return prev;
  const merged = mergeAnalysis(prev, r.data);
  return { ...merged, updatedAt: new Date().toISOString() };
});
```

---

### MED-3: Test connection uses saved settings, not currently displayed settings
**Severity:** Medium | **File:** `src/main/ipc-handlers.ts:55-71` + `src/renderer/App.tsx:259-263`

**Trigger:** User edits text provider settings (URL, model, key) on the settings page, then clicks "测试连接" without clicking "保存设置" first.

**Consequence:** The `testConnection` IPC handler calls `loadSettings()` which reads from `settings.json` on disk — it ignores the unsaved edits in the renderer's form state. The user gets a test result for the old saved configuration but thinks they tested the new one. This is both a UX bug and a functional correctness issue (the primary purpose of a "test" button is to test current input).

**Fix:** Accept current settings as a parameter to `testConnection`, or have the renderer pass the current settings object. Note: session-only keys (not yet saved) also won't be tested, making the problem worse for first-time setup.

---

### MED-4: Drag-and-drop / paste import bypass dirty-guard — unsaved work silently lost
**Severity:** Medium | **File:** `src/renderer/App.tsx:116-121, 430-449`

**Trigger:** User has an unsaved project open and drags a `.txt` file onto the import area, or pastes text and clicks "导入粘贴内容".

**Consequence:** `importFromText()` calls `setProject(p)` directly with no `guardReplace()` check. The user's unsaved changes are discarded without any confirmation prompt. The other entry points (pickNovel, open, demo, new) all have the guard — this pair is the missing one.

**Fix:** Wrap `importFromText` calls with `guardReplace()`:
```ts
const handleDrop = async (e: React.DragEvent) => {
  e.preventDefault(); setDragOver(false);
  const file = e.dataTransfer.files[0];
  if (!file) return;
  if (!await guardReplace()) return;
  const text = await file.text();
  onImportText(text, file.name.replace(/\.txt$/i, ''), 'utf-8');
};
```
Same for `handlePasteImport` and `handleFilePick`.

---

### LOW-1: `handleNew` calls `guardReplace()` twice
**Severity:** Low | **File:** `src/renderer/App.tsx:82-83`

**Trigger:** User clicks "新建" with unsaved changes.

**Consequence:** The confirmation dialog appears twice. Both calls return the same result (nothing changes `dirty` between them), so the second dialog is just redundant and confusing UX.

**Fix:** Remove the duplicate `if (!await guardReplace()) return;` on line 83.

---

### LOW-2: CSP `style-src 'unsafe-inline'` concession
**Severity:** Low | **File:** `src/main/main.ts:50`

**Trigger:** Always active in both dev and production.

**Consequence:** The Content-Security-Policy allows inline styles, which weakens the CSP against style injection attacks. This is common in Electron/Vite apps (styled-components, emotion, inline critical CSS), and is noted for awareness rather than as a V0.1.0 blocker. Script sources are properly restricted (no `unsafe-inline` for scripts in production — only `unsafe-eval` in dev for Vite HMR, which is correct).

**Fix (future):** Consider a CSP nonce for inline styles if a stricter policy is desired.

---

## Verified Correct (Positive Findings)

The following items from the review scope were verified correct through static analysis:

1. **Sandboxed CJS preload with context isolation** — `main.ts:20-27` correctly enables `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`. Preload builds as `.cjs` and uses `contextBridge.exposeInMainWorld`.

2. **Production `file://` path validation** — `validateSender()` in `ipc-handlers.ts:17-27` checks the URL is `file:` protocol, has no query string, and resolves to the exact expected `dist/index.html` path. Dev origin check is also present.

3. **`safeStorage` actual Electron methods** — `settings.ts` uses `safeStorage.encryptString()` / `decryptString()` with base64 encoding. Not a mock or homegrown crypto.

4. **No plaintext key persistence** — Keys are either encrypted in `credentials.json` (when `saveApiKeys` is on) or held only in module-level variables. Settings file contains no keys. Export strips secrets (defense in depth via `delete exportData.apiKey/keys` in `project-io.ts:53-54`).

5. **Prompt approval gates image generation** — Both the renderer (`App.tsx:163, 215`) and the IPC handler (`ipc-handlers.ts:144, 150`) check `promptStatus === 'approved'` before allowing image generation. Editing bumps `promptVersion` and sets status to `'edited'` (revoking approval). Correct flow.

6. **Stale image callback protection** — `generateImage` returns `projectId`, `targetId`, and `promptVersion`. The renderer verifies all three match before applying the result (`App.tsx:169, 221`). Correct pattern.

7. **Non-loopback HTTP restriction** — `url-utils.ts` `normalizeBaseUrl` rejects `http:` for non-loopback hosts. `isLoopback()` correctly handles `localhost`, `127.0.0.1`, `::1`, and `0.0.0.0`.

8. **Image download security** — Provider image URL downloads use `redirect: 'error'`, validate MIME type against allowlist, enforce 10MB size limit (both `content-length` header and actual buffer size), and reject HTTP URLs from different origins.

9. **Imported JSON validation** — `validateProjectImport` does schema validation, then `validateProject` does semantic validation including re-parsing the full text to verify paragraph integrity. Character/scene evidence references are checked against original text.

10. **Request cancellation and busy lock** — `request-ctrl.ts` has symbol-based lock acquisition/release. All async IPC handlers acquire the lock. `cancelAll` aborts the controller and clears lock state.

11. **Both provider formats** — OpenAI Chat Completions (Bearer auth, `response_format`) and Anthropic Messages (`x-api-key` header, `anthropic-version`, no Bearer, no `response_format`) are both implemented with correct wire formats. Local no-key mode omits auth headers.

12. **Error message secret redaction** — All HTTP error responses pass through `sanitizeErrorMessage()` which redacts known keys plus common patterns like `sk-...`, `Bearer ...`, and `x-api-key: ...`. Error messages are also truncated to 1500 chars at the IPC boundary.

13. **Source text retention** — `validateProject` re-parses `fullText` and compares paragraphs/chapters against the canonical parse, ensuring no tampering with paragraph boundaries or text content.

14. **Single-project path safety** — `currentProjectPath` in `project-io.ts` is a single global, updated atomically by each open/save/pick operation. Combined with the busy lock preventing concurrent IPC operations, main-process path and renderer state stay synchronized.

---

## Verification Limitations

- No runtime or integration testing was performed; all findings are from static source reading.
- E2E flows (import → analyze → save → reopen → reader) were traced through code but not executed.
- `safeStorage` encryption-at-rest behavior was not tested against actual OS keychains.
- Edge cases around very large project files (near 10MB limit) were not exercised.
- No fuzzing of JSON import payloads was performed beyond what `validateProject` covers.

---

**Bottom line:** The codebase is well-structured for V0.1.0 with solid security fundamentals (sandbox, CSP, IPC validation, encrypted key storage, input validation). Four medium-severity issues should be addressed (URL normalization, analysis stale-state, test-connection uses saved settings, import dirty-guard), none of which are release-critical data-loss bugs but all of which affect user-facing correctness.