import { readdir } from 'node:fs/promises';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cashFlowItem, permit, role, roleAuthorization, rolePermission, spaceAllocation, userRole } from '../src/db/schema/index.js';
import { summarize } from '../src/services/occupancy.js';
import { saveUser } from '../src/services/setup.js';
import { offerChoices, PASSWORD, startTestApp } from './helpers.js';

let t, admin, data1000, viewer, manager, officer, c1000, c2000, today;
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF');
beforeAll(async () => {
  t = await startTestApp();
  [admin, data1000, viewer, manager, officer] = await Promise.all(['admin', 'data', 'viewer', 'manager', 'leasing'].map((name) => t.signIn(`${name}@example.test`)));
  [c1000, c2000] = await list(admin, 'company-codes');
  [{ today }] = (await t.db.execute(sql`select current_date::text as today`)).rows;
});
afterAll(() => t?.close());

const list = async (user, name, query = '') => (await user('GET', `/api/data/${name}?top=200${query}`)).body.items;
const ok = async (promise) => {
  const { status, body } = await promise;
  expect(status, JSON.stringify(body)).toBeLessThan(300);
  return body;
};
const day = (shift, from = today) => new Date(Date.parse(from) + shift * 86400000).toISOString().slice(0, 10);
const buildingOf = async (user, code) => (await list(user, 'buildings')).find((b) => b.code === code);
const onDay = async (user, code, on = today) => ok(user('GET', `/api/occupancy/${(await buildingOf(user, code)).id}?on=${on}`));
const spaceIn = (building, code) => building.items.find((s) => s.code === code);

describe('occupancy', () => {
  it('adds up area exactly and says so when an area is missing', () => {
    const s = (status, area) => ({ status, area });
    expect(summarize([s('leased', '0.1'), s('leased', '0.2'), s('vacant', '0.6'), s('reserved', '0.1'), s('vacant', null)])).toMatchObject({
      spaces: 5, count: { leased: 2, reserved: 1, unavailable: 0, vacant: 2 }, totalArea: '1.00',
      area: { leased: '0.30', vacant: '0.60' }, percent: { leased: '30', reserved: '10', unavailable: '0', vacant: '60' }, withoutArea: 1,
    });
    expect(summarize([]).percent.leased).toBeNull();
  });

  it('shows what holds each space today', async () => {
    const market = await onDay(admin, 'MKT-01');
    expect(spaceIn(market, '201')).toMatchObject({ status: 'leased', tenant: 'Northwind Legal Partners', contractCode: expect.any(String), reason: null });
    expect(spaceIn(market, '204')).toMatchObject({ status: 'unavailable', reason: 'Renovation', tenant: null });
    expect(spaceIn(market, '203')).toMatchObject({ status: 'vacant', heldTo: null, askingRent: expect.stringMatching(/^\d+\.\d\d$/) });
    // Reserved from a later month, so it is still free today.
    expect(spaceIn(market, '102')).toMatchObject({ status: 'vacant', freeUntil: expect.any(String) });
  });

  it('answers for any day: before, on the last day and after a lease', async () => {
    const now = spaceIn(await onDay(admin, 'MKT-01'), '201');
    expect(spaceIn(await onDay(admin, 'MKT-01', now.heldTo), '201').status).toBe('leased');
    expect(spaceIn(await onDay(admin, 'MKT-01', day(1, now.heldTo)), '201')).toMatchObject({ status: 'vacant', vacantSince: day(1, now.heldTo), freeUntil: null });
    expect(spaceIn(await onDay(admin, 'MKT-01', day(-1, now.heldFrom)), '201')).toMatchObject({ status: 'vacant', freeUntil: day(-1, now.heldFrom), vacantSince: null });
    const reserved = spaceIn(await onDay(admin, 'MKT-01'), '102');
    expect(spaceIn(await onDay(admin, 'MKT-01', day(1, reserved.freeUntil)), '102').status).toBe('reserved');
    expect((await admin('GET', '/api/occupancy?on=2026-02-30')).status).toBe(400);
  });

  it('keeps totals, buildings and the vacancy list in agreement', async () => {
    const all = await ok(admin('GET', '/api/occupancy'));
    expect(all.on).toBe(today);
    const sum = (pick) => all.buildings.reduce((n, b) => n + Number(pick(b)), 0);
    expect(sum((b) => b.spaces)).toBe(all.spaces);
    expect(sum((b) => b.area.vacant)).toBeCloseTo(Number(all.area.vacant), 2);
    const { items } = await ok(admin('GET', '/api/vacancy'));
    expect(items).toHaveLength(all.count.vacant);
    expect(items.every((s) => s.status === 'vacant')).toBe(true);
    // The list of spaces also has those of blocked buildings.
    const blocked = (await list(admin, 'buildings')).filter((b) => b.isBlocked).map((b) => b.id);
    expect((await list(admin, 'spaces', '&spaceStatus=vacant')).filter((s) => !s.isBlocked && !blocked.includes(s.buildingId))).toHaveLength(all.count.vacant);
  });

  it('leaves out blocked spaces unless something holds them', async () => {
    const market = await onDay(admin, 'MKT-01');
    for (const code of ['203', '201']) {
      const found = (await list(admin, 'spaces', `&buildingId=${market.id}`)).find((s) => s.code === code);
      await ok(admin('PATCH', `/api/data/spaces/${found.id}`, { version: found.version, isBlocked: true }));
    }
    const after = await onDay(admin, 'MKT-01');
    expect(spaceIn(after, '203')).toBeUndefined();
    expect(spaceIn(after, '201').status).toBe('leased');
    for (const code of ['203', '201']) {
      const found = (await list(admin, 'spaces', `&buildingId=${market.id}`)).find((s) => s.code === code);
      await ok(admin('PATCH', `/api/data/spaces/${found.id}`, { version: found.version, isBlocked: false }));
    }
  });

  it('shows only the own company codes', async () => {
    const mine = await ok(viewer('GET', '/api/occupancy'));
    expect([...new Set(mine.buildings.map((b) => b.companyCode))]).toEqual(['2000']);
    expect((await ok(viewer('GET', `/api/vacancy?companyCodeIds=${c1000.id}`))).items).toEqual([]);
    expect((await viewer('GET', `/api/occupancy/${(await buildingOf(admin, 'MKT-01')).id}`)).status).toBe(404);
    expect((await ok(admin('GET', `/api/occupancy?companyCodeIds=${c2000.id}`))).buildings.every((b) => b.companyCode === '2000')).toBe(true);
  });

  it('comes as an Excel file', async () => {
    for (const query of ['', '?vacantOnly=true']) {
      const file = await admin('GET', `/api/occupancy/file${query}`);
      expect(file.status).toBe(200);
      expect(file.body.subarray(0, 2).toString()).toBe('PK');
    }
  });
});

