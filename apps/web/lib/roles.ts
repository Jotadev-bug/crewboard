import { MANAGEABLE_ROLES, MEMBER_ROLES, type MemberRole } from '@crewboard/protocol';

// The API decides on every request (rest.md). This only avoids offering what it would refuse.

export const canManageProjects = (role: MemberRole): boolean =>
  role === 'owner' || role === 'admin';

export const canInvite = (role: MemberRole): boolean => MANAGEABLE_ROLES[role].length > 0;

export const canPairHosts = (role: MemberRole): boolean => role !== 'viewer';

export const canRevokeHost = (role: MemberRole, own: boolean): boolean =>
  role === 'owner' || role === 'admin' || (role === 'member' && own);

/** Linking also needs to own the host of the session (ADR-011). */
export const canLinkSessions = (role: MemberRole): boolean => role !== 'viewer';

/** Only the owner of a host, who answers for that machine (ADR-006). */
export const canGrantControl = (role: MemberRole, own: boolean): boolean =>
  role !== 'viewer' && own;

/** An admin can take grants away, never give them. */
export const canRemoveGrants = canRevokeHost;

/** Stating which session belongs to a run. */
export const canAttachRuns = canGrantControl;

/** `involved`: asked for the run or owns its host (ADR-008). */
export const canCloseRuns = canRevokeHost;

/** Roles that `actor` can give to someone who has `current`. Empty if they cannot touch it. */
export function assignableRoles(actor: MemberRole, current: MemberRole, self: boolean) {
  const mine = MANAGEABLE_ROLES[actor];
  if (!mine.includes(current)) return [];
  // MEMBER_ROLES goes from more to less, and nobody can raise their own.
  return self ? mine.filter((r) => MEMBER_ROLES.indexOf(r) >= MEMBER_ROLES.indexOf(actor)) : mine;
}
