import { sql } from 'drizzle-orm';
import { boolean, check, index, jsonb, numeric, pgTable, smallint, timestamp, unique, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { id, ref, tracked } from './columns.js';
import { leaseContractVersion } from './contract.js';
import { appUser, role } from './control.js';
import { contractType, leaseOfferRevision } from './leasing.js';
import { companyCode } from './organization.js';

const money = (name) => numeric(name, { precision: 19, scale: 4 });

/** Not used any more: the steps became workflows. Kept for one release, so that the data survives a problem with that. */
export const approvalStep = pgTable(
  'approval_step',
  {
    id: id(),
    companyCodeId: ref('company_code_id').notNull().references(() => companyCode.id),
    stepNo: smallint('step_no').notNull(),
    roleId: ref('role_id').notNull().references(() => role.id),
    /** Net rent over the term from which this step is needed. Empty: always. */
    minimumAmount: money('minimum_amount'),
    ...tracked(),
  },
  (t) => [
    unique('approval_step_key').on(t.companyCodeId, t.stepNo),
    check('approval_step_no', sql`${t.stepNo} between 1 and 20`),
    check('approval_step_minimum', sql`${t.minimumAmount} > 0`),
  ],
);

/** Who approves offers and contract changes of a company code (SAP: release strategy). Without kind or type it is for all of them. */
export const workflow = pgTable(
  'workflow',
  {
    id: id(),
    companyCodeId: ref('company_code_id').notNull().references(() => companyCode.id),
    name: varchar('name', { length: 80 }).notNull(),
    subjectKind: varchar('subject_kind', { length: 12 }),
    contractTypeId: ref('contract_type_id').references(() => contractType.id),
    status: varchar('status', { length: 10 }).notNull().default('draft'),
    replacesId: ref('replaces_id').references(() => workflow.id),
    activatedAt: timestamp('activated_at', { withTimezone: true }),
    ...tracked(),
  },
  (t) => [
    uniqueIndex('workflow_active_key').on(t.companyCodeId, sql`coalesce(${t.subjectKind}, '')`, sql`coalesce(${t.contractTypeId}, 0)`).where(sql`${t.status} = 'active'`),
    check('workflow_status', sql`${t.status} in ('draft', 'active', 'retired')`),
    check('workflow_kind', sql`${t.subjectKind} in ('offer', 'activation', 'amendment', 'renewal', 'termination')`),
  ],
);

/** What a step of a workflow and of the plan of a draft have in common. Steps of one stage are decided at the same time. */
const step = () => ({
  id: id(),
  stageNo: smallint('stage_no').notNull(),
  position: smallint('position').notNull(),
  name: varchar('name', { length: 80 }).notNull(),
  roleId: ref('role_id').references(() => role.id),
  userId: ref('user_id').references(() => appUser.id),
  /** Net rent over the term from which this step is needed. Empty: always. */
  minimumAmount: money('minimum_amount'),
  isMandatory: boolean('is_mandatory').notNull().default(true),
});

export const workflowStep = pgTable(
  'workflow_step',
  {
    ...step(),
    workflowId: ref('workflow_id').notNull().references(() => workflow.id, { onDelete: 'cascade' }),
    /** Stays the same in the next version of a workflow. */
    stepKey: uuid('step_key').notNull().defaultRandom(),
  },
  (t) => [
    unique('workflow_step_key').on(t.workflowId, t.stepKey),
    unique('workflow_step_place').on(t.workflowId, t.stageNo, t.position),
    check('workflow_step_decider', sql`num_nonnulls(${t.roleId}, ${t.userId}) = 1`),
    check('workflow_step_minimum', sql`${t.minimumAmount} > 0`),
  ],
);

/** A draft that does not follow the workflow as it is, but has steps of its own. */
export const approvalPlan = pgTable(
  'approval_plan',
  {
    id: id(),
    offerRevisionId: ref('offer_revision_id').unique().references(() => leaseOfferRevision.id),
    contractVersionId: ref('contract_version_id').unique().references(() => leaseContractVersion.id),
    workflowId: ref('workflow_id').notNull().references(() => workflow.id),
    changedBy: ref('changed_by').notNull().references(() => appUser.id),
    changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('approval_plan_subject', sql`num_nonnulls(${t.offerRevisionId}, ${t.contractVersionId}) = 1`)],
);

export const approvalPlanStep = pgTable(
  'approval_plan_step',
  {
    ...step(),
    planId: ref('plan_id').notNull().references(() => approvalPlan.id, { onDelete: 'cascade' }),
    /** The step of the workflow it came from. Empty: added here. */
    sourceKey: uuid('source_key'),
  },
  (t) => [
    unique('approval_plan_step_source').on(t.planId, t.sourceKey),
    unique('approval_plan_step_place').on(t.planId, t.stageNo, t.position),
    check('approval_plan_step_decider', sql`num_nonnulls(${t.roleId}, ${t.userId}) = 1`),
    check('approval_plan_step_minimum', sql`${t.minimumAmount} > 0`),
  ],
);

/** One submitted offer revision or contract change on its way through the steps. */
export const approvalRequest = pgTable(
  'approval_request',
  {
    id: id(),
    companyCodeId: ref('company_code_id').notNull().references(() => companyCode.id),
    offerRevisionId: ref('offer_revision_id').unique().references(() => leaseOfferRevision.id),
    /** A returned change can be submitted again, which starts another request. */
    contractVersionId: ref('contract_version_id').references(() => leaseContractVersion.id),
    amount: money('amount').notNull(),
    status: varchar('status', { length: 10 }).notNull().default('open'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    /** The workflow that applied at submission, and what its draft had changed of it: [{ name, what }]. */
    workflowId: ref('workflow_id').references(() => workflow.id),
    differences: jsonb('differences').notNull().default([]),
  },
  (t) => [
    index('approval_request_open_idx').on(t.companyCodeId).where(sql`${t.status} = 'open'`),
    index('approval_request_version_idx').on(t.contractVersionId),
    uniqueIndex('approval_request_version_open_key').on(t.contractVersionId).where(sql`${t.status} = 'open'`),
    check('approval_request_subject', sql`num_nonnulls(${t.offerRevisionId}, ${t.contractVersionId}) = 1`),
    check('approval_request_status', sql`${t.status} in ('open', 'approved', 'returned', 'rejected', 'cancelled')`),
  ],
);

/** Copied from the setup at submission, so later setup changes do not alter a running request. */
export const approvalRequestStep = pgTable(
  'approval_request_step',
  {
    id: id(),
    requestId: ref('request_id').notNull().references(() => approvalRequest.id),
    stepNo: smallint('step_no').notNull(),
    stageNo: smallint('stage_no').notNull(),
    name: varchar('name', { length: 80 }).notNull(),
    roleId: ref('role_id').references(() => role.id),
    userId: ref('user_id').references(() => appUser.id),
    isMandatory: boolean('is_mandatory').notNull().default(true),
    isAdded: boolean('is_added').notNull().default(false),
    status: varchar('status', { length: 10 }).notNull().default('open'),
    decidedBy: ref('decided_by').references(() => appUser.id),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    comment: varchar('comment', { length: 1000 }),
  },
  (t) => [
    unique('approval_request_step_key').on(t.requestId, t.stepNo),
    // Two levels mean two people.
    unique('approval_request_step_person_key').on(t.requestId, t.decidedBy),
    check('approval_request_step_status', sql`${t.status} in ('open', 'approved', 'returned', 'rejected', 'cancelled')`),
    check('approval_request_step_decider', sql`num_nonnulls(${t.roleId}, ${t.userId}) = 1`),
    check('approval_request_step_decided', sql`(${t.status} = 'open') = (${t.decidedAt} is null)`),
  ],
);
