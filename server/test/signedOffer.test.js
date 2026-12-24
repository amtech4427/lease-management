import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { changeLog, document, documentType, leaseOffer } from '../src/db/schema/index.js';
import { PASSWORD, signLetter, startTestApp } from './helpers.js';
import { saveUser } from '../src/services/setup.js';

/** An offer is accepted with the letter the tenant signed. */

const PDF = Buffer.from('%PDF-1.7\nsigned letter');
let t; let admin; let officer; let manager; let submitted;
const ok = async (promise) => { const r = await promise; if (r.status >= 300) throw new Error(JSON.stringify(r.body)); return r.body; };
const act = (user, offer, action, more = {}) => user('POST', `/api/offers/${offer.id}/${action}`, { version: offer.version, ...more });
const get = async (user, offer) => (await user('GET', `/api/offers/${offer.id}`)).body;
const upload = (user, offer, type = 'signed_offer') => user('POST', `/api/offers/${offer.id}/documents?type=${type}&name=letter.pdf`, PDF);
const remove = (user, offer, file) => user('DELETE', `/api/offers/${offer.id}/documents/${file.id}`);

beforeAll(async () => {
  t = await startTestApp();
  [admin, officer, manager] = await Promise.all(['admin', 'leasing', 'manager'].map((name) => t.signIn(`${name}@example.test`)));
  submitted = (await t.db.select().from(leaseOffer).where(eq(leaseOffer.status, 'submitted')))[0];
});
afterAll(() => t?.close());

describe('the signed letter', () => {
  let offer;

  it('cannot be there before the offer is approved', async () => {
    const before = await get(officer, submitted);
    expect(before).toMatchObject({ documents: [], canUpload: true, hasSignedLetter: false });
    expect(before.documentTypes.map((d) => d.key)).toEqual(['OTHER']);
    expect((await upload(officer, submitted)).body.code).toBe('not_approved');
  });

  it('is needed to accept the offer', async () => {
    offer = await ok(act(manager, await get(manager, submitted), 'approve'));
    if (offer.status !== 'approved') throw new Error('This sample offer needs one approval.');
    offer = await get(officer, offer);
    expect(offer).toMatchObject({ canAccept: true, hasSignedLetter: false });
    expect(offer.documentTypes.map((d) => d.key)).toEqual(['OTHER', 'SIGNED_OFFER']);
    // Another document does not count.
    await ok(upload(officer, offer, 'other'));
    offer = await get(officer, offer);
    expect((await act(officer, offer, 'accept')).body.code).toBe('no_signed_letter');
    offer = await ok(upload(officer, offer));
    expect(offer).toMatchObject({ hasSignedLetter: true });
    expect(offer.documents.find((d) => d.documentType === 'SIGNED_OFFER')).toMatchObject({ fileName: 'letter.pdf', documentTypeText: 'Signed offer letter', revisionNo: offer.revisionNo, canRemove: true });
  });

  it('is opened by those who may see all amounts, and changed by those who may write', async () => {
    const [file] = offer.documents.filter((d) => d.documentType === 'SIGNED_OFFER');
    expect((await officer('GET', `/api/offers/${offer.id}/documents/${file.id}`)).body.toString()).toContain('signed letter');
    await saveUser(t.db, { email: 'looks@example.test', displayName: 'Looks', password: PASSWORD, roles: [{ code: 'VIEWER' }] });
    const viewer = await t.signIn('looks@example.test');
    const seen = await get(viewer, offer);
    expect(seen).toMatchObject({ canUpload: false });
    expect(seen.documents.every((d) => !d.canRemove)).toBe(true);
    expect((await upload(viewer, offer)).status).toBe(403);
    expect((await remove(viewer, offer, file)).status).toBe(403);
    // A file of another offer is not found under this one.
    const [other] = (await ok(officer('GET', '/api/data/offers'))).items.filter((o) => o.id !== offer.id);
    expect((await officer('GET', `/api/offers/${other.id}/documents/${file.id}`)).status).toBe(404);
  });

  it('must be signed again for a new revision', async () => {
    let again = await ok(act(officer, await get(officer, offer), 'revise'));
    expect(again).toMatchObject({ hasSignedLetter: false });
    // The letter of the earlier revision stays as proof.
    const [old] = again.documents.filter((d) => d.documentType === 'SIGNED_OFFER');
    expect(old).toMatchObject({ canRemove: false });
    expect((await remove(officer, again, old)).body.code).toBe('kept');
    again = await ok(act(manager, await ok(act(officer, again, 'submit')), 'approve'));
    again = await get(officer, again);
    expect((await act(officer, again, 'accept')).body.code).toBe('no_signed_letter');
    offer = again;
  });

  it('can be exchanged until the offer is accepted, and is kept from then on', async () => {
    offer = await signLetter(officer, offer);
    const mine = () => offer.documents.find((d) => d.documentType === 'SIGNED_OFFER' && d.revisionNo === offer.revisionNo);
    offer = await ok(remove(officer, offer, mine()));
    expect(offer.hasSignedLetter).toBe(false);
    offer = await signLetter(officer, offer);
    offer = await ok(act(officer, offer, 'accept'));
    expect(offer.status).toBe('accepted');
    expect(offer.documents.some((d) => d.canRemove)).toBe(false);
    expect((await remove(officer, offer, mine())).body.code).toBe('kept');
    expect((await upload(officer, offer)).body.code).toBe('not_approved');
    const entries = await t.db.select().from(changeLog).where(and(eq(changeLog.entityType, 'lease_offer'), eq(changeLog.entityId, offer.id), eq(changeLog.action, 'signed_letter')));
    expect(entries).toHaveLength(3);
    expect((await t.db.select().from(document).where(eq(document.offerId, offer.id))).length).toBe(3);
  });

  it('keeps its document type', async () => {
    const [type] = await t.db.select().from(documentType).where(eq(documentType.code, 'SIGNED_OFFER'));
    for (const change of [{ isBlocked: true }, { forOffers: false }, { forContracts: true }])
      expect((await admin('PATCH', `/api/data/document-types/${type.id}`, { version: type.version, ...change })).body.fields, JSON.stringify(change)).toHaveProperty(Object.keys(change)[0]);
  });
});
