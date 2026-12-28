import { z } from 'zod';
import {
  EmailSchema,
  IdSchema,
  LIMITS,
  nameText,
  SlugSchema,
  TimestampSchema,
} from './primitives.js';
import { MemberRoleSchema } from './states.js';
import { SchemaVersionSchema } from './version.js';

// Accounts, organizations, members and invitations. Routes and permissions: docs/protocol/rest.md.

const DisplayNameSchema = nameText(LIMITS.displayName);
const OrganizationNameSchema = nameText(LIMITS.organizationName);

const NewPasswordSchema = z.string().min(LIMITS.passwordMin).max(LIMITS.passwordMax);
/** Does not repeat the rules for new passwords: a wrong one is just wrong. */
const CurrentPasswordSchema = z.string().min(1).max(LIMITS.passwordMax);

/** 32 random bytes in base64url. The server only stores its SHA-256. Never log it. */
export const InvitationTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

// --- Accounts ---

export const RegisterRequestSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  email: EmailSchema,
  displayName: DisplayNameSchema,
  password: NewPasswordSchema,
  /** Required when the instance is `invite_only`. Registering does not accept the invitation. */
  invitationToken: InvitationTokenSchema.optional(),
});

export const SignInRequestSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  email: EmailSchema,
  password: CurrentPasswordSchema,
});

export const ChangePasswordRequestSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  currentPassword: CurrentPasswordSchema,
  newPassword: NewPasswordSchema,
});

export const ResetPasswordRequestSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  token: z.string().min(1).max(256),
  newPassword: NewPasswordSchema,
});

/** The session token only travels in the cookie, never in a body. */
export const MeResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  user: z.object({ id: IdSchema, email: EmailSchema, displayName: DisplayNameSchema }),
});

// --- Organizations ---

export const OrganizationSchema = z.object({
  id: IdSchema,
  name: OrganizationNameSchema,
  slug: SlugSchema,
  /** Role of whoever asks. It only helps to draw the page: the API decides on every request. */
  role: MemberRoleSchema,
});

export const CreateOrganizationRequestSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  name: OrganizationNameSchema,
  slug: SlugSchema,
});

export const OrganizationResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  organization: OrganizationSchema,
});

export const OrganizationListResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  organizations: z.array(OrganizationSchema).max(LIMITS.organizationsPerUser),
});

// --- Members ---

export const MemberSchema = z.object({
  userId: IdSchema,
  displayName: DisplayNameSchema,
  /** Null unless the reader is an owner, an admin or that person. */
  email: EmailSchema.nullable(),
  role: MemberRoleSchema,
  joinedAt: TimestampSchema,
});

export const MemberListResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  members: z.array(MemberSchema).max(LIMITS.membersPerOrganization),
});

export const UpdateMemberRequestSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  /** The role the caller saw. If it changed meanwhile: `version_conflict`. */
  expectedRole: MemberRoleSchema,
  role: MemberRoleSchema,
});

export const MemberResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  member: MemberSchema,
});

export const RemoveMemberRequestSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  /** Another member, or null to leave the tasks unassigned. Always explicit. */
  reassignTasksTo: IdSchema.nullable(),
});

// --- Invitations ---

export const InvitationSchema = z.object({
  id: IdSchema,
  email: EmailSchema,
  role: MemberRoleSchema,
  /** Null when the operator created it from the command line. */
  invitedByUserId: IdSchema.nullable(),
  createdAt: TimestampSchema,
  /** A pending invitation may already have expired. */
  expiresAt: TimestampSchema,
});

export const CreateInvitationRequestSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  email: EmailSchema,
  role: MemberRoleSchema,
});

export const CreateInvitationResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  invitation: InvitationSchema,
  /** Shown once, with the token after `#` so it stays out of access logs. Never log it. */
  acceptUrl: z.url({ protocol: /^https?$/ }).max(2_048),
});

export const InvitationListResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  invitations: z.array(InvitationSchema).max(LIMITS.pendingInvitationsPerOrganization),
});

/** Body of both `/invitations/preview` and `/invitations/accept`. */
export const InvitationTokenRequestSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  token: InvitationTokenSchema,
});

export const InvitationPreviewResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  organizationName: OrganizationNameSchema,
  email: EmailSchema,
  role: MemberRoleSchema,
  expiresAt: TimestampSchema,
});

export type RegisterRequest = z.infer<typeof RegisterRequestSchema>;
export type SignInRequest = z.infer<typeof SignInRequestSchema>;
export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequestSchema>;
export type ResetPasswordRequest = z.infer<typeof ResetPasswordRequestSchema>;
export type MeResponse = z.infer<typeof MeResponseSchema>;
export type Organization = z.infer<typeof OrganizationSchema>;
export type CreateOrganizationRequest = z.infer<typeof CreateOrganizationRequestSchema>;
export type OrganizationResponse = z.infer<typeof OrganizationResponseSchema>;
export type OrganizationListResponse = z.infer<typeof OrganizationListResponseSchema>;
export type Member = z.infer<typeof MemberSchema>;
export type MemberListResponse = z.infer<typeof MemberListResponseSchema>;
export type UpdateMemberRequest = z.infer<typeof UpdateMemberRequestSchema>;
export type MemberResponse = z.infer<typeof MemberResponseSchema>;
export type RemoveMemberRequest = z.infer<typeof RemoveMemberRequestSchema>;
export type Invitation = z.infer<typeof InvitationSchema>;
export type CreateInvitationRequest = z.infer<typeof CreateInvitationRequestSchema>;
export type CreateInvitationResponse = z.infer<typeof CreateInvitationResponseSchema>;
export type InvitationListResponse = z.infer<typeof InvitationListResponseSchema>;
export type InvitationTokenRequest = z.infer<typeof InvitationTokenRequestSchema>;
export type InvitationPreviewResponse = z.infer<typeof InvitationPreviewResponseSchema>;
