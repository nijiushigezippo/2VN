import { dialog } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { COMFY_WORKFLOW_MAX_BYTES } from '../shared/comfy-constants';
import { parseApiWorkflowText } from '../shared/comfy-workflow';

export async function pickComfyWorkflowFile(): Promise<{
  workflow: ReturnType<typeof parseApiWorkflowText>['workflow'];
  fileName: string;
  nodeCount: number;
} | null> {
  const result = await dialog.showOpenDialog({
    title: '导入 ComfyUI API 工作流',
    filters: [
      { name: 'ComfyUI API JSON', extensions: ['json'] },
      { name: '所有文件', extensions: ['*'] }
    ],
    properties: ['openFile']
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const filePath = result.filePaths[0];
  if ((await fs.stat(filePath)).size > COMFY_WORKFLOW_MAX_BYTES) {
    throw new Error(`工作流 JSON 超过 ${COMFY_WORKFLOW_MAX_BYTES / 1024 / 1024}MB 限制`);
  }
  const text = await fs.readFile(filePath, 'utf8');
  const imported = parseApiWorkflowText(text);
  return {
    workflow: imported.workflow,
    fileName: path.basename(filePath),
    nodeCount: imported.nodeCount
  };
}
