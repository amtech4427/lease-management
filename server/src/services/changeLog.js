import { changeLog } from '../db/schema/index.js';

/** Fields that differ, as { field: { from, to } }. */
export function difference(before, after, fields) {
  const changes = {};
  for (const field of fields) {
    const from = before?.[field] ?? null;
    const to = after?.[field] ?? null;
    if (from !== to) changes[field] = { from, to };
  }
  return changes;
}

export const recordChange = (tx, entry) => tx.insert(changeLog).values(entry);
