import { and, asc, eq, sql } from 'drizzle-orm';
import { documentType, masterExtension } from '../db/schema/index.js';
import { invalid } from '../errors.js';

/** The type every signed copy of a contract has. Activating a contract looks for it. */
export const SIGNED = 'SIGNED_CONTRACT';

/** The type of the letter a tenant signed. Accepting an offer looks for it. */
export const SIGNED_LETTER = 'SIGNED_OFFER';

/** Types the application needs itself: the one place where each is used, and why it cannot change. */
const FIXED = {
  [SIGNED]: ['forContracts', 'Contracts are activated with a signed copy, so this type stays in use for contracts only.'],
  [SIGNED_LETTER]: ['forOffers', 'Offers are accepted with a signed letter, so this type stays in use for offers only.'],
};
export const FIXED_TYPES = Object.keys(FIXED);

/** Where a type can be used, by the column of the document table that says what the file belongs to. */
const PLACES = { offerId: 'forOffers', contractId: 'forContracts', buildingId: 'forBuildings', spaceId: 'forSpaces', permitId: 'forPermits' };

/** The types to choose from for an offer, contract, building, space or permit of a company code. */
export const typesOf = (db, column, companyCodeId) => db.select({ key: documentType.code, text: documentType.name }).from(documentType)
  .where(and(eq(documentType[PLACES[column]], true), eq(documentType.isBlocked, false),
    sql`exists (select 1 from ${masterExtension} where ${masterExtension.documentTypeId} = ${documentType.id} and ${masterExtension.companyCodeId} = ${companyCodeId})`)).orderBy(asc(documentType.name));

export async function checkType(db, column, companyCodeId, type) {
  const isOffered = (await typesOf(db, column, companyCodeId)).some(({ key }) => key === type);
  // Held until the file is saved, so that nobody can withdraw the type in between.
  const held = isOffered ? await db.select({ id: masterExtension.id }).from(masterExtension).innerJoin(documentType, eq(documentType.id, masterExtension.documentTypeId))
    .where(and(eq(documentType.code, type), eq(masterExtension.companyCodeId, companyCodeId))).for('share', { of: masterExtension }) : [];
  if (!held.length) throw invalid('Some fields need correcting.', { type: 'Choose a document type from the list.' });
}

/** Rules for the record type `document-types`, called before saving. */
export function checkDocumentType(values, errors) {
  const places = Object.values(PLACES);
  if (!FIXED_TYPES.includes(values.code)) {
    if (!places.some((place) => values[place])) errors.forContracts ??= 'Choose at least one place where this type is used.';
    return;
  }
  const [used, message] = FIXED[values.code];
  for (const place of places) if (Boolean(values[place]) !== (place === used)) errors[place] ??= message;
  if (values.isBlocked) errors.isBlocked ??= message;
}
