'use client';

import { CreateProjectRequestSchema, PROTOCOL_VERSION } from '@crewboard/protocol';
import { Field, TextArea, TextInput } from '@crewboard/ui';
import { text } from '../../lib/text';
import { invalidFields } from '../shell/errors';

export interface ProjectDraft {
  name: string;
  description: string;
}

export const checkProject = (draft: ProjectDraft) =>
  invalidFields(
    CreateProjectRequestSchema,
    { schemaVersion: PROTOCOL_VERSION, ...draft },
    { name: text.projects.nameInvalid, description: text.projects.descriptionInvalid },
  );

export function ProjectFields({
  draft,
  errors,
  onChange,
}: {
  draft: ProjectDraft;
  errors: Partial<Record<keyof ProjectDraft, string>>;
  onChange: (change: Partial<ProjectDraft>) => void;
}) {
  return (
    <>
      <Field label={text.projects.name} error={errors.name}>
        {(control) => (
          <TextInput
            {...control}
            data-autofocus=""
            autoComplete="off"
            value={draft.name}
            onChange={(event) => onChange({ name: event.target.value })}
          />
        )}
      </Field>
      <Field label={text.projects.description} error={errors.description}>
        {(control) => (
          <TextArea
            {...control}
            rows={4}
            value={draft.description}
            onChange={(event) => onChange({ description: event.target.value })}
          />
        )}
      </Field>
    </>
  );
}
