import { and, inArray, sql } from 'drizzle-orm';
import { companiesOf, inCompanies } from '../auth/companies.js';
import { forbidden, invalid, notFound } from '../errors.js';
import { sourceFor, sourcesOf } from './access.js';
import { readDefinition } from './definition.js';
import { mayOpen } from '../masterdata/engine.js';
import { RESOURCES } from '../masterdata/resources.js';
import { NUMBERS, PERIODS, RECORDS, SOURCES } from './sources.js';

const MOST_GROUPS = 50_000;
const MOST_COLUMNS = 60;
const MOST_CHOICES = 200;
const raw = (name) => sql.raw(name);
const likeText = (text) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

/** Rows the user may see, in the company codes chosen on the screen. */
const visibleRows = (source, access, companyCodeIds) => and(access.within(source.read, source.scope), source.where, source.isShown, inCompanies(source.company, companiesOf(companyCodeIds)));

function condition(source, { field: name, op, values, from, to, period }) {
  const { type, key, expr } = source.fields[name];
  if (op === 'in') {
    if (!values.length) return undefined;
    if (type === 'ref') return inArray(key, values.map(Number));
    if (type === 'bool') return inArray(sql`${expr}::text`, values);
    return inArray(sql`${expr}`, values);
  }
  if (op === 'period') {
    const [unit, start, end] = PERIODS[period];
    const at = (n) => sql`(date_trunc(${sql.raw(`'${unit}'`)}, current_date) + ${`${n * (unit === 'quarter' ? 3 : 1)} ${unit === 'quarter' ? 'month' : unit}`}::interval)::date`;
    return and(start === null ? undefined : sql`${expr} >= ${at(start)}`, sql`${expr} < ${at(end)}`);
  }
  const cast = type === 'date' ? raw('date') : raw('numeric');
  return and(from === null ? undefined : sql`${expr} >= ${from}::${cast}`, to === null ? undefined : sql`${expr} <= ${to}::${cast}`);
}

/** A calculated value over a group of rows. Amounts in several currencies have no sum, so they stay empty. */
function aggregate({ field, fn }, type, column) {
  if (field === 'records') return sql`count(*)::text`;
  if (fn === 'count') return sql`count(distinct ${column})::text`;
  const result = fn === 'avg' ? sql`round(avg(${column}), 2)` : sql`${raw(fn)}(${column})`;
  return type === 'money' ? sql`case when count(distinct currency) filter (where ${column} is not null) > 1 then null else ${result} end::text` : sql`${result}::text`;
}

/**
 * Runs a report. All adding up happens in the database, in exact numbers: one query returns the rows,
 * the subtotals and the total, each for every column and for all columns together.
 */
