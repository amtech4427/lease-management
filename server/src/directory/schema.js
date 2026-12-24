import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgTable, primaryKey, timestamp, uniqueIndex, varchar } from 'drizzle-orm/pg-core';
import { createdAt, id, ref } from '../db/schema/columns.js';

/* The directory: which clients one shared installation serves, and who may open several of them. It holds nothing of the clients themselves. */

export const client = pgTable('client', {
  id: id(),
  /** What people type when they sign in. Small letters, digits and hyphens. */
  code: varchar('code', { length: 20 }).notNull().unique(),
  name: varchar('name', { length: 120 }).notNull(),
  databaseName: varchar('database_name', { length: 60 }).notNull().unique(),
  filesFolder: varchar('files_folder', { length: 60 }).notNull().unique(),
  timeZone: varchar('time_zone', { length: 60 }).notNull().default('UTC'),
  brandColor: varchar('brand_color', { length: 7 }),
  /** File name inside the branding folder. */
  logoFile: varchar('logo_file', { length: 200 }),
  isActive: boolean('is_active').notNull().default(true),
  /** Whether Product Support and Product Development may open this client. */
  supportAccess: boolean('support_access').notNull().default(true),
  createdAt: createdAt(),
});

export const TEAMS = ['development', 'support'];
export const platformAdmin = pgTable('platform_admin', {
  id: id(),
  email: varchar('email', { length: 254 }).notNull(),
  displayName: varchar('display_name', { length: 120 }).notNull(),
  /** Development runs the system and may open every client. Support opens the clients assigned to it. */
  team: varchar('team', { length: 20 }).notNull().default('support'),
  passwordHash: varchar('password_hash', { length: 100 }).notNull(),
  mustChangePassword: boolean('must_change_password').notNull().default(false),
  isActive: boolean('is_active').notNull().default(true),
  failedLogins: integer('failed_logins').notNull().default(0),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('platform_admin_email_key').on(sql`lower(${t.email})`), check('platform_admin_team', sql`${t.team} in ('development', 'support')`)]);

export const platformAdminClient = pgTable('platform_admin_client', {
  adminId: ref('admin_id').notNull().references(() => platformAdmin.id, { onDelete: 'cascade' }),
  clientId: ref('client_id').notNull().references(() => client.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ columns: [t.adminId, t.clientId] })]);

/** Only a hash of the cookie value is stored. */
export const platformSession = pgTable('platform_session', {
  tokenHash: varchar('token_hash', { length: 64 }).primaryKey(),
  adminId: ref('admin_id').notNull().references(() => platformAdmin.id, { onDelete: 'cascade' }),
  csrfToken: varchar('csrf_token', { length: 64 }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: createdAt(),
}, (t) => [index('platform_session_admin_idx').on(t.adminId), index('platform_session_expiry_idx').on(t.expiresAt)]);

/** What happened at system level: who, what, and which client or person it concerned. Without a person it was done from the command line. */
export const platformLog = pgTable('platform_log', {
  id: id(),
  adminId: ref('admin_id').references(() => platformAdmin.id),
  action: varchar('action', { length: 30 }).notNull(),
  clientId: ref('client_id').references(() => client.id),
  personId: ref('person_id').references(() => platformAdmin.id),
  details: jsonb('details').notNull().default({}),
  createdAt: createdAt(),
}, (t) => [index('platform_log_created_idx').on(t.createdAt)]);

/** Work for the service "setup", which alone may make databases: a new client, or opening a blocked one after bringing it up to date. */
export const clientRequest = pgTable('client_request', {
  id: id(),
  kind: varchar('kind', { length: 10 }).notNull(),
  code: varchar('code', { length: 20 }).notNull(),
  /** Of a new client: name, timeZone, brandColor, logoFile, email, displayName. */
  details: jsonb('details').notNull().default({}),
  /** Of the first administrator. Removed when the request ends. */
  passwordHash: varchar('password_hash', { length: 100 }),
  state: varchar('state', { length: 10 }).notNull().default('waiting'),
  message: varchar('message', { length: 1000 }),
  requestedBy: ref('requested_by').references(() => platformAdmin.id),
  createdAt: createdAt(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
}, (t) => [
  uniqueIndex('client_request_open_key').on(t.code).where(sql`${t.state} in ('waiting', 'working')`),
  check('client_request_kind', sql`${t.kind} in ('add', 'open')`),
  check('client_request_state', sql`${t.state} in ('waiting', 'working', 'done', 'failed')`),
]);
