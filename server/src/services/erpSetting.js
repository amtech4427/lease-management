import { and, eq, gte, inArray, isNull, or, sql } from 'drizzle-orm';
import { apiClient, exportBatch, installationSetting, journalEntry } from '../db/schema/index.js';
import { AppError, conflict, forbidden } from '../errors.js';
import { readValues, throwIfAny } from '../masterdata/values.js';
import { difference, recordChange } from './changeLog.js';

/*
 * Whether this installation works with an ERP. It starts without one: posting, journals, statements and reports work
 * the same, and nothing is exported. Once an administrator switches the ERP on, journals from a chosen date on go to it.
 */

const LOGGED = ['erpEnabled', 'erpFrom'];

export async function erpSetting(db) {
  const [row] = await db.select().from(installationSetting);
  return row;
}

export const hasErp = async (db) => (await erpSetting(db)).erpEnabled;

/** Stops whatever only makes sense with an ERP. */
export async function needsErp(db) {
  if (!(await hasErp(db))) throw new AppError(403, 'erp_off', 'The connection to an ERP is switched off. An administrator can switch it on under Configuration → ERP access.');
}

/**
 * Settles which journals the ERP needs. Runs after every step that can change that: posting, a reversal, a rejection, a cancelled export, a new setting.
 * - Journals from before the start date stay here, except reversals of what the ERP has or may still take.
 * - A journal the ERP never took and its reversal cancel each other out.
 * - The reversal of a journal the ERP does not know would only confuse it.
 */
export async function settleUnsent(tx, companyCodeId = null) {
  const here = sql`(${companyCodeId}::bigint is null or o.company_code_id = ${companyCodeId}::bigint)`;
  await tx.execute(sql`
    update journal_entry as o set erp_status = 'not_needed' from installation_setting as s
    where ${here} and s.erp_enabled and o.posting_date < s.erp_from and o.erp_status = 'open' and o.export_batch_id is null
      and not exists (select 1 from journal_entry as x where x.id = o.reverses_id and x.erp_status in ('sent', 'accepted'))`);
  await tx.execute(sql`
    update journal_entry as j set erp_status = 'not_needed' from journal_entry as o join journal_entry as r on r.reverses_id = o.id
    where ${here} and j.id in (o.id, r.id) and o.erp_status in ('open', 'rejected') and r.erp_status in ('open', 'rejected')`);
  await tx.execute(sql`
    update journal_entry as r set erp_status = 'not_needed' from journal_entry as o
    where ${here} and r.reverses_id = o.id and o.erp_status = 'not_needed' and r.erp_status = 'open'`);
}

/**
 * Names of programs for all company codes whose role changes accounts and tax codes, but not the records of the client.
 * The upgrade leaves out roles that people have as well, because it would have made them client administrators.
 */
export async function clientsWithoutWrite(db) {
  const holds = (permission) => sql`exists (select 1 from role_permission p where p.role_id = ${apiClient.roleId} and p.permission = ${permission})`;
  return (await db.select({ name: apiClient.name }).from(apiClient)
    .where(and(isNull(apiClient.companyCodeId), eq(apiClient.isBlocked, false), holds('finance.write'), sql`not ${holds('client.manage')}`)).orderBy(apiClient.name)).map((c) => c.name);
}

const mayManage = (access) => { if (!access.canAll('user.manage')) throw forbidden(); };

/** The setting with what it means at the moment, for the page of the ERP access. */
export async function getErp(db, access) {
  mayManage(access);
  const { erpEnabled, erpFrom, version } = await erpSetting(db);
  const count = async (table, where) => (await db.select({ n: sql`count(*)::int` }).from(table).where(where))[0].n;
  const [clients, waiting, open] = [
    await count(apiClient, eq(apiClient.isBlocked, false)), await count(exportBatch, eq(exportBatch.status, 'sent')), await count(journalEntry, inArray(journalEntry.erpStatus, ['open', 'rejected'])),
  ];
  return { erpEnabled, erpFrom, version, clients, waiting, open, lostWrite: await clientsWithoutWrite(db) };
}

export async function saveErp(db, access, { version, ...input }) {
  mayManage(access);
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(installationSetting).for('update');
    if (before.version !== version) throw conflict('changed_elsewhere', 'Someone else changed this record. Reload to see the latest version.');
    const errors = {};
    const values = readValues({ erpEnabled: { type: 'bool' }, erpFrom: { type: 'date' } }, input, { creating: false, errors });
    throwIfAny(errors);
    // Runs, reversals and exports of every company code wait until this is done.
    await tx.execute(sql`select 1 from number_range where object_type = 'posting_run' order by id for update`);
    const [{ waiting }] = await tx.select({ waiting: sql`count(*)::int` }).from(exportBatch).where(eq(exportBatch.status, 'sent'));
    if (before.erpEnabled && values.erpEnabled === false && waiting)
      throw conflict('exports_waiting', 'Some exports still wait for an answer of the ERP. Enter the answers or cancel these exports first.');
    const [after] = await tx.update(installationSetting).set({ ...values, version: sql`${installationSetting.version} + 1`, updatedAt: sql`now()` }).returning();
    if (after.erpEnabled) {
      // The date may have moved, so journals that never left are looked at again.
      await tx.update(journalEntry).set({ erpStatus: 'open' }).where(and(
        eq(journalEntry.erpStatus, 'not_needed'), isNull(journalEntry.exportBatchId),
        after.erpFrom ? or(gte(journalEntry.postingDate, after.erpFrom), sql`exists (select 1 from journal_entry as x where x.id = ${journalEntry.reversesId} and x.erp_status = 'accepted')`) : undefined));
      await settleUnsent(tx);
    }
    const changes = difference(before, after, LOGGED);
    if (Object.keys(changes).length) await recordChange(tx, { entityType: 'installation_setting', entityId: 1, action: 'changed', changes, userId: access.user.id });
  });
  return getErp(db, access);
}
