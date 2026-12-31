import React, { useRef, useState } from 'react';
import type { Project } from '@shared/schema';
import type { Result } from '@shared/bridge';
import type { ReaderTarget, SlotChoice } from '@shared/live-reader-api';
import { hasStoryEdits, storyConflict, storyVersion } from '@shared/story-entry';
import { ArtDialog } from '../components/ArtCard';
import { StoryMenu, type StoryAction } from '../components/StoryMenu';
import { chooseRecoveryCandidate, liveReaderBridge, hasLiveReaderRecovery } from '../live-reader';

type SwitchChoice = 'save' | 'discard' | 'cancel';
type Choice = 'local' | 'saved' | 'cancel';
type Selection = { saved: Project; resolve(choice: Choice): void };
type OpenResult = { project: Project; filePath: string; recovered: boolean; selected: boolean; target?: ReaderTarget; load?: SlotChoice };

export function useProjectOpen(paused: boolean, backLabel: string) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const [entry, setEntry] = useState<{ book: Project; pinKey: string; finish(action: StoryAction | null): void } | null>(null);
  const [unsaved, setUnsaved] = useState<{ title: string; canSave: boolean; finish(leave: SwitchChoice): void } | null>(null);
  function confirmSwitch(leave: SwitchChoice) {
    unsaved?.finish(leave);
    setUnsaved(null);
  }
  const preferProject = useRef(false);
  const [chapters, setChapters] = useState<{ book: Project; finish: (index: number | null) => void } | null>(null);
  function pickChapter(book: Project) {
    return new Promise<number | null>(finish => setChapters({ book, finish }));
  }
  function jump(index: number | null) {
    chapters?.finish(index);
    setChapters(null);
  }
  function pickStory(book: Project, pinKey: string) {
    return new Promise<StoryAction | null>(finish => setEntry({ book, pinKey, finish }));
  }
  const dismissStory = () => setEntry(null);
  const choose = (choice: Choice) => {
    selection?.resolve(choice);
    setSelection(null);
  };

  async function open(recentId: string | undefined, unsavedTitle: () => Promise<string | null>,
      saveBeforeSwitch: (() => Promise<boolean>) | undefined, destination?: 'start' | 'chapters', menuKey?: string): Promise<Result<OpenResult | null>> {
    const result = await window.inkscene.stageOpen(recentId);
    if (!result.ok) return result;
    if (!result.data) return { ok: true, data: null };
    const { project: saved, filePath, token } = result.data;
    let accepted = false;
    try {
      const api = liveReaderBridge();
      const recovery = hasLiveReaderRecovery(api) ? await api.liveReaderRecovery(saved).catch(() => null) : null;
      const latest = recovery?.ok ? chooseRecoveryCandidate(saved, recovery.data, true) : null;
      const choice = latest && storyConflict(saved, latest)
        ? await new Promise<Choice>(resolve => setSelection({ saved, resolve })) : 'local';
      if (choice === 'cancel') return { ok: true, data: null };
      const project = storyVersion(saved, latest, choice === 'saved');
      const action = menuKey ? await pickStory(project, menuKey) : undefined;
      if (action === null) return { ok: true, data: null };
      let target: ReaderTarget | undefined = action?.kind === 'start' || destination === 'start'
        ? { index: 0, restart: true } : undefined;
      if (destination === 'chapters') {
        const index = await pickChapter(project);
        if (index === null) return { ok: true, data: null };
        target = { index };
      }
      const title = await unsavedTitle();
      if (title) {
        const decision = await new Promise<SwitchChoice>(finish => setUnsaved({ title, canSave:!!saveBeforeSwitch, finish }));
        if (decision === 'cancel' || (decision === 'save' && !await saveBeforeSwitch?.())) return { ok:true, data:null };
      }
      const confirmed = await window.inkscene.resolveOpen(token, true);
      if (!confirmed.ok) return confirmed;
      accepted = true;
      return { ok: true, data: { project, filePath, target, recovered: hasStoryEdits(saved, project), selected: !!destination || !!latest || !!action,
        load: action?.kind === 'load' ? action.choice : undefined } };
    } finally {
      if (!accepted) {
        dismissStory();
        await window.inkscene.resolveOpen(token, false).catch(() => {});
      }
    }
  }

  const storyDialog = entry && <StoryMenu book={entry.book} pinKey={entry.pinKey} paused={paused} finish={entry.finish} backLabel={backLabel}/>;
  const recoveryDialog = unsaved ? <ArtDialog title="切换作品" close={() => confirmSwitch('cancel')}>
    <div className="recovery-options">
      <p>《{unsaved.title}》还有未保存的更改。</p>
      {unsaved.canSave && <button onClick={() => confirmSwitch('save')}>保存并切换</button>}
      <button onClick={() => confirmSwitch('discard')}>放弃更改并切换</button>
      <button onClick={() => confirmSwitch('cancel')}>留在当前作品</button>
    </div>
  </ArtDialog> : selection && <ArtDialog title="选择要保留的素材" close={() => choose('cancel')}>
    <div className="recovery-options">
      <p>《{selection.saved.novel.title || selection.saved.name}》有两份不同的手动编辑记录。两种选择都保留最近的阅读进度，项目文件不会自动改写。</p>
      <button onClick={() => choose('local')}>使用本机最近编辑的素材</button>
      <button onClick={() => choose('saved')}>使用项目文件中的素材</button>
    </div>
  </ArtDialog>;
  const chapterDialog = chapters && <ArtDialog title="章节目录" close={() => jump(null)}>
    <div className="recovery-options">
      <p>{chapters.book.novel.title || chapters.book.name}</p>
      {chapters.book.novel.chapters.map(chapter =>
        <button key={chapter.id} onClick={() => jump(chapter.paragraphStartIdx)}>{chapter.title || '正文'}</button>)}
      {!chapters.book.novel.chapters.length && <button onClick={() => jump(0)}>正文</button>}
    </div>
  </ArtDialog>;
  return { open, preferProject, recoveryDialog, pickChapter, chapterDialog, pickStory, storyDialog, dismissStory };
}
