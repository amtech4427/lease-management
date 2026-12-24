import { crc32, inflateRawSync } from 'node:zlib';
import { and, asc, eq, or, sql } from 'drizzle-orm';
import { readSheet } from 'read-excel-file/node';
import writeExcelFile from 'write-excel-file/node';
import { AppError, forbidden, invalid } from '../errors.js';
import { hasErp } from '../services/erpSetting.js';
import {
  mayOpen, canUpload, column, computedValue, conditions, createIn, explain, idColumn, nested, resource, sortColumn, updateIn, visible, withinConditions,
} from './engine.js';
import { RESOURCES } from './resources.js';

const MAX_EXPORT = 20_000;
const MAX_IMPORT = 2_000;
const MAX_UNPACKED = 50 * 1024 * 1024;
const MAX_ERRORS = 200;

/**
 * Columns of a file. A reference becomes the codes that identify it: a space's building needs
 * "Company code" and "Building". Codes that follow from other columns are left out.
 * What is only asked for new records is in the template (`forNew`) and accepted when uploading, but not in a download.
 * Without an ERP, a download leaves out what only matters to one. An upload still accepts those columns, so older files keep working.
 */
function fileColumns(def, labels, { erp = true, forNew = false } = {}) {
  const expand = (owner, name, path) => {
    const field = owner.fields[name];
    const here = [...path, name];
    if (field.type !== 'ref' || field.textKey) return [{ path: here, field, name, label: labels.field(name) }];
    const target = RESOURCES[field.to];
    return target.key.filter((k) => !field.within?.[k]).flatMap((k) => {
      const inner = expand(target, k, here);
      // The code of the referenced record carries the name of the reference itself.
      return target.fields[k].type === 'ref' ? inner : [{ ...inner[0], name, label: labels.field(name) }];
    });
  };
  const columns = Object.keys(def.fields).filter((name) => def.fields[name].type !== 'password' && !def.fields[name].notInFiles && (forNew || !def.fields[name].onlyNew)).flatMap((name) => expand(def, name, []));
  // Files that are never uploaded can also carry calculated values.
  if (def.managedBy || def.opensTo) for (const [name, field] of Object.entries(def.computed)) columns.push({ path: [name], field, name, label: labels.field(name) });
  return erp ? columns : columns.filter(({ path: [name] }) => !(def.fields[name] ?? def.computed[name]).erp);
}

/** SQL for the value at a path such as buildingId → companyCodeId → code. */
function valueAt(def, [name, ...rest], access) {
  if (!rest.length) return sql`${def.computed?.[name] ? computedValue(def, name, access) : column(def, name)}`;
  const target = RESOURCES[def.fields[name].to];
  return sql`(select ${valueAt(target, rest, access)} from ${target.table} where ${idColumn(target)} = ${column(def, name)})`;
}

const NUMBER = { type: Number, format: '#,##0.00##' };
export function cell(value, { field, name }, labels) {
  if (value === null || value === undefined) return null;
  switch (field.type) {
    case 'int': return { type: Number, value: Number(value), format: '0' };
    // Amounts beyond 15 digits would lose cents as an Excel number, so they stay text.
    case 'decimal': return value.replace(/\D/g, '').replace(/^0+/, '').length <= 15 ? { ...NUMBER, value: Number(value) } : { type: String, value };
    case 'date': return { type: Date, value: new Date(`${value}T00:00:00Z`), format: 'yyyy-mm-dd' };
    case 'bool': return { type: String, value: labels.get(value ? 'yes' : 'no') };
    case 'enum': return { type: String, value: labels.option(name, value) };
    default: return { type: String, value: String(value) };
  }
}

export const heading = (value) => ({ type: String, value, fontWeight: 'bold', backgroundColor: '#E9EBEE' });

