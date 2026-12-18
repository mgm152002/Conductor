import { describe, expect, it } from 'vitest';
import {
  applyRawJsonToDraft, buildWorkflowSaveInput, createExampleDraft, draftFingerprint, draftToPortableJson,
} from '../../src/renderer/components/workflows/workflow-draft';

const release = {
  name: 'Release review',
  triggers: [{ kind: 'event', config: { branch: 'main' } }],
  requiredContext: ['CHANGELOG.md'],
  inputSchema: { type: 'object' }, outputSchema: null,
  steps: [
    {
      id: 'inspect', description: 'Review changes', requiredCapability: 'objective.fulfill',
      dependsOn: [], requiresApproval: true,
      requiredPermissions: [{ kind: 'filesystem_read', scope: '/project' }],
      policy: { maxRetries: 0, timeoutMs: 5000 },
      branch: { expression: 'approved', whenTrue: ['publish'], whenFalse: [] },
      loop: { continueWhile: 'more', maxIterations: 2 },
      errorRecovery: { kind: 'continue' },
    },
    {
      id: 'publish', description: 'Prepare changelog', requiredCapability: 'objective.fulfill',
      dependsOn: ['inspect'], requiresApproval: false,
    },
  ],
  errorRecovery: { kind: 'abort' },
  validationCriteria: [{ id: 'summary', description: 'nonempty' }],
  memoryUpdates: [{ layer: 'project', key: 'approved', value: false }],
};

describe('workflow editor', () => {
  it('preserves advanced settings and dependencies when editing a step', () => {
    const draft = applyRawJsonToDraft(JSON.stringify(release));
    const original = draftFingerprint(draft);
    const copy = applyRawJsonToDraft(draftToPortableJson(draft));
    expect(draftFingerprint(copy)).toBe(original);
    expect(buildWorkflowSaveInput(copy)).toEqual(release);
    copy.steps[1]!.description = 'Write release notes';
    expect(draftFingerprint(copy)).not.toBe(original);
    const saved = buildWorkflowSaveInput(copy, 'abbde350-98b1-4233-bfe4-c3d21bf4aa4d');
    expect(saved.steps[0]).toEqual(release.steps[0]);
    expect(saved.steps[1]).toMatchObject({ description: 'Write release notes', dependsOn: ['inspect'] });
  });

  it('identifies malformed advanced fields before save', () => {
    const draft = applyRawJsonToDraft(JSON.stringify(release));
    draft.inputSchemaJson = '{';
    expect(() => buildWorkflowSaveInput(draft)).toThrow(/input schema/i);
    draft.inputSchemaJson = 'null';
    draft.steps[0]!.timeoutMs = '-5';
    expect(() => buildWorkflowSaveInput(draft)).toThrow(/timeout/i);
  });

  it('creates a complete example pipeline with a dependency and approval gate', () => {
    const draft = createExampleDraft();
    expect(draft.name).toBe('Release review');
    expect(draft.steps.map((step) => step.id)).toEqual(['research', 'review']);
    expect(draft.steps[1]).toMatchObject({ dependsOn: ['research'], requiresApproval: true });
    expect(draft.requiredContext).toEqual(['CHANGELOG.md']);
    expect(draft.validationCriteria).toHaveLength(1);
    expect(() => buildWorkflowSaveInput(draft)).not.toThrow();
  });
});
