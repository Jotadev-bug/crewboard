import { organizationMembers, organizations } from '@crewboard/database';
import { type MemberRole } from '@crewboard/protocol';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Tx } from '../../database.js';
import { ApiError } from '../../errors.js';
import { isAtLeast } from './roles.js';

// Lock order of every transaction (ADR-002, point 7): user, organization, memberships by user_id,
// invitations, pairing codes, project, columns by id, tasks by id, repositories, references
// by id, hosts, grants, agent sessions, runs, commands, cursor.

/**
 * Serializes whatever a limit of the organization counts, such as its members or its tasks. Does not
 * block foreign keys.
 */
export async function lockOrganization(tx: Tx, orgId: string): Promise<void> {
  const rows = await tx
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .for('no key update');
  if (rows.length === 0) throw new ApiError('not_found');
}

/** Roles of those who are members now, locked until the commit. */
export async function lockMemberships(
  tx: Tx,
  orgId: string,
  userIds: readonly string[],
  strength: 'share' | 'update',
): Promise<Map<string, MemberRole>> {
  const rows = await tx
    .select({ userId: organizationMembers.userId, role: organizationMembers.role })
    .from(organizationMembers)
    .where(
      and(eq(organizationMembers.orgId, orgId), inArray(organizationMembers.userId, [...userIds])),
    )
    .orderBy(asc(organizationMembers.userId))
    .for(strength);
  return new Map(rows.map((row) => [row.userId, row.role]));
}

/**
 * Checks again who acts, now that a removal or a change of role has to wait (ADR-002, point 7).
 * `others` are the memberships that the change also needs, such as the one of the assignee.
 */
export async function lockActor(
  tx: Tx,
  orgId: string,
  actorId: string,
  minimum: MemberRole,
  others: readonly string[] = [],
): Promise<Map<string, MemberRole>> {
  const roles = await lockMemberships(tx, orgId, [actorId, ...others], 'share');
  const role = roles.get(actorId);
  if (!role) throw new ApiError('not_found');
  if (!isAtLeast(role, minimum)) throw new ApiError('forbidden');
  return roles;
}