/** The list as an Excel file, with the current filters. The same file can be edited and uploaded. */
export async function exportExcel(db, access, labels, name, query, { template = false } = {}) {
  const def = resource(name);
  if (!mayOpen(def, access)) throw forbidden();
  const columns = fileColumns(def, labels, { erp: await hasErp(db), forNew: template });
  let rows = [];
  if (!template) {
    const { sort, descending, ...filters } = query;
    rows = await db
      .select(Object.fromEntries(columns.map((c, i) => [i, nested(valueAt(def, c.path, access))])))
      .from(def.table)
      .where(conditions(def, access, filters))
      .orderBy(descending ? sql`${sortColumn(def, sort || def.sort, access)} desc` : asc(sortColumn(def, sort || def.sort, access)), asc(idColumn(def)))
      .limit(MAX_EXPORT + 1);
    if (rows.length > MAX_EXPORT) throw invalid(`This list has more than ${MAX_EXPORT.toLocaleString('en')} rows. Filter it first.`);
  }
  const data = [columns.map((c) => heading(c.label)), ...rows.map((row) => columns.map((c, i) => cell(row[i], c, labels)))];
  const sheets = [{
    data, sheet: labels.get(`res_${name}`).slice(0, 31), stickyRowsCount: 1,
    columns: columns.map((c) => ({ width: Math.max(12, c.label.length + 3, ['name', 'addressLine'].includes(c.name) ? 34 : 0) })),
  }];
  if (def.upload) sheets.push(instructions(def, columns, labels));
  return writeExcelFile(sheets).toBuffer();
}

/** A report as an Excel file. Each column has a name for its heading, a type and a value. */
export function reportExcel(labels, title, columns, rows) {
  return writeExcelFile([{
    data: [columns.map((c) => heading(labels.field(c.name))), ...rows.map((row) => columns.map((c) => cell(c.value(row), { field: c, name: c.optionOf ?? c.name }, labels)))],
    sheet: labels.get(title).slice(0, 31), stickyRowsCount: 1,
    columns: columns.map((c) => ({ width: Math.max(12, labels.field(c.name).length + 3, c.width ?? 0) })),
  }]).toBuffer();
}

function instructions(def, columns, labels) {
  const describe = ({ field, name }) => {
    if (field.type === 'enum') return field.values.map((v) => labels.option(name, v)).join(', ');
    if (field.type === 'bool') return `${labels.get('yes')}, ${labels.get('no')}`;
    return labels.get(`fileType_${field.type}`);
  };
  const isKey = (c) => def.key.includes(c.path[0]);
  return {
    sheet: labels.get('fileHelp'),
    data: [
      [labels.get('fileHelpColumn'), labels.get('fileHelpNeeded'), labels.get('fileHelpAllowed')].map(heading),
      ...columns.map((c) => {
        const own = def.fields[c.path[0]];
        const needed = own.required ? 'fileRequired' : own.numbered ? 'fileNumbered' : 'fileOptional';
        return [c.label, labels.get(needed), describe(c)].map((value) => ({ type: String, value }));
      }),
      [],
      [{ type: String, value: labels.get('fileHelpMatch').replace('{0}', [...new Set(columns.filter(isKey).map((c) => c.label))].join(' + ')) }],
      [{ type: String, value: labels.get('fileHelpBlank') }],
    ],
    columns: [{ width: 28 }, { width: 28 }, { width: 60 }],
  };
}

/**
 * Unpacks a file with a hard limit and packs it again without compression. The sizes a file states about itself cannot be trusted,
 * and the library that reads it allocates memory by them. Returns null for anything that is no ordinary Excel file.
 */
export function repack(buffer, most = MAX_UNPACKED) {
  let end = buffer.length - 22;
  while (end >= 0 && buffer.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) return null;
  const parts = [];
  const index = [];
  let at = buffer.readUInt32LE(end + 16);
  let offset = 0;
  let left = most;
  const count = buffer.readUInt16LE(end + 10);
  for (let n = 0; n < count; n += 1) {
    if (buffer.readUInt32LE(at) !== 0x02014b50) return null;
    const [method, packedSize, nameLength, start] = [buffer.readUInt16LE(at + 10), buffer.readUInt32LE(at + 20), buffer.readUInt16LE(at + 28), buffer.readUInt32LE(at + 42)];
    const name = buffer.subarray(at + 46, at + 46 + nameLength);
    if (buffer.readUInt32LE(start) !== 0x04034b50) return null;
    const from = start + 30 + buffer.readUInt16LE(start + 26) + buffer.readUInt16LE(start + 28);
    const packed = buffer.subarray(from, from + packedSize);
    if (![0, 8].includes(method) || packed.length !== packedSize) return null;
    // Stops with an error as soon as there is more than what is left of the limit.
    const content = method === 0 || !packedSize ? packed : inflateRawSync(packed, { maxOutputLength: Math.max(left, 1) });
    left -= content.length;
    if (left < 0) return null;

    const head = Buffer.alloc(26);
    head.writeUInt16LE(20, 0);
    head.writeUInt16LE(0x0800, 2);
    head.writeUInt32LE(crc32(content), 10);
    head.writeUInt32LE(content.length, 14);
    head.writeUInt32LE(content.length, 18);
    head.writeUInt16LE(name.length, 22);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    head.copy(entry, 6);
    entry.writeUInt32LE(offset, 42);
    index.push(entry, name);
    parts.push(Buffer.from([0x50, 0x4b, 3, 4]), head, name, content);
    offset += 30 + name.length + content.length;
    at += 46 + nameLength + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
  }
  const last = Buffer.alloc(22);
  last.writeUInt32LE(0x06054b50, 0);
  last.writeUInt16LE(count, 8);
  last.writeUInt16LE(count, 10);
  last.writeUInt32LE(index.reduce((sum, b) => sum + b.length, 0), 12);
  last.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...index, last]);
}

