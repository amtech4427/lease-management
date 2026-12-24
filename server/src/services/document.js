import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { appUser, document, documentType } from '../db/schema/index.js';
import { conflict, forbidden, invalid, notFound } from '../errors.js';
import { getRecord, inTransaction, resource } from '../masterdata/engine.js';
import { recordChange } from './changeLog.js';
import { checkType, typesOf } from './documentTypes.js';
import { cleanFileName, fileKind } from './fileStore.js';

/*
 * Files attached to offers, contracts, buildings, spaces and permits. Whoever may see the record may open its files.
 * Offers and contracts have rules of their own (offerDocument.js, contract.js); the others follow the right to change the record.
 */

const MAX_DOCUMENTS = 100;

/** The documents of one record, newest first. `column` says what kind of record it is, for example 'buildingId'. */
export const documentsOf = (db, column, id) => db.select({
  id: document.id, contractVersionId: document.contractVersionId, offerRevisionId: document.offerRevisionId, documentType: document.documentType, documentTypeText: documentType.name, fileName: document.fileName, size: document.size, uploadedAt: document.uploadedAt, uploadedBy: appUser.displayName,
}).from(document).innerJoin(documentType, eq(documentType.code, document.documentType)).leftJoin(appUser, eq(appUser.id, document.uploadedBy)).where(eq(document[column], id)).orderBy(desc(document.uploadedAt), asc(document.id));

/** What the content really is. Anything but PDF, JPG and PNG is refused. */
export function readKind(content) {
  const kind = Buffer.isBuffer(content) ? fileKind(content) : null;
  if (!kind) throw invalid('Only PDF, JPG and PNG files can be uploaded.');
  return kind;
}

/**
 * Stores the file and its entry. `lock` runs first in the same transaction: it checks and locks the record
 * and returns its company code; `more` gives further values of the entry after that. The file is removed again when anything fails.
 */
export async function attach(db, access, files, { column, id, type, name, kind, content, lock, log, more = () => ({}) }) {
  const storageKey = await files.save(content);
  try {
    await inTransaction(db, 'contracts', async (tx) => {
      const companyCodeId = await lock(tx);
      await checkType(tx, column, companyCodeId, type);
      const [{ count }] = await tx.select({ count: sql`count(*)::int` }).from(document).where(eq(document[column], id));
      if (count >= MAX_DOCUMENTS) throw conflict('too_many', `At most ${MAX_DOCUMENTS} documents can be kept here.`);
      const fileName = cleanFileName(name, kind.extension);
      await tx.insert(document).values({ companyCodeId, [column]: id, documentType: type, fileName, mediaType: kind.mediaType, size: content.length, storageKey, uploadedBy: access.user.id, ...more() });
      await log(tx, { fileName: { from: null, to: fileName } });
    });
  } catch (error) {
    await files.remove(storageKey);
    throw error;
  }
}

/** Removes an entry inside a transaction and returns the key of its file, to delete once that is saved. */
export async function detach(tx, column, id, documentId, log) {
  const [removed] = await tx.delete(document).where(and(eq(document.id, documentId), eq(document[column], id))).returning();
  if (!removed) throw notFound('Document');
  await log(tx, { fileName: { from: removed.fileName, to: null } });
  return removed.storageKey;
}

export async function readFileOf(db, files, column, id, documentId) {
  const [found] = await db.select().from(document).where(and(eq(document.id, documentId), eq(document[column], id)));
  if (!found) throw notFound('Document');
  return { ...found, content: await files.read(found.storageKey) };
}

// ---- Buildings, spaces and permits --------------------------------------------------------

function owner(name) {
  const def = resource(name);
  if (!def.documents) throw notFound('This page');
  return def;
}

const companyOf = async (db, def, id) => (await db.select({ id: sql`${def.company}`.mapWith(Number) }).from(def.table).where(eq(def.table.id, id)))[0].id;

async function findToChange(tx, access, name, id) {
  const record = await getRecord(tx, access, name, id);
  if (!record.canEdit) throw forbidden();
  const def = owner(name);
  // Two uploads at once wait for each other, so the limit holds.
  const [{ companyCodeId }] = await tx.select({ companyCodeId: sql`${def.company}`.mapWith(Number) }).from(def.table).where(eq(def.table.id, id)).for('no key update');
  return { record, companyCodeId };
}

const logger = (access, name, action, id) => async (tx, changes) => {
  const def = resource(name);
  const { record, companyCodeId } = await findToChange(tx, access, name, id);
  await recordChange(tx, {
    entityType: def.entity, entityId: id, companyCodeId, action, changes, userId: access.user.id,
    parentType: def.parent ? resource(def.fields[def.parent].to).entity : null, parentId: def.parent ? record[def.parent] : null,
  });
};

export async function listDocuments(db, access, name, id) {
  const def = owner(name);
  const { canEdit } = await getRecord(db, access, name, id);
  const [documents, types] = await Promise.all([documentsOf(db, def.documents.column, id), canEdit ? typesOf(db, def.documents.column, await companyOf(db, def, id)) : []]);
  return { items: documents.map(({ contractVersionId, offerRevisionId, ...d }) => ({ ...d, canRemove: canEdit })), types, canUpload: canEdit };
}

export async function addDocument(db, access, files, name, id, { type: typed, name: fileName }, content) {
  const type = typed.toUpperCase();
  const { column } = owner(name).documents;
  const kind = readKind(content);
  // Checked before anything is written to disk, and again under a lock.
  if (!(await getRecord(db, access, name, id)).canEdit) throw forbidden();
  await checkType(db, column, await companyOf(db, owner(name), id), type);
  await attach(db, access, files, {
    column, id, type, name: fileName, kind, content,
    lock: async (tx) => (await findToChange(tx, access, name, id)).companyCodeId, log: logger(access, name, 'uploaded', id),
  });
  return listDocuments(db, access, name, id);
}

export async function removeDocument(db, access, files, name, id, documentId) {
  const { column } = owner(name).documents;
  const storageKey = await inTransaction(db, name, async (tx) => {
    await findToChange(tx, access, name, id);
    return detach(tx, column, id, documentId, logger(access, name, 'file_removed', id));
  });
  await files.remove(storageKey);
  return listDocuments(db, access, name, id);
}

export async function readDocument(db, access, files, name, id, documentId) {
  const { column } = owner(name).documents;
  await getRecord(db, access, name, id);
  return readFileOf(db, files, column, id, documentId);
}
