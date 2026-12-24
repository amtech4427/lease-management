import { sql } from 'drizzle-orm';
import { check, index, pgTable, smallint, timestamp, varchar } from 'drizzle-orm/pg-core';
import { approvalRequest, approvalRequestStep } from './approval.js';
import { id, ref } from './columns.js';
import { leaseContract } from './contract.js';
import { appUser } from './control.js';
import { leaseOffer } from './leasing.js';

/** Something that happened and concerns one person. Work that is open is calculated instead (services/actionItems.js). */
export const notification = pgTable(
  'notification',
  {
    id: id(),
    userId: ref('user_id').notNull().references(() => appUser.id),
    kind: varchar('kind', { length: 12 }).notNull(),
    offerId: ref('offer_id').references(() => leaseOffer.id),
    contractId: ref('contract_id').references(() => leaseContract.id),
    /** Which revision of the offer or version of the contract it is about. */
    versionNo: smallint('version_no').notNull(),
    requestId: ref('request_id').references(() => approvalRequest.id),
    /** The step to decide. Once it is decided, there is nothing left to tell. */
    stepId: ref('step_id').references(() => approvalRequestStep.id),
    /** Who did it. Empty: the system. */
    actorId: ref('actor_id').references(() => appUser.id),
    comment: varchar('comment', { length: 1000 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    readAt: timestamp('read_at', { withTimezone: true }),
  },
  (t) => [
    index('notification_user_idx').on(t.userId, t.createdAt),
    index('notification_step_idx').on(t.stepId),
    index('notification_request_idx').on(t.requestId),
    check('notification_kind', sql`${t.kind} in ('to_approve', 'assigned', 'approved', 'returned', 'rejected')`),
    check('notification_subject', sql`num_nonnulls(${t.offerId}, ${t.contractId}) = 1`),
  ],
);
