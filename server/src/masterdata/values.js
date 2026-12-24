import { invalid } from '../errors.js';

/** A value that cannot be accepted, with a message for the person who entered it. */
class BadValue extends Error {}
const bad = (message) => { throw new BadValue(message); };

const isRealDate = (text) => {
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
};

/** Text for a decimal with a fixed number of places, so equal amounts compare as equal text. */
function decimal(value, { digits = 19, scale = 4, min, max }) {
  // Spreadsheets store decimals in binary; 15 digits is what the person saw.
  const text = typeof value === 'number' ? String(Number(value.toPrecision(15))) : String(value).trim();
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) bad('Enter a number, for example 1250.50.');
  const [, sign, whole, fraction = ''] = match;
  if (fraction.replace(/0+$/, '').length > scale) bad(`Use at most ${scale} decimals.`);
  if (whole.replace(/^0+/, '').length > digits - scale) bad('This number is too large.');
  if (min !== undefined && Number(text) < min) bad(`Enter ${min} or more.`);
  if (max !== undefined && Number(text) > max) bad(`Enter ${max} or less.`);
  return `${sign}${whole.replace(/^0+(?=\d)/, '')}.${fraction.slice(0, scale).padEnd(scale, '0')}`;
}

const READERS = {
  text(value, { max }) {
    const text = String(value).trim();
    if (text.length > max) bad(`Use at most ${max} characters.`);
    return text;
  },
  code(value, field) {
    const text = READERS.text(value, field).toUpperCase();
    if (!/^[A-Z0-9_.-]+$/.test(text)) bad('Use letters, numbers, dots, dashes and underscores only.');
    return text;
  },
  email(value, field) {
    const text = READERS.text(value, field);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) bad('Enter an email address, for example name@company.com.');
    return text;
  },
  password: (value) => String(value),
  int(value, { min, max }) {
    const number = typeof value === 'number' ? value : /^-?\d+$/.test(String(value).trim()) ? Number(value) : NaN;
    if (!Number.isInteger(number)) bad('Enter a whole number.');
    if (number < min || number > max) bad(`Enter a number from ${min} to ${max}.`);
    return number;
  },
  decimal,
  date(value) {
    const text = value instanceof Date ? value.toISOString().slice(0, 10) : String(value).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || !isRealDate(text)) bad('Enter a date as year-month-day, for example 2026-01-31.');
    return text;
  },
  bool(value) {
    if (typeof value === 'boolean') return value;
    const text = String(value).trim().toLowerCase();
    if (text === 'true' || text === 'yes') return true;
    if (text === 'false' || text === 'no') return false;
    return bad('Enter Yes or No.');
  },
  enum(value, { values }) {
    const text = String(value).trim().toLowerCase();
    return values.includes(text) ? text : bad(`Use one of: ${values.join(', ')}.`);
  },
  ref(value, { textKey }) {
    if (textKey) return String(value).trim().toUpperCase();
    const id = Number(value);
    return Number.isSafeInteger(id) && id > 0 ? id : bad('Choose an entry from the list.');
  },
};

/**
 * Checks input against field definitions and returns clean values.
 * Blank becomes null, so "" and "not entered" are one thing. Collects messages in `errors`.
 */
export function readValues(fields, input, { creating, errors = {} }) {
  const values = {};
  for (const name of Object.keys(input)) if (!fields[name]) errors[name] = 'This field does not exist.';
  for (const [name, field] of Object.entries(fields)) {
    const raw = input[name];
    const blank = raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '');
    if (raw === undefined && !creating) continue;
    if (blank) {
      if (field.type === 'bool') { if (raw !== undefined) values[name] = false; continue; }
      if (field.required || ((field.numbered || field.defaulted) && !creating)) errors[name] = 'This field is required.';
      else if (raw !== undefined) values[name] = null;
      continue;
    }
    try {
      values[name] = READERS[field.type](raw, field);
    } catch (error) {
      if (!(error instanceof BadValue)) throw error;
      errors[name] = error.message;
    }
  }
  if (values.validTo && values.validFrom && values.validTo < values.validFrom)
    errors.validTo = 'The end date cannot be before the start date.';
  return values;
}

export function throwIfAny(errors) {
  if (Object.keys(errors).length) throw invalid('Some fields need correcting.', errors);
}
