import { MEMBER_ROLES, type MemberRole } from '@crewboard/protocol';

/** MEMBER_ROLES goes from most to least. */
export const isAtLeast = (role: MemberRole, minimum: MemberRole): boolean =>
  MEMBER_ROLES.indexOf(role) <= MEMBER_ROLES.indexOf(minimum);
