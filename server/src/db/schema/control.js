import { sql } from 'drizzle-orm';
import {
  boolean, check, date, index, integer, jsonb, pgTable, primaryKey, smallint, timestamp, unique, uniqueIndex, varchar,
} from 'drizzle-orm/pg-core';
import { createdAt, id, ref, tracked } from './columns.js';
import { companyCode } from './organization.js';

export const appUser = pgTable(
  'app_user',
  {
    id: id(),
    email: varchar('email', { length: 254 }).notNull(),
    displayName: varchar('display_name', { length: 120 }).notNull(),
    /** Empty for someone of the platform, who signs in there. */
    passwordHash: varchar('password_hash', { length: 100 }),
    /** A platform administrator who opened this client. Only in shared installations. */
    isPlatform: boolean('is_platform').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    /** Set when an administrator chose the password; the user must replace it first. */
    mustChangePassword: boolean('must_change_password').notNull().default(false),
    failedLogins: integer('failed_logins').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    ...tracked(),
  },
  (t) => [uniqueIndex('app_user_email_key').on(sql`lower(${t.email})`, t.isPlatform), check('app_user_password', sql`${t.isPlatform} = (${t.passwordHash} is null)`)],
);

/** Only a hash of the cookie value is stored, so a database leak does not leak sessions. */
export const session = pgTable(
  'session',
  {
    tokenHash: varchar('token_hash', { length: 64 }).primaryKey(),
    userId: ref('user_id').notNull().references(() => appUser.id, { onDelete: 'cascade' }),
    csrfToken: varchar('csrf_token', { length: 64 }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('session_user_idx').on(t.userId), index('session_expiry_idx').on(t.expiresAt)],
);

export const role = pgTable('role', {
  id: id(),
  code: varchar('code', { length: 40 }).notNull().unique(),
  name: varchar('name', { length: 80 }).notNull(),
  description: varchar('description', { length: 500 }),
  ...tracked(),
});

export const rolePermission = pgTable(
  'role_permission',
  {
    roleId: ref('role_id').notNull().references(() => role.id, { onDelete: 'cascade' }),
    permission: varchar('permission', { length: 60 }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.permission] })],
);

/** A role held in one company code, or in all the role allows when company_code_id is empty. */
export const userRole = pgTable(
  'user_role',
  {
    id: id(),
    userId: ref('user_id').notNull().references(() => appUser.id, { onDelete: 'cascade' }),
    roleId: ref('role_id').notNull().references(() => role.id),
    companyCodeId: ref('company_code_id').references(() => companyCode.id),
  },
  (t) => [unique('user_role_key').on(t.userId, t.roleId, t.companyCodeId).nullsNotDistinct()],
);

/** A program that uses the interface for ERPs. It holds one role, and only a hash of its token is stored. */
export const apiClient = pgTable('api_client', {
  id: id(),
  name: varchar('name', { length: 120 }).notNull().unique(),
  roleId: ref('role_id').notNull().references(() => role.id),
  /** Empty: all company codes. */
  companyCodeId: ref('company_code_id').references(() => companyCode.id),
  isBlocked: boolean('is_blocked').notNull().default(false),
  /** Records it adds are extended to every company code it covers. */
  extendsNew: boolean('extends_new').notNull().default(false),
  tokenHash: varchar('token_hash', { length: 64 }).unique(),
  tokenCreatedAt: timestamp('token_created_at', { withTimezone: true }),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  ...tracked(),
});

/** Next number per object type, in one company code or shared by all when company_code_id is empty. */
export const numberRange = pgTable(
  'number_range',
  {
    id: id(),
    companyCodeId: ref('company_code_id').references(() => companyCode.id),
    objectType: varchar('object_type', { length: 40 }).notNull(),
    prefix: varchar('prefix', { length: 10 }).notNull().default(''),
    width: integer('width').notNull().default(6),
    nextNumber: integer('next_number').notNull().default(1),
  },
  (t) => [
    unique('number_range_key').on(t.companyCodeId, t.objectType).nullsNotDistinct(),
    check('number_range_width', sql`${t.width} between 1 and 10`),
    check('number_range_next', sql`${t.nextNumber} > 0`),
  ],
);

/** Choices for the whole installation. There is one row. */
export const installationSetting = pgTable(
  'installation_setting',
  {
    id: smallint('id').primaryKey().default(1),
    /** Journals go to an ERP. Without one, everything about exports and ERP codes stays out of sight. */
    erpEnabled: boolean('erp_enabled').notNull().default(false),
    /** Journals posted before this date are not sent. Empty: all are. */
    erpFrom: date('erp_from'),
    ...tracked(),
  },
  (t) => [check('installation_setting_one_row', sql`${t.id} = 1`)],
);

/** Who changed what (SAP: change documents). A trigger makes rows permanent. */
export const changeLog = pgTable(
  'change_log',
  {
    id: id(),
    entityType: varchar('entity_type', { length: 40 }).notNull(),
    entityId: ref('entity_id').notNull(),
    /** The record this one belongs to, so its history shows changes to its parts. */
    parentType: varchar('parent_type', { length: 40 }),
    parentId: ref('parent_id'),
    companyCodeId: ref('company_code_id').references(() => companyCode.id),
    action: varchar('action', { length: 20 }).notNull(),
    changes: jsonb('changes').notNull(),
    userId: ref('user_id').references(() => appUser.id),
    /** Set instead of the user when a program made the change. */
    apiClientId: ref('api_client_id').references(() => apiClient.id),
    changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('change_log_entity_idx').on(t.entityType, t.entityId, t.changedAt),
    index('change_log_parent_idx').on(t.parentType, t.parentId, t.changedAt),
  ],
);

/** Filters and sorting a user saved for a list. */
export const savedView = pgTable(
  'saved_view',
  {
    id: id(),
    userId: ref('user_id').notNull().references(() => appUser.id, { onDelete: 'cascade' }),
    resource: varchar('resource', { length: 40 }).notNull(),
    name: varchar('name', { length: 80 }).notNull(),
    settings: jsonb('settings').notNull(),
    isDefault: boolean('is_default').notNull().default(false),
  },
  (t) => [
    unique('saved_view_name_key').on(t.userId, t.resource, t.name),
    uniqueIndex('saved_view_default_key').on(t.userId, t.resource).where(sql`${t.isDefault}`),
  ],
);