async function readRows(buffer) {
  try {
    return await readSheet(repack(buffer));
  } catch {
    throw invalid('This file could not be read. Use an Excel file (.xlsx) made from the template.');
  }
}

/** Accepts the words people see as well as the stored values. */
function fromCell(value, { field, name }, labels) {
  if (value === null || value === undefined || value === '') return null;
  const text = String(value).trim().toLowerCase();
  if (field.type === 'enum') return field.values.find((v) => labels.option(name, v).toLowerCase() === text) ?? value;
  if (field.type === 'bool' && typeof value !== 'boolean') return text === labels.get('yes').toLowerCase() ? true : text === labels.get('no').toLowerCase() ? false : value;
  return value;
}

const normal = (field, value) => (field.type === 'code' ? String(value).trim().toUpperCase() : value);

/** Finds the record a row's codes point to. Returns null when the last code is blank, undefined when nothing matches. What the record has already (`current`) stays valid. */
async function resolve(tx, access, owner, name, path, cells, values, cache, current = null) {
  const field = owner.fields[name];
  const target = RESOURCES[field.to];
  const here = [...path, name];
  const own = target.key.filter((k) => !field.within?.[k]);
  const last = cells.get([...here, own.at(-1)].join('.'));
  if (last === null || last === undefined || last === '') return null;
  const where = [current ? or(visible(target, access), eq(idColumn(target), current)) : visible(target, access), ...(await withinConditions(tx, field, values))];
  const cacheKey = [field.to, name, current];
  for (const [k, rule] of Object.entries(field.within ?? {})) cacheKey.push(k, typeof rule === 'string' ? values[rule] : values[rule.field]);
  for (const k of own) {
    const value = target.fields[k].type === 'ref'
      ? await resolve(tx, access, target, k, here, cells, {}, cache)
      : normal(target.fields[k], cells.get([...here, k].join('.')));
    if (value === null || value === undefined) return undefined;
    cacheKey.push(value);
    where.push(eq(column(target, k), value));
  }
  const key = JSON.stringify(cacheKey);
  if (!cache.has(key)) {
    const [row] = await tx.select({ id: idColumn(target) }).from(target.table).where(and(...where));
    cache.set(key, row?.id);
  }
  return cache.get(key);
}

class DryRun extends Error {}

/**
 * Adds and changes records from an Excel file, all of them or none. Rows are matched by key.
 * A check (`dryRun`) does exactly the same work and then undoes it, so its result can be trusted.
 */
