import React, { useState } from 'react';

export function CharacterPromptRetryButton({ onRetry, disabledReason }: {
  onRetry: () => Promise<boolean>;
  disabledReason?: string | null;
}) {
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [completed, setCompleted] = useState(false);

  async function retry() {
    setRunning(true);
    setError('');
    setCompleted(false);
    try {
      setCompleted(await onRetry());
    } catch (exception) {
      setError(exception instanceof Error ? exception.message : '生成提示词失败，请重试。');
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="reading-scene-retry">
      <button type="button" className="btn btn-ghost" disabled={running || !!disabledReason}
        title={disabledReason ?? '只为当前角色生成新的立绘提示词'} onClick={() => void retry()}>
        {running ? '正在生成立绘提示词…' : '重新生成立绘提示词'}
      </button>
      {error && <p role="alert" className="gate-reason small">{error}</p>}
      {completed && <p role="status" className="reading-source-line">新提示词已写入此角色。</p>}
    </div>
  );
}
