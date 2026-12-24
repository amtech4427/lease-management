import { and, asc, eq, ne } from 'drizzle-orm';
import { pgError } from '../db/client.js';
import { savedView } from '../db/schema/index.js';
import { conflict, notFound } from '../errors.js';

const columns = { id: savedView.id, name: savedView.name, settings: savedView.settings, isDefault: savedView.isDefault };

/** Views belong to one user, so every query is limited to that user. */
export const listViews = (db, userId, resource) =>
  db.select(columns).from(savedView)
    .where(and(eq(savedView.userId, userId), eq(savedView.resource, resource))).orderBy(asc(savedView.name));

const clearDefault = (tx, userId, resource, exceptId) =>
  tx.update(savedView).set({ isDefault: false })
    .where(and(eq(savedView.userId, userId), eq(savedView.resource, resource), exceptId ? ne(savedView.id, exceptId) : undefined));

const explain = (error) =>
  pgError(error)?.code === '23505' ? conflict('duplicate_name', 'You already have a view with this name.') : error;

export async function createView(db, userId, { resource, name, settings, isDefault = false }) {
  try {
    return await db.transaction(async (tx) => {
      if (isDefault) await clearDefault(tx, userId, resource);
      const [row] = await tx.insert(savedView).values({ userId, resource, name: name.trim(), settings, isDefault }).returning(columns);
      return row;
    });
  } catch (error) {
    throw explain(error);
  }
}

export async function updateView(db, userId, id, changes) {
  try {
    return await db.transaction(async (tx) => {
      const own = and(eq(savedView.id, id), eq(savedView.userId, userId));
      const [view] = await tx.select().from(savedView).where(own).for('update');
      if (!view) throw notFound('This view');
      if (changes.isDefault) await clearDefault(tx, userId, view.resource, id);
      const [row] = await tx.update(savedView).set(changes).where(own).returning(columns);
      return row;
    });
  } catch (error) {
    throw explain(error);
  }
}

export async function removeView(db, userId, id) {
  const gone = await db.delete(savedView).where(and(eq(savedView.id, id), eq(savedView.userId, userId))).returning();
  if (!gone.length) throw notFound('This view');
}