export async function importExcel(db, access, labels, name, buffer, { dryRun }) {
  const def = resource(name);
  if (!def.upload) throw invalid('This list cannot be uploaded.');
  if (!canUpload(def, access)) throw forbidden();
  const [head = [], ...rows] = await readRows(buffer);
  const columns = fileColumns(def, labels, { forNew: true });
  const titles = head.map((title) => String(title ?? '').trim().toLowerCase());
  const unknown = head.filter((title, i) => titles[i] && !columns.some((c) => c.label.toLowerCase() === titles[i]));
  if (unknown.length) throw invalid(`These columns are not part of this list: ${unknown.join(', ')}.`);
  if (new Set(titles.filter(Boolean)).size !== titles.filter(Boolean).length) throw invalid('Two columns have the same heading.');
  const present = columns.map((c) => ({ ...c, at: titles.indexOf(c.label.toLowerCase()) }));
  const missing = present.filter((c) => c.at < 0 && def.key.includes(c.path[0]));
  if (missing.length) throw invalid(`These columns are needed: ${missing.map((c) => c.label).join(', ')}.`);
  if (!rows.length) throw invalid('The file has no rows below the headings.');
  if (rows.length > MAX_IMPORT) throw invalid(`Upload at most ${MAX_IMPORT.toLocaleString('en')} rows at a time.`);

  const result = { rows: rows.length, created: 0, changed: 0, unchanged: 0, errorCount: 0, errors: [], warnings: [] };
  const addError = (row, message, field) => {
    result.errorCount += 1;
    if (result.errors.length < MAX_ERRORS) result.errors.push({ row, column: field ? labels.field(field) : null, message });
  };
  // The key comes first: it tells which record this is, and with that which entries it has already.
  const inFile = [...new Set(present.filter((c) => c.at >= 0).map((c) => c.path[0]))];
  const usedFields = [...inFile.filter((f) => def.key.includes(f)), ...inFile.filter((f) => !def.key.includes(f))];
  const references = Object.fromEntries(inFile.filter((f) => def.fields[f].type === 'ref' && !def.fields[f].onlyNew).map((f) => [f, column(def, f)]));
  const seen = new Map();
  const cache = new Map();

  const saveRow = async (tx, row, number) => {
    const cells = new Map(present.filter((c) => c.at >= 0).map((c) => [c.path.join('.'), fromCell(row[c.at], c, labels)]));
    const values = {};
    const errors = {};
    let existing;
    const find = async () => {
      if (def.key.some((k) => (values[k] ?? null) === null)) return;
      const key = JSON.stringify(def.key.map((k) => String(values[k] instanceof Date ? values[k].toISOString() : values[k])));
      if (seen.has(key)) throw invalid(`Row ${seen.get(key)} is for the same entry.`);
      seen.set(key, number);
      const where = def.key.map((k) => eq(column(def, k), values[k] instanceof Date ? values[k].toISOString().slice(0, 10) : values[k]));
      [existing] = await tx.select({ ...references, recordId: idColumn(def) }).from(def.table).where(and(visible(def, access), ...where));
    };
    let isFound = false;
    for (const field of usedFields) {
      if (!isFound && !def.key.includes(field)) { isFound = true; await find(); }
      const { type, textKey } = def.fields[field];
      const raw = cells.get(field) ?? null;
      if (type !== 'ref' || textKey) values[field] = raw === null ? null : normal(def.fields[field], raw);
      else {
        values[field] = await resolve(tx, access, def, field, [], cells, values, cache, existing?.[field]);
        // One wrong building should not also be reported as a wrong floor.
        const cause = Object.values(def.fields[field].within ?? {}).some((rule) => errors[typeof rule === 'string' ? rule : rule.field]);
        if (values[field] === undefined && !cause) errors[field] = 'No matching entry was found.';
      }
    }
    // What was not filled in for a new record is decided like on the screen.
    for (const field of Object.keys(values)) if (def.fields[field].onlyNew && values[field] === null) delete values[field];
    if (Object.keys(errors).length) throw invalid('', errors);
    if (!isFound) await find();

    if (!existing) {
      const id = await createIn(tx, access, name, values);
      try {
        await def.confirm?.(tx, access, id);
      } catch (error) {
        if (error.code !== 'maybe_duplicate') throw error;
        if (result.warnings.length < MAX_ERRORS) result.warnings.push({ row: number, message: error.message });
      }
      return 'created';
    }
    const changes = Object.fromEntries(Object.entries(values).filter(([k]) => !def.key.includes(k) && !def.fields[k].onlyNew));
    return (await updateIn(tx, access, name, existing.recordId, changes, { skipSame: true })) ? 'changed' : 'unchanged';
  };

  try {
    await db.transaction(async (tx) => {
      for (const [i, row] of rows.entries()) {
        const number = i + 2;
        try {
          // A savepoint per row lets the check continue and report every problem at once.
          result[await tx.transaction((point) => saveRow(point, row, number))] += 1;
        } catch (error) {
          const known = error instanceof AppError ? error : explain(def, error);
          if (!(known instanceof AppError)) throw error;
          const fields = Object.entries(known.fields ?? {});
          if (fields.length) for (const [field, message] of fields) addError(number, message, field);
          else addError(number, known.message);
        }
      }
      if (dryRun || result.errorCount) throw new DryRun();
    });
    return { ...result, saved: true };
  } catch (error) {
    if (error instanceof DryRun) return { ...result, saved: false };
    throw error;
  }
}