describe('spaces out of use', () => {
  it('can be entered and ended, and block approval meanwhile', async () => {
    const market = await onDay(data1000, 'MKT-01');
    const spaceId = spaceIn(market, '203').id;
    const made = await ok(data1000('POST', '/api/data/space-occupancy', { spaceId, validFrom: '2030-01-01', reason: 'Fit-out' }));
    expect(made).toMatchObject({ allocationKind: 'unavailable', validTo: null, canEdit: true });
    expect(spaceIn(await onDay(data1000, 'MKT-01', '2040-01-01'), '203')).toMatchObject({ status: 'unavailable', reason: 'Fit-out', heldTo: null });
    const overlap = await data1000('POST', '/api/data/space-occupancy', { spaceId, validFrom: '2031-01-01', reason: 'Again' });
    expect(overlap.status).toBe(409);
    expect(overlap.body.message).toMatch(/overlap/);

    const choices = await offerChoices(officer, c1000.id);
    const pick = (name, text) => choices[name].find((c) => c.text.includes(text)).key;
    let offer = await ok(officer('POST', '/api/offers', {
      companyCodeId: c1000.id, partnerId: pick('partners', 'Bayanihan'), contractTypeId: pick('contractTypes', 'Commercial'), validUntil: '2099-01-31',
      terms: { startDate: '2029-06-01', endDate: '2030-05-31', paymentTermId: pick('paymentTerms', 'NET5'), spaces: [{ spaceId, area: '100' }], conditions: [
        { conditionTypeId: pick('conditionTypes', 'Rent'), calculation: 'fixed', amount: '1000', frequency: 'monthly' }] },
    }));
    expect(offer.taken).toEqual([{ spaceText: 'MKT-01/203', holder: null }]);
    offer = await ok(officer('POST', `/api/offers/${offer.id}/submit`, { version: offer.version }));
    expect((await manager('POST', `/api/offers/${offer.id}/approve`, { version: offer.version })).body).toMatchObject({ code: 'space_taken', message: expect.stringContaining('MKT-01/203') });

    const ended = await ok(data1000('PATCH', `/api/data/space-occupancy/${made.id}`, { version: made.version, validFrom: '2030-06-01', validTo: '2030-12-31' }));
    expect(ended).toMatchObject({ validTo: '2030-12-31' });
    await ok(manager('POST', `/api/offers/${offer.id}/approve`, { version: offer.version }));
    // Two holders side by side; only the one people entered can be removed by hand.
    await ok(data1000('DELETE', `/api/data/space-occupancy/${made.id}`));
    const [held] = await list(data1000, 'space-occupancy', `&spaceId=${spaceId}`);
    expect(held).toMatchObject({ allocationKind: 'reserved', holder: offer.code, canEdit: false });
  });

  it('never touches what an offer or contract holds', async () => {
    const rows = (await list(data1000, 'space-occupancy')).filter((r) => r.allocationKind !== 'unavailable');
    expect(rows.length).toBeGreaterThan(2);
    for (const row of rows.slice(0, 3)) {
      expect((await admin('PATCH', `/api/data/space-occupancy/${row.id}`, { version: row.version, reason: 'x' })).body.code).toBe('not_editable');
      expect((await admin('DELETE', `/api/data/space-occupancy/${row.id}`)).body.code).toBe('not_editable');
    }
    const [other] = await list(admin, 'space-occupancy', `&companyCodeId=${c2000.id}`);
    expect((await data1000('DELETE', `/api/data/space-occupancy/${other.id}`)).status).toBe(404);
    expect((await viewer('POST', '/api/data/space-occupancy', { spaceId: other.spaceId, validFrom: '2050-01-01', reason: 'x' })).status).toBe(403);
    const { id: _id, ...copy } = (await t.db.select().from(spaceAllocation).where(eq(spaceAllocation.id, rows[0].id)))[0];
    await expect(t.db.insert(spaceAllocation).values({ ...copy, validFrom: '2090-01-01', validTo: null })).rejects.toThrow();
  });
});

