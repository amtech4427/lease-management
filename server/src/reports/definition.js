import { invalid } from '../errors.js';
import { FUNCTIONS, GRAINS, NUMBERS, PERIODS, SOURCES } from './sources.js';

const MOST = { rows: 8, values: 8, filters: 10, choices: 200 };
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (object, key) => (typeof key === 'string' && Object.hasOwn(object, key) ? object[key] : undefined);
const isDate = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toJSON()?.slice(0, 10) === value;
const isNumber = (value) => typeof value === 'string' && /^-?\d{1,15}(\.\d{1,4})?$/.test(value);

/**
 * Checks the layout of a report and returns only what belongs in it. A layout comes from a person's screen,
 * so nothing in it reaches a query before it was found here.
 */
export function readDefinition(input) {
  const wrong = (message) => invalid(message);
  if (!isObject(input)) throw wrong('This report has no layout.');
  const source = own(SOURCES, input.source);
  if (!source) throw wrong('Choose what the report is about.');
  const fieldOf = (name) => {
    const field = own(source.fields, name);
    if (!field) throw wrong('The report uses a field that does not exist.');
    return field;
  };
  const list = (name, most) => {
    const items = input[name] ?? [];
    if (!Array.isArray(items) || !items.every(isObject)) throw wrong('The layout of this report cannot be read.');
    if (items.length > most) throw wrong(`Use at most ${most} fields in one area.`);
    return items;
  };
  const dimension = ({ field: name, grain }) => {
    const { type } = fieldOf(name);
    if (NUMBERS.includes(type)) throw wrong('Numbers can only be used as values.');
    if (type !== 'date') return { field: name };
    if (grain !== undefined && !GRAINS.includes(grain)) throw wrong('Group a date by day, month, quarter or year.');
    return { field: name, grain: grain ?? 'day' };
  };

  const rows = list('rows', MOST.rows).map(dimension);
  if (input.across !== undefined && input.across !== null && !isObject(input.across)) throw wrong('The layout of this report cannot be read.');
  const across = input.across ? dimension(input.across) : null;
  const used = [...rows, ...(across ? [across] : [])].map((d) => `${d.field}/${d.grain ?? ''}`);
  if (new Set(used).size !== used.length) throw wrong('A field can be used only once for rows and columns.');

  const values = list('values', MOST.values).map(({ field: name, fn }) => {
    if (name === 'records') return { field: 'records', fn: 'count' };
    const functions = FUNCTIONS[fieldOf(name).type];
    if (fn !== undefined && !functions.includes(fn)) throw wrong('This field cannot be calculated that way.');
    return { field: name, fn: fn ?? functions[0] };
  });
  if (new Set(values.map((v) => `${v.field}/${v.fn}`)).size !== values.length) throw wrong('The same value is in the report twice.');
  if (across && !values.length) throw wrong('Add a value to fill the columns.');

  const filters = list('filters', MOST.filters).map(({ field: name, op, values: chosen, from, to, period }) => {
    const { type, values: choices } = fieldOf(name);
    const isCounted = type === 'date' || NUMBERS.includes(type);
    if (op === 'in' && !isCounted) {
      if (!Array.isArray(chosen) || chosen.length > MOST.choices || !chosen.every((v) => typeof v === 'string' && v.length <= 200)) throw wrong('Choose entries from the list.');
      const fits = { enum: (v) => choices.includes(v), bool: (v) => ['true', 'false'].includes(v), ref: (v) => /^\d{1,15}$/.test(v), text: () => true }[type];
      if (!chosen.every(fits)) throw wrong('Choose entries from the list.');
      return { field: name, op, values: [...new Set(chosen)] };
    }
    if (op === 'range' && isCounted) {
      const fits = type === 'date' ? isDate : isNumber;
      const [low, high] = [from, to].map((v) => (v === undefined || v === '' ? null : v));
      if (![low, high].every((v) => v === null || fits(v))) throw wrong(type === 'date' ? 'Enter a valid date.' : 'Enter a number, for example 1250.50.');
      if (low !== null && high !== null && (type === 'date' ? high < low : Number(high) < Number(low))) throw wrong('The end of a filter cannot be before its start.');
      return { field: name, op, from: low, to: high };
    }
    if (op === 'period' && type === 'date' && Object.hasOwn(PERIODS, period)) return { field: name, op, period };
    throw wrong('This filter does not fit its field.');
  });

  let sort = null;
  if (input.sort) {
    if (!isObject(input.sort) || !Number.isInteger(input.sort.value) || !values[input.sort.value]) throw wrong('Sort by a value of the report.');
    sort = { value: input.sort.value, descending: input.sort.descending !== false };
  }
  if (!rows.length && !values.length) throw wrong('Drag at least one field into the report.');
  return { source: input.source, rows, across, values, filters, subtotals: input.subtotals === true, sort };
}
