import type { ComfyWorkflow } from '../../src/shared/comfy-workflow';
import { getBuiltinEditWorkflow } from '../../src/shared/comfy-workflow';

/** Minimal /object_info response containing every node class in the bundled edit graph. */
export function editObjectInfo(): Record<string, unknown> {
  const workflow = getBuiltinEditWorkflow();
  const classes = Array.from(new Set(Object.values(workflow).map(node => node.class_type)));
  const info: Record<string, any> = {};
  for (const className of classes) info[className] = { input: { required: {} } };
  // The uploaded filename is injected after this check; it must not be mistaken for a model choice.
  info.LoadImage = { input: { required: { image: [['installed-reference.png']] } } };
  return info;
}

export function objectInfoFor(workflow: ComfyWorkflow): Record<string, unknown> {
  const classes = Array.from(new Set(Object.values(workflow).map(node => node.class_type)));
  const info: Record<string, any> = {};
  for (const className of classes) info[className] = { input: { required: {} } };
  return info;
}