describe('permits', () => {
  const add = async (more) => {
    const building = await buildingOf(data1000, 'BGC-01');
    const [type] = await list(data1000, 'permit-types', '&search=ELEVATOR');
    return data1000('POST', '/api/data/permits', { buildingId: building.id, permitTypeId: type.id, permitNo: 'T-1', validFrom: '2020-01-01', ...more });
  };

  it('are due from the reminder time of their type on', async () => {
    // Elevator certificates: 30 days.
    const cases = [[-1, 'expired'], [0, 'expiring'], [30, 'expiring'], [31, 'valid']];
    for (const [shift, status] of cases) expect((await ok(add({ permitNo: `D${shift}`, validTo: day(shift) }))).permitStatus, `${shift} days`).toBe(status);
    const forever = await ok(add({ permitNo: 'NOEND' }));
    expect(forever.permitStatus).toBe('valid');
    expect((await list(data1000, 'permits', '&permitStatus=valid')).map((p) => p.code)).toEqual(expect.arrayContaining(['D31', 'NOEND']));
    const reminders = await ok(data1000('GET', '/api/reminders'));
    const open = [...await list(data1000, 'permits', '&permitStatus=expired'), ...await list(data1000, 'permits', '&permitStatus=expiring')];
    expect(reminders.permits).toBe(open.length);
    const closed = await ok(data1000('PATCH', `/api/data/permits/${open[0].id}`, { version: open[0].version, isClosed: true }));
    expect(closed.permitStatus).toBe('closed');
    expect((await ok(data1000('GET', '/api/reminders'))).permits).toBe(open.length - 1);
  });

  it('are renewed once, by a permit of the same kind and building', async () => {
    const old = await ok(add({ permitNo: 'OLD', validTo: day(-1) }));
    const next = await ok(add({ permitNo: 'NEW', validFrom: today, validTo: day(400), replacesId: old.id }));
    expect(next).toMatchObject({ permitStatus: 'valid', replacesId: old.id });
    expect((await data1000('GET', `/api/data/permits/${old.id}`)).body.permitStatus).toBe('replaced');
    expect((await add({ permitNo: 'NEW2', validFrom: today, replacesId: old.id })).body.fields).toHaveProperty('replacesId');
    const elsewhere = (await list(data1000, 'permits')).find((p) => p.buildingId !== old.buildingId);
    expect((await add({ permitNo: 'NEW3', replacesId: elsewhere.id })).status).toBe(400);
    expect((await data1000('DELETE', `/api/data/permits/${old.id}`)).body.code).toBe('in_use');
  });

  it('belong to a space of their own building and to one company code', async () => {
    const foreign = spaceIn(await onDay(data1000, 'MKT-01'), '101').id;
    expect((await add({ permitNo: 'S1', spaceId: foreign })).body.fields).toHaveProperty('spaceId');
    expect((await add({ permitNo: 'S2', validTo: '2019-01-01' })).status).toBe(400);
    const theirs = (await list(admin, 'permits', `&companyCodeId=${c1000.id}`))[0];
    expect((await viewer('GET', `/api/data/permits/${theirs.id}`)).status).toBe(404);
    const [mine] = await list(viewer, 'permits');
    expect((await viewer('PATCH', `/api/data/permits/${mine.id}`, { version: mine.version, notes: 'x' })).status).toBe(403);
  });
});