export async function runReport(db, access, input, { companyCodeIds, limit = MOST_GROUPS } = {}) {
  const definition = readDefinition(input);
  if (!sourcesOf(access).includes(definition.source)) throw forbidden();
  const { rows, across, values, filters, sort } = definition;
  const source = sourceFor(SOURCES[definition.source], access, [...rows, ...(across ? [across] : []), ...values, ...filters].map((f) => f.field));
  const subtotals = definition.subtotals && rows.length > 1 && values.length > 0;

  // Inside: one line per record, with short names. Outside: groups over those names.
  const inner = [];
  const dimension = ({ field: name, grain }, alias) => {
    const { type, key, expr } = source.fields[name];
    const value = type === 'date' && grain !== 'day' ? sql`date_trunc(${sql.raw(`'${grain}'`)}, ${expr})::date` : expr;
    inner.push(sql`${type === 'ref' ? key : value} as ${raw(alias)}`, sql`${type === 'ref' ? expr : value}::text as ${raw(`${alias}t`)}`);
    return `${alias}, ${alias}t`;
  };
  const rowColumns = rows.map((d, i) => dimension(d, `r${i}`));
  const acrossColumns = across && dimension(across, 'c0');
  values.forEach((v, i) => { if (v.field !== 'records') inner.push(sql`${source.fields[v.field].type === 'ref' ? source.fields[v.field].key : source.fields[v.field].expr} as ${raw(`v${i}`)}`); });
  inner.push(sql`${source.currency ?? sql`null`} as currency`);

  const levels = [rowColumns, ...(subtotals ? [rowColumns.slice(0, 1)] : []), ...(rows.length && values.length ? [[]] : [])];
  const sets = levels.flatMap((level) => [level, ...(across ? [[...level, acrossColumns]] : [])]).map((columns) => `(${columns.join(', ')})`);
  const outer = [
    ...rows.map((_, i) => raw(`r${i}, r${i}t, grouping(r${i}) as g${i}`)), ...(across ? [raw('c0, c0t, grouping(c0) as gc')] : []),
    ...values.map((v, i) => sql`${aggregate(v, source.fields[v.field]?.type, raw(`v${i}`))} as ${raw(`a${i}`)}`),
    sql`min(currency) as low_currency, max(currency) as high_currency, count(*) as records`,
  ];
  const where = and(visibleRows(source, access, companyCodeIds), ...filters.map((f) => condition(source, f)));
  const { rows: groups } = await db.execute(sql`with line as (select ${sql.join(inner, sql`, `)} from ${source.from} where ${where})
    select ${sql.join(outer, sql`, `)} from line group by grouping sets (${raw(sets.join(', '))}) limit ${MOST_GROUPS + 1}`);
  if (groups.length > MOST_GROUPS) throw invalid('This report has too many rows. Add a filter, or use fewer fields for its rows.');

  // ---- Columns ----------------------------------------------------------------------------
  const isRest = (group) => !across || Number(group.gc) === 1;
  const comparer = (d) => {
    const { type, values: choices } = source.fields[d.field];
    const rank = type === 'enum' ? (v) => choices.indexOf(v) : (v) => v;
    return (a, b) => {
      if (a === b) return 0;
      if (a === null) return 1;
      if (b === null) return -1;
      const [x, y] = [rank(a), rank(b)];
      return typeof x === 'number' ? x - y : x.localeCompare(y, 'en', { numeric: true });
    };
  };
  const acrossValues = [];
  if (across) {
    acrossValues.push(...new Set(groups.filter((g) => !isRest(g)).map((g) => g.c0t)));
    acrossValues.sort(comparer(across));
    if (acrossValues.length > MOST_COLUMNS) throw invalid(`This report would have ${acrossValues.length} columns. Use at most ${MOST_COLUMNS}, for example months instead of days.`);
  }
  const valueColumns = (at, isTotal) => values.map((v) => ({ kind: 'value', ...v, type: v.field === 'records' || v.fn === 'count' ? 'int' : source.fields[v.field].type, ...(across ? { across: at, isTotal } : {}) }));
  /** The list a field links to, if this user may open its records. */
  const target = ({ field }) => (Object.hasOwn(RECORDS, field) && mayOpen(RESOURCES[RECORDS[field]], access) ? RECORDS[field] : undefined);
  const describe = (d) => ({ kind: 'dimension', ...d, type: source.fields[d.field].type, to: target(d) });
  const columns = [...rows.map(describe), ...(across ? [...acrossValues.flatMap((at) => valueColumns(at, false)), ...valueColumns(null, true)] : valueColumns(null, false))];

  // ---- Rows -------------------------------------------------------------------------------
  const lines = new Map();
  for (const group of groups) {
    // An empty result still has a total, over nothing.
    if (!Number(group.records)) continue;
    const depth = rows.filter((_, i) => Number(group[`g${i}`]) === 0).length;
    const ids = rows.slice(0, depth).map((_, i) => String(group[`r${i}`] instanceof Date ? group[`r${i}t`] : group[`r${i}`]));
    const id = JSON.stringify([depth, ids]);
    if (!lines.has(id)) lines.set(id, { depth, ids, texts: rows.map((_, i) => (i < depth ? group[`r${i}t`] : null)), cells: Array(across ? acrossValues.length + 1 : 1).fill(null) });
    lines.get(id).cells[isRest(group) ? (across ? acrossValues.length : 0) : acrossValues.indexOf(group.c0t)] = values.map((_, i) => group[`a${i}`]);
  }
  const all = [...lines.values()];
  const detail = all.filter((l) => l.depth === rows.length && rows.length);
  const comparers = rows.map(comparer);
  const valueOf = (line) => Number(line.cells.at(-1)?.[sort.value] ?? -Infinity);
  const byValue = (a, b) => (sort.descending ? valueOf(b) - valueOf(a) : valueOf(a) - valueOf(b)) || 0;
  const byText = (a, b) => comparers.reduce((order, compare, i) => order || compare(a.texts[i], b.texts[i]) || a.ids[i].localeCompare(b.ids[i]), 0);
  const canSort = sort && (values[sort.value].field === 'records' || values[sort.value].fn === 'count' || NUMBERS.includes(source.fields[values[sort.value].field].type));
  const order = canSort ? (a, b) => byValue(a, b) || byText(a, b) : byText;
  const linked = rows.map((d) => Boolean(target(d)));
  const show = (kind) => (line) => ({ kind, ...(kind === 'row' && linked.includes(true) ? { links: linked.map((has, i) => (has && line.texts[i] !== null ? Number(line.ids[i]) : null)) } : {}), cells: [...line.texts, ...line.cells.flatMap((cell) => cell ?? values.map(() => null))] });

  let result;
  if (subtotals) {
    const heads = all.filter((l) => l.depth === 1).sort((a, b) => (canSort && byValue(a, b)) || comparers[0](a.texts[0], b.texts[0]) || a.ids[0].localeCompare(b.ids[0]));
    const parts = Map.groupBy(detail, (l) => l.ids[0]);
    result = heads.flatMap((head) => [...parts.get(head.ids[0]).sort(order).map(show('row')), show('subtotal')(head)]);
  } else result = detail.sort(order).map(show('row'));
  const total = all.find((l) => l.depth === 0);

  // Says that something is missing, not what.
  const isPartial = Boolean(source.missing) && (await db.execute(sql`select 1 from ${source.from} where ${and(visibleRows({ ...source, isShown: undefined }, access, companyCodeIds), source.missing)} limit 1`)).rows.length > 0;

  const currencies = new Set(groups.flatMap((g) => [g.low_currency, g.high_currency]).filter(Boolean));
  const decimals = currencies.size === 1 ? (await db.execute(sql`select decimals from currency where code = ${[...currencies][0]}`)).rows[0]?.decimals : undefined;
  const hasMoney = columns.some((c) => c.type === 'money');
  // Amounts stay empty wherever a group mixes currencies, so the screen says why.
  const isMixed = hasMoney && currencies.size > 1 && groups.some((g) => g.low_currency !== g.high_currency);
  return {
    definition, columns, rows: result.slice(0, limit), rowCount: detail.length, isShortened: result.length > limit,
    total: total && values.length ? show('total')(total) : null, currencyCode: currencies.size === 1 ? [...currencies][0] : null, decimals: decimals ?? 2, isMixed, isPartial,
  };
}

/** Values that occur in a field, to choose from in a filter. `keys` asks for the texts of entries chosen before. */
export async function fieldValues(db, access, sourceName, name, { companyCodeIds, search, keys }) {
  const known = Object.hasOwn(SOURCES, sourceName) ? SOURCES[sourceName] : null;
  if (known && !sourcesOf(access).includes(sourceName)) throw forbidden();
  const source = known && sourceFor(known, access, [name]);
  const field = source && Object.hasOwn(source.fields, name) ? source.fields[name] : null;
  if (!field || !['text', 'ref'].includes(field.type)) throw notFound('This field');
  const { rows } = await db.execute(sql`select distinct ${field.key ?? field.expr}::text as key, ${field.expr}::text as text from ${source.from}
    where ${and(visibleRows(source, access, companyCodeIds), sql`${field.expr} is not null`, search ? sql`${field.expr} ilike ${likeText(search)}` : undefined, keys && field.key ? inArray(field.key, keys.split(',').map(Number)) : undefined)}
    order by 2 limit ${MOST_CHOICES}`);
  return { items: rows };
}
