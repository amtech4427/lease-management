/*
 * Calendar arithmetic on dates written as "2026-01-31". Text avoids time zones, and sorts and compares correctly.
 */

const pad = (n) => String(n).padStart(2, '0');
const format = (year, month, day) => `${String(year).padStart(4, '0')}-${pad(month)}-${pad(day)}`;

export const parts = (date) => date.split('-').map(Number);
export const daysInMonth = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

export function addDays(date, days) {
  const [year, month, day] = parts(date);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** The same day some months later, or the last day when that month is shorter. Always count from the original date. */
export function addMonths(date, months) {
  const [year, month, day] = parts(date);
  return dayOfMonth(...shiftMonth(year, month, months), day);
}

export function shiftMonth(year, month, months) {
  const index = year * 12 + (month - 1) + months;
  return [Math.floor(index / 12), (index % 12) + 1];
}

/** A day of a month, moved back to the last day the month has. */
export const dayOfMonth = (year, month, day) => format(year, month, Math.min(day, daysInMonth(year, month)));

export const later = (a, b) => (a > b ? a : b);
export const earlier = (a, b) => (a < b ? a : b);

/** Whole months in a period plus the days left over. The last day counts. */
export function lengthOf(from, to) {
  const end = addDays(to, 1);
  let months = 0;
  while (addMonths(from, months + 1) <= end) months += 1;
  return { months, days: Math.round((Date.parse(end) - Date.parse(addMonths(from, months))) / 86_400_000) };
}
