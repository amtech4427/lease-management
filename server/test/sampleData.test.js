import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { appUser, workflowStep } from '../src/db/schema/index.js';
import { addSampleUsers } from '../src/services/sampleData.js';
import { PASSWORD, startTestApp } from './helpers.js';

let t;
beforeAll(async () => { t = await startTestApp(); });
afterAll(() => t?.close());

const emails = async () => (await t.db.select({ email: appUser.email }).from(appUser)).map((u) => u.email).sort();

it('gives an installation with older samples the users it lacks, and leaves the rest alone', async () => {
  const before = await emails();
  await t.db.delete(appUser).where(eq(appUser.email, 'leasing@example.test'));
  await t.db.delete(workflowStep).where(eq(workflowStep.stageNo, 2));

  await expect(addSampleUsers(t.db)).rejects.toThrow('SAMPLE_PASSWORD');
  expect(await addSampleUsers(t.db, PASSWORD)).toBe(true);
  expect(await emails()).toEqual(before);
  expect((await t.signIn('leasing@example.test')).me.user.displayName).toBe('Sample Leasing Officer');
  // Someone removed the second step on purpose. Adding another user does not bring it back.
  expect(await t.db.select().from(workflowStep).where(eq(workflowStep.stageNo, 2))).toEqual([]);

  expect(await addSampleUsers(t.db, PASSWORD)).toBe(false);
});
