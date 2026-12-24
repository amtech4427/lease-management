import { and, eq } from 'drizzle-orm';
import { document, leaseOffer } from '../db/schema/index.js';
import { hiddenAreas, needAll } from '../auth/amounts.js';
import { OFFER } from '../auth/scopes.js';
import { conflict, forbidden } from '../errors.js';
import { inTransaction } from '../masterdata/engine.js';
import { attach, detach, readFileOf, readKind } from './document.js';
import { SIGNED_LETTER } from './documentTypes.js';
import { currentRevision, findOffer, findToChange, getOffer, logOffer, mayRemove } from './offer.js';

/* Files of an offer. The letter the tenant signed belongs to one revision; the offer is accepted with it. */

export async function addOfferDocument(db, access, files, id, { type: typed, name }, content) {
  const type = typed.toUpperCase();
  const kind = readKind(content);
  let offer;
  let offerRevisionId = null;
  const check = async (tx) => {
    offer = await findToChange(tx, access, id);
    if (offer.status === 'withdrawn') throw conflict('withdrawn', 'This offer was withdrawn.');
    if (type !== SIGNED_LETTER) return;
    if (offer.status !== 'approved') throw conflict('not_approved', 'A signed letter belongs to an approved offer.');
    offerRevisionId = (await currentRevision(tx, id)).id;
  };
  // Checked before anything is written to disk, and again under a lock.
  await db.transaction(check);
  await attach(db, access, files, {
    column: 'offerId', id, type, name, kind, content, more: () => ({ offerRevisionId }),
    async lock(tx) { await check(tx); return offer.companyCodeId; },
    log: (tx, changes) => logOffer(tx, access, offer, type === SIGNED_LETTER ? 'signed_letter' : 'uploaded', changes),
  });
  return getOffer(db, access, id);
}

export async function removeOfferDocument(db, access, files, id, documentId) {
  const storageKey = await inTransaction(db, 'offers', async (tx) => {
    const offer = await findToChange(tx, access, id);
    const [found] = await tx.select().from(document).where(and(eq(document.id, documentId), eq(document.offerId, id)));
    if (found && !mayRemove(offer, found, (await currentRevision(tx, id)).id)) throw conflict('kept', 'This document is kept with the offer.');
    return detach(tx, 'offerId', id, documentId, (tx2, changes) => logOffer(tx2, access, offer, 'file_removed', changes));
  });
  await files.remove(storageKey);
  return getOffer(db, access, id);
}

export async function readOfferDocument(db, access, files, id, documentId) {
  await findOffer(db, access, id);
  needAll(await hiddenAreas(db, access, OFFER, leaseOffer, id));
  return readFileOf(db, files, 'offerId', id, documentId);
}
