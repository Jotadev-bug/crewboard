import { describe, expect, it } from 'vitest';
import {
  CreateRepositoryRequestSchema,
  CreateTaskReferenceRequestSchema,
  GithubPullRequestDeliverySchema,
  LIMITS,
  parsePullRequestUrl,
  ReferenceBranchSchema,
  ReviewUrlSchema,
  TaskReferenceSchema,
  taskReferenceUrl,
} from './index.js';

const ID = '00000000-0000-4000-8000-000000000001';
const NOW = '2026-12-31T12:00:00.000Z';
const SHA = 'a1'.repeat(20);

describe('pull request links', () => {
  const demo = { canonicalRemote: 'github.com/acme/demo', number: 7 };

  it.each([
    'https://github.com/acme/demo/pull/7',
    ' https://GitHub.com/Acme/Demo/pull/7\n',
    'https://github.com/acme/demo/pull/7/files?token=secret#diff',
  ])('keeps only the repository and the number of %j', (url) => {
    expect(parsePullRequestUrl(url)).toEqual(demo);
  });

  it.each([
    'http://github.com/acme/demo/pull/7',
    'javascript:alert(1)//github.com/acme/demo/pull/7',
    'https://user:token@github.com/acme/demo/pull/7',
    'https://github.com@evil.example/acme/demo/pull/7',
    'https://github.com\\@evil.example/acme/demo/pull/7',
    'https://github.com:8443/acme/demo/pull/7',
    'https://localhost/acme/demo/pull/7',
    'https://github.com/acme/../pull/7',
    'https://github.com/acme/demo/pull/0',
    'https://github.com/acme/demo/pull/7x',
    'https://github.com/acme/demo/pull/9999999999',
    'https://github.com/acme/demo/issues/7',
    'https://github.com/acme/demo/pull/7 https://evil.example',
    '',
  ])('refuses %j', (url) => {
    expect(parsePullRequestUrl(url)).toBeNull();
    const request = { schemaVersion: 1, kind: 'pull_request', url };
    expect(CreateTaskReferenceRequestSchema.safeParse(request).success).toBe(false);
  });
});

describe('branches and commits', () => {
  it.each(['main', 'feat/dev-017', 'fix#1', 'año/ñ', 'v1.2', 'a@b', '分支'])(
    'accepts branch %j',
    (branch) => {
      expect(ReferenceBranchSchema.safeParse(branch).success).toBe(true);
    },
  );

  it.each([
    ...[
      '',
      '@',
      '-f',
      '/a',
      'a/',
      'a//b',
      'a..b',
      '../a',
      'a/.b',
      '.a',
      'a.',
      'a.lock',
      'a.lock/b',
    ],
    ...['a@{1}', 'a b', 'a~1', 'a^', 'a:b', 'a?', 'a*', 'a[b', 'a\\b', 'a\n', 'refs/heads/a'],
    ...['a\u202eb', 'a\u200bb', '\ud800', 'x'.repeat(LIMITS.referenceBranch + 1)],
  ])('refuses branch %j', (branch) => {
    expect(ReferenceBranchSchema.safeParse(branch).success).toBe(false);
  });

  it('needs the whole commit and lowercases it', () => {
    const commit = (commitSha: string) =>
      CreateTaskReferenceRequestSchema.safeParse({
        schemaVersion: 1,
        kind: 'commit',
        repositoryId: ID,
        commitSha,
      });
    expect(commit(SHA.toUpperCase()).data).toMatchObject({ commitSha: SHA });
    expect(commit(SHA.slice(0, 7)).success).toBe(false);
  });

  it('builds a link that is always valid, even for the longest names', () => {
    const remote = `github.com/acme/${'x'.repeat(239)}`;
    const longest = '分'.repeat(LIMITS.referenceBranch);
    expect(ReferenceBranchSchema.safeParse(longest).success).toBe(true);
    const url = taskReferenceUrl(remote, { kind: 'branch', branch: longest });
    expect(ReviewUrlSchema.safeParse(url).success).toBe(true);
    expect(taskReferenceUrl('github.com/acme/demo', { kind: 'branch', branch: 'fix/a#1' })).toBe(
      'https://github.com/acme/demo/tree/fix/a%231',
    );
    expect(taskReferenceUrl('github.com/acme/demo', { kind: 'commit', commitSha: SHA })).toBe(
      `https://github.com/acme/demo/commit/${SHA}`,
    );
  });
});

describe('repositories and references', () => {
  it('stores a single spelling of a repository', () => {
    const parse = (canonicalRemote: string) =>
      CreateRepositoryRequestSchema.safeParse({ schemaVersion: 1, canonicalRemote });
    expect(parse('GitHub.com/Acme/Demo').data?.canonicalRemote).toBe('github.com/acme/demo');
    expect(parse('github.com/acme/demo.GIT').success).toBe(false);
    expect(parse('C:/Users/dev/demo').success).toBe(false);
  });

  it('makes the server say when the state of a pull request is unknown', () => {
    const pullRequest = {
      id: ID,
      repositoryId: ID,
      canonicalRemote: 'github.com/acme/demo',
      url: 'https://github.com/acme/demo/pull/7',
      createdAt: NOW,
      kind: 'pull_request',
      number: 7,
    };
    expect(TaskReferenceSchema.safeParse(pullRequest).success).toBe(false);
    expect(TaskReferenceSchema.safeParse({ ...pullRequest, reported: null }).success).toBe(true);
  });
});

describe('GitHub delivery', () => {
  const delivery = (pullRequest: object) => ({
    action: 'closed',
    repository: { full_name: 'Acme/Demo', private: true },
    pull_request: {
      number: 7,
      title: 'Private title',
      state: 'closed',
      merged: false,
      updated_at: '2026-12-31T12:00:00Z',
      ...pullRequest,
    },
  });

  it('keeps the state and nothing written by people', () => {
    expect(GithubPullRequestDeliverySchema.parse(delivery({}))).toEqual({
      fullName: 'acme/demo',
      number: 7,
      state: 'closed',
      updatedAt: '2026-12-31T12:00:00Z',
    });
    expect(GithubPullRequestDeliverySchema.parse(delivery({ merged: true })).state).toBe('merged');
  });

  it('refuses a state it does not know', () => {
    expect(GithubPullRequestDeliverySchema.safeParse(delivery({ state: 'locked' })).success).toBe(
      false,
    );
  });
});
