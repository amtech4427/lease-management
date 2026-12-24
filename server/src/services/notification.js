import { and, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { appUser, businessPartner, leaseContract, leaseContractVersion, leaseOffer, leaseOfferRevision, notification } from '../db/schema/index.js';
import { CONTRACT, OFFER } from '../auth/scopes.js';

/*
 * What happened and concerns one person: a step they can decide, or a decision on what they submitted.
 * Written in the transaction of the event. Names are read when shown, and only for records the reader may still see.
 */

const MOST = 50;

/** Tells people about an offer revision or contract version. Each person hears of it once, and nobody of what they did themselves. */
export async function notify(tx, { offerRevisionId, contractVersionId }, people, { kind, actorId = null, comment = null, requestId, stepId = null }) {
  const users = [...new Set(people)].filter((id) => id && id !== actorId);
  if (!users.length) return;
  const [about] = offerRevisionId
    ? await tx.select({ offerId: leaseOfferRevision.offerId, versionNo: leaseOfferRevision.revisionNo }).from(leaseOfferRevision).where(eq(leaseOfferRevision.id, offerRevisionId))
    : await tx.select({ contractId: leaseContractVersion.contractId, versionNo: leaseContractVersion.versionNo }).from(leaseContractVersion).where(eq(leaseContractVersion.id, contractVersionId));
  await tx.insert(notification).values(users.map((userId) => ({ userId, ...about, kind, actorId, comment, requestId, stepId })));
}

const TO_DO = inArray(notification.kind, ['to_approve', 'assigned']);
/** Nobody has to look at a step that is decided. */
export const settleStep = (tx, stepId) => tx.update(notification).set({ readAt: sql`now()` }).where(and(eq(notification.stepId, stepId), TO_DO, isNull(notification.readAt)));
/** Whoever decided or gave away a step cannot decide another one of the same request. */
export const settlePerson = (tx, requestId, userId) => tx.update(notification).set({ readAt: sql`now()` })
  .where(and(eq(notification.requestId, requestId), eq(notification.userId, userId), TO_DO, isNull(notification.readAt)));
export const settleRequests = (tx, ids) => tx.update(notification).set({ readAt: sql`now()` }).where(and(inArray(notification.requestId, ids), TO_DO, isNull(notification.readAt)));

const joined = (query) => query.leftJoin(leaseOffer, eq(leaseOffer.id, notification.offerId)).leftJoin(leaseContract, eq(leaseContract.id, notification.contractId));
const readable = (access) => and(eq(notification.userId, access.user.id), or(
  and(isNotNull(notification.offerId), access.within('offer.read', OFFER)), and(isNotNull(notification.contractId), access.within('contract.read', CONTRACT)),
));

export async function countUnread(db, access) {
  const [{ count }] = await joined(db.select({ count: sql`count(*)::int` }).from(notification)).where(and(readable(access), isNull(notification.readAt)));
  return count;
}

export async function listNotifications(db, access) {
  const [items, unread] = await Promise.all([
    joined(db.select({
      id: notification.id, kind: notification.kind, resource: sql`case when ${notification.offerId} is null then 'contracts' else 'offers' end`,
      recordId: sql`coalesce(${notification.offerId}, ${notification.contractId})`.mapWith(Number), versionNo: notification.versionNo,
      changeKind: sql`(select case ${leaseContractVersion.kind} when 'original' then 'activation' else ${leaseContractVersion.kind} end from ${leaseContractVersion}
        where ${leaseContractVersion.contractId} = ${notification.contractId} and ${leaseContractVersion.versionNo} = ${notification.versionNo})`,
      code: sql`coalesce(${leaseOffer.code}, ${leaseContract.code})`, name: businessPartner.name, actor: appUser.displayName, comment: notification.comment,
      createdAt: notification.createdAt, isRead: sql`${notification.readAt} is not null`,
    }).from(notification)).innerJoin(businessPartner, sql`${businessPartner.id} = coalesce(${leaseOffer.partnerId}, ${leaseContract.partnerId})`)
      .leftJoin(appUser, eq(appUser.id, notification.actorId)).where(readable(access)).orderBy(desc(notification.createdAt), desc(notification.id)).limit(MOST),
    countUnread(db, access),
  ]);
  return { items, unread };
}

/** Marks some or all of one's own notifications as read. */
export async function readNotifications(db, access, { ids, all }) {
  await db.update(notification).set({ readAt: sql`now()` })
    .where(and(eq(notification.userId, access.user.id), isNull(notification.readAt), all ? undefined : inArray(notification.id, ids?.length ? ids : [0])));
  return { unread: await countUnread(db, access) };
}

/** Read ones go after 90 days, the others after a year. */
export const deleteOldNotifications = (db) => db.delete(notification)
  .where(sql`${notification.createdAt} < now() - (case when ${notification.readAt} is null then interval '365 days' else interval '90 days' end)`);
