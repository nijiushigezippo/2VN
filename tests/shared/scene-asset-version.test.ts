import { expect, it } from 'vitest';
import { confirmSceneAsset, createGeneratedAsset, getReadableSceneImage } from '../../src/shared/visual-workflow';
import { ProjectSchema } from '../../src/shared/schema';
import { approvedBaseProject, approvedScene, PNG_A, PNG_B } from '../helpers/visual-fixture';

it('keeps a scene image but stops using it after a prompt edit and reapproval', () => {
  let project = approvedScene(approvedBaseProject());
  let scene = project.scenes[0];
  scene.image = createGeneratedAsset(project, { type: 'scene', id: scene.id }, PNG_A, scene.prompt);
  expect(getReadableSceneImage(project, scene)).toBeNull();
  project = confirmSceneAsset(project, scene.id);
  scene = project.scenes[0];
  expect(getReadableSceneImage(project, scene)).toBe(scene.image);
  scene.prompt += '，夜晚';
  scene.promptVersion++;
  scene.promptStatus = 'approved';
  expect(getReadableSceneImage(project, scene)).toBeNull();
  expect(() => confirmSceneAsset(project, scene.id)).toThrow(/已过期/);
  const saved = ProjectSchema.parse(project);
  expect(saved.scenes[0].image?.dataUrl).toBe(PNG_A);
  expect(saved.scenes[0].image?.meta?.promptVersion).toBe(scene.promptVersion - 1);
  scene.image = createGeneratedAsset(project, { type: 'scene', id: scene.id }, PNG_A, scene.prompt);
  project = confirmSceneAsset(project, scene.id);
  expect(getReadableSceneImage(project, project.scenes[0])).toBe(project.scenes[0].image);
});

it('filters current scene images when the global style changes while preserving legacy images', () => {
  let project = approvedScene(approvedBaseProject());
  let scene = project.scenes[0];
  scene.image = createGeneratedAsset(project, { type: 'scene', id: scene.id }, PNG_A, scene.prompt);
  project = confirmSceneAsset(project, scene.id);
  scene = project.scenes[0];
  project.visualStyle.version++;
  expect(getReadableSceneImage(project, scene)).toBeNull();
  scene.image = { dataUrl: PNG_A };
  expect(getReadableSceneImage(project, scene)).toBe(scene.image);
});

it('keeps the approved archived scene visible until a replacement is confirmed', () => {
  let project = approvedScene(approvedBaseProject());
  let scene = project.scenes[0];
  scene.image = createGeneratedAsset(project, { type: 'scene', id: scene.id }, PNG_A, scene.prompt);
  project = confirmSceneAsset(project, scene.id);
  scene = project.scenes[0];
  const previous = scene.image!;
  scene.imageArchive = [previous];
  scene.image = createGeneratedAsset(project, { type: 'scene', id: scene.id }, PNG_B, scene.prompt);
  expect(getReadableSceneImage(project, scene)).toBe(previous);
  project = confirmSceneAsset(project, scene.id);
  expect(getReadableSceneImage(project, project.scenes[0])?.dataUrl).toBe(PNG_B);
});