describe('documents of buildings, spaces and permits', () => {
  const upload = (user, path, type = 'other', content = PDF, name = 'plan.pdf') => user('POST', `/api/documents/${path}?type=${type}&name=${name}`, content);

  it('are added, opened and removed with the record they belong to', async () => {
    const market = await onDay(data1000, 'MKT-01');
    const [permitRow] = await list(data1000, 'permits');
    for (const [name, id, type, entityType] of [['buildings', market.id, 'floor_plan', 'building'], ['spaces', market.items[0].id, 'photo', 'space'], ['permits', permitRow.id, 'permit', 'permit']]) {
      const path = `${name}/${id}`;
      const { items, canUpload } = await ok(upload(data1000, path, type));
      expect(canUpload).toBe(true);
      expect(items).toMatchObject([{ fileName: 'plan.pdf', documentType: type.toUpperCase(), canRemove: true }]);
      const file = await data1000('GET', `/api/documents/${path}/${items[0].id}`);
      expect(file.body.equals(PDF)).toBe(true);
      expect(file.headers['content-disposition']).toContain('attachment');
      const changes = (await data1000('GET', `/api/data/${path}/changes`)).body.items;
      expect(changes[0]).toMatchObject({ entityType, action: 'uploaded', changes: { fileName: { to: 'plan.pdf' } } });
      const files = (await readdir(t.filesDir)).length;
      expect((await ok(data1000('DELETE', `/api/documents/${path}/${items[0].id}`))).items).toEqual([]);
      expect((await readdir(t.filesDir)).length).toBe(files - 1);
    }
  });

  it('follow the rights to the record, and leave no file behind when refused', async () => {
    const mine = await buildingOf(viewer, 'LAG-01');
    const theirs = await buildingOf(admin, 'MKT-01');
    const { items: [document] } = await ok(upload(admin, `buildings/${mine.id}`));
    const files = (await readdir(t.filesDir)).length;
    const seen = await ok(viewer('GET', `/api/documents/buildings/${mine.id}`));
    expect(seen).toMatchObject({ canUpload: false, types: [], items: [{ canRemove: false }] });
    expect((await viewer('GET', `/api/documents/buildings/${mine.id}/${document.id}`)).status).toBe(200);
    expect((await upload(viewer, `buildings/${mine.id}`)).status).toBe(403);
    expect((await viewer('DELETE', `/api/documents/buildings/${mine.id}/${document.id}`)).status).toBe(403);
    expect((await data1000('GET', `/api/documents/buildings/${mine.id}/${document.id}`)).status).toBe(404);
    expect((await viewer('GET', `/api/documents/buildings/${theirs.id}`)).status).toBe(404);
    // An id of another record does not open the file either.
    expect((await admin('GET', `/api/documents/buildings/${theirs.id}/${document.id}`)).status).toBe(404);
    expect((await upload(admin, `buildings/${mine.id}`, 'signed_contract')).status).toBe(400);
    expect((await upload(admin, `buildings/${mine.id}`, 'photo', Buffer.from('<html>'))).status).toBe(400);
    for (const name of ['partners', 'nothing', 'contracts', 'constructor']) expect((await admin('GET', `/api/documents/${name}/1`)).status, name).toBe(404);
    expect((await readdir(t.filesDir)).length).toBe(files);
  });

  it('keep a permit from being deleted while it has files', async () => {
    const [row] = await t.db.select().from(permit).limit(1);
    const { items: [document] } = await ok(upload(admin, `permits/${row.id}`, 'permit'));
    expect((await admin('DELETE', `/api/data/permits/${row.id}`)).body.code).toBe('in_use');
    await ok(admin('DELETE', `/api/documents/permits/${row.id}/${document.id}`));
  });
});

