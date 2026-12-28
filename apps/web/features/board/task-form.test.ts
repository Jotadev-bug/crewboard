import type { Task } from '@crewboard/protocol';
import { describe, expect, it } from 'vitest';
import { draftOf, EMPTY_DRAFT, rebase, updateRequest, validateDraft } from './task-form';

const base: Task = {
  id: '50000000-0000-4000-8000-000000000001',
  projectId: '20000000-0000-4000-8000-000000000001',
  columnId: '30000000-0000-4000-8000-000000000001',
  title: 'Original',
  description: 'Texto',
  priority: 'low',
  assigneeUserId: null,
  version: 4,
  createdAt: '2026-12-28T10:00:00.000Z',
  updatedAt: '2026-12-28T10:00:00.000Z',
  archivedAt: null,
};

describe('task form', () => {
  it('explains what the schema refuses', () => {
    const errors = (change: object) => validateDraft({ ...EMPTY_DRAFT, title: 'x', ...change });
    expect(errors({})).toEqual({});
    expect(errors({ title: '   ' }).title).toMatch('Escribe');
    expect(errors({ title: 'x'.repeat(201) }).title).toMatch('200');
    expect(errors({ title: 'a\u202eb' }).title).toMatch('no se admiten');
    expect(errors({ description: 'x'.repeat(20_001) }).description).toMatch('20000');
  });

  it('sends only what changed, with the version that was read', () => {
    expect(updateRequest(base, draftOf(base))).toBeNull();
    expect(updateRequest(base, { ...draftOf(base), priority: 'high' })).toEqual({
      schemaVersion: 1,
      expectedVersion: 4,
      priority: 'high',
    });
  });

  it('keeps my changes over a newer version, and the changes of others in the rest', () => {
    const latest: Task = { ...base, version: 5, title: 'De otra persona', description: 'Nuevo' };
    expect(rebase(base, { ...draftOf(base), title: 'Mío' }, latest)).toEqual({
      title: 'Mío',
      description: 'Nuevo',
      priority: 'low',
      assigneeUserId: null,
    });
  });
});