describe('start page', () => {
  it('shows each user what they may see', async () => {
    const home = await ok(manager('GET', '/api/home'));
    expect(home.approvals.items.length).toBe(home.approvals.total);
    expect(home.permits.items[0].status).toBe('expired');
    expect(home.leases).toMatchObject({ days: 180, total: 1, items: [{ name: 'Northwind Legal Partners', daysLeft: expect.any(Number) }] });
    expect(home.occupancy.buildings.length).toBeLessThanOrEqual(5);
    for (const b of home.occupancy.buildings) expect(b.plan.length).toBe(b.spaces);
    expect(Object.keys(home.occupancy.buildings[0].plan[0]).sort()).toEqual(['area', 'floor', 'level', 'status']);
    const own = await ok(viewer('GET', '/api/home'));
    expect(own.approvals).toBeNull();
    expect(own.occupancy.buildings.every((b) => b.companyCode === '2000')).toBe(true);
    expect(own.leases.total).toBe(0);
    expect(own.rent.items.every((r) => r.companyCode === '2000')).toBe(true);
  });

  it('takes rent due from the stored schedule', async () => {
    // Finance of 2000 sees the rent of that company code only.
    await saveUser(t.db, { email: 'finance2000@example.test', displayName: 'Finance 2000', password: PASSWORD, roles: [{ code: 'FINANCE', companyCodeId: c2000.id }] });
    const { rent } = await ok((await t.signIn('finance2000@example.test'))('GET', '/api/home'));
    const [{ total }] = await t.db.select({ total: sql`sum(${cashFlowItem.net} + ${cashFlowItem.tax} - ${cashFlowItem.withholding})::numeric(18,2)::text` }).from(cashFlowItem)
      .where(sql`${cashFlowItem.dueDate} between current_date and current_date + 30 and ${cashFlowItem.termSetId} in (
        select v.term_set_id from lease_contract_version v join lease_contract c on c.id = v.contract_id where c.status = 'active' and v.is_current and c.company_code_id = ${c2000.id})`);
    expect(rent.totals).toEqual([{ currencyCode: 'PHP', decimals: 2, amount: total }]);
  });

  it('leaves out parts a user has no right to', async () => {
    // A role that may only see buildings: no tenants, contracts or rent.
    const [site] = await t.db.insert(role).values({ code: 'SITE', name: 'Site' }).returning();
    await t.db.insert(rolePermission).values({ roleId: site.id, permission: 'building.read' });
    await t.db.insert(roleAuthorization).values(['company_code', 'building', 'space', 'permit_type'].map((object) => ({ roleId: site.id, object })));
    const { user } = await ok(viewer('GET', '/api/me'));
    const old = await t.db.select().from(userRole).where(eq(userRole.userId, user.id));
    await t.db.update(userRole).set({ roleId: site.id }).where(eq(userRole.userId, user.id));
    const home = await ok(viewer('GET', '/api/home'));
    expect(home).toMatchObject({ approvals: null, leases: null, rent: null, permits: expect.any(Object) });
    const leased = (await onDay(viewer, 'LAG-01')).items.find((s) => s.status === 'leased');
    expect(leased).toMatchObject({ tenant: null, contractId: null, contractCode: null, offerCode: null });
    await t.db.update(userRole).set({ roleId: old[0].roleId }).where(eq(userRole.userId, user.id));
  });
});
