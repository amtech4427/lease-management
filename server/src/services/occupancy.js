import Big from 'big.js';
import { sql } from 'drizzle-orm';
import {
  building, businessPartner, companyCode, currency, floor, leaseContract, leaseOffer, measurementType, space, spaceAllocation, spaceMeasurement, spaceRate, spaceType,
} from '../db/schema/index.js';
import { companiesOf, inCompanies } from '../auth/companies.js';
import { BUILDING, CONTRACT, OFFER, SPACE } from '../auth/scopes.js';
import { forbidden, notFound } from '../errors.js';
import { reportExcel } from '../masterdata/excel.js';
import { readValues, throwIfAny } from '../masterdata/values.js';

/*
 * Occupancy on any day (SAP: occupancy of rental objects). Everything here follows from one query:
 * the spaces that count on that day, with what holds them. Blocked spaces count only while something holds them.
 */

export const STATUSES = ['leased', 'reserved', 'unavailable', 'vacant'];

async function readDay(db, on) {
  if (!on) return (await db.execute(sql`select current_date::text as today`)).rows[0].today;
  const errors = {};
  const values = readValues({ on: { type: 'date', required: true } }, { on }, { creating: true, errors });
  throwIfAny(errors);
  return values.on;
}

const number = (value) => (value === null ? null : Number(value));

async function spacesOn(db, access, on, { companyCodeIds, buildingId }) {
  if (!access.canAnywhere('building.read')) throw forbidden();
  const day = sql`${on}::date`;
  const valid = (table) => sql`${table.validFrom} <= ${day} and (${table.validTo} is null or ${table.validTo} >= ${day})`;
  const { rows } = await db.execute(sql`
    select ${space.id} as id, ${space.code} as code, ${space.name} as name, ${spaceType.name} as type,
      ${floor.name} as floor, ${floor.level} as level,
      ${building.id} as building_id, ${building.code} as building_code, ${building.name} as building_name, ${building.city} as city,
      ${companyCode.id} as company_id, ${companyCode.code} as company_code, ${companyCode.currencyCode} as currency_code, ${currency.decimals} as decimals,
      coalesce(${spaceAllocation.kind}, 'vacant') as status, ${spaceAllocation.validFrom}::text as held_from, ${spaceAllocation.validTo}::text as held_to, ${spaceAllocation.reason} as reason,
      ${leaseContract.id} as contract_id, ${leaseContract.code} as contract_code, ${leaseOffer.id} as offer_id, ${leaseOffer.code} as offer_code, ${businessPartner.name} as tenant,
      ${access.within('contract.read', CONTRACT)} as shows_contract, ${access.within('offer.read', OFFER)} as shows_offer,
      area.value as area, rate.basis as rate_basis, rate.amount as rate_amount, ${access.within('rate.read', { ...SPACE, company_code: building.companyCodeId })} as shows_rate, around.vacant_since::text as vacant_since, around.free_until::text as free_until
    from ${space}
    join ${building} on ${building.id} = ${space.buildingId}
    join ${companyCode} on ${companyCode.id} = ${building.companyCodeId}
    join ${currency} on ${currency.code} = ${companyCode.currencyCode}
    join ${spaceType} on ${spaceType.id} = ${space.spaceTypeId}
    left join ${floor} on ${floor.id} = ${space.floorId}
    left join ${spaceAllocation} on ${spaceAllocation.spaceId} = ${space.id} and ${valid(spaceAllocation)}
    left join ${leaseContract} on ${leaseContract.id} = ${spaceAllocation.contractId}
    left join ${leaseOffer} on ${leaseOffer.id} = ${spaceAllocation.offerId}
    left join ${businessPartner} on ${businessPartner.id} = coalesce(${leaseContract.partnerId}, ${leaseOffer.partnerId})
    left join lateral (
      select ${spaceMeasurement.value} as value from ${spaceMeasurement} join ${measurementType} on ${measurementType.id} = ${spaceMeasurement.measurementTypeId} and ${measurementType.isLeasable}
      where ${spaceMeasurement.spaceId} = ${space.id} and ${valid(spaceMeasurement)}) as area on true
    left join lateral (
      select ${spaceRate.basis} as basis, ${spaceRate.amount} as amount from ${spaceRate} where ${spaceRate.spaceId} = ${space.id} and ${valid(spaceRate)}) as rate on true
    left join lateral (
      select max(a.valid_to) filter (where a.valid_to < ${day}) + 1 as vacant_since, min(a.valid_from) filter (where a.valid_from > ${day}) - 1 as free_until
      from space_allocation as a where a.space_id = ${space.id}) as around on true
    where ${access.within('building.read', { ...SPACE, company_code: building.companyCodeId })}
      and ((not ${space.isBlocked} and not ${building.isBlocked}) or ${spaceAllocation.id} is not null)
      and ${inCompanies(building.companyCodeId, companiesOf(companyCodeIds)) ?? sql`true`}
      and ${buildingId ? sql`${building.id} = ${buildingId}` : sql`true`}
    order by ${companyCode.code}, ${building.code}, ${floor.level} nulls last, ${space.code}`);
  return rows.map(({ shows_rate: showsRate, ...found }) => {
    const r = showsRate ? found : { ...found, rate_basis: null, rate_amount: null };
    const companyId = Number(r.company_id);
    // Who the tenant is belongs to offers and contracts, which need their own permission.
    const showsContract = r.contract_id !== null && r.shows_contract;
    const showsOffer = r.offer_id !== null && r.shows_offer;
    const rent = r.rate_amount === null || (r.rate_basis === 'per_area' && r.area === null) ? null
      : (r.rate_basis === 'per_area' ? new Big(r.rate_amount).times(r.area) : new Big(r.rate_amount)).toFixed(r.decimals);
    return {
      id: Number(r.id), code: r.code, name: r.name, type: r.type, floor: r.floor, level: number(r.level),
      companyCodeId: companyId, buildingId: Number(r.building_id), buildingCode: r.building_code, buildingName: r.building_name, city: r.city, companyCode: r.company_code,
      status: r.status, heldFrom: r.held_from, heldTo: r.held_to, reason: r.reason,
      tenant: showsContract || showsOffer ? r.tenant : null,
      contractId: showsContract ? number(r.contract_id) : null, contractCode: showsContract ? r.contract_code : null,
      offerId: showsOffer ? number(r.offer_id) : null, offerCode: showsOffer ? r.offer_code : null,
      area: r.area, askingBasis: r.rate_basis, askingAmount: r.rate_amount, askingRent: rent, hidden: showsRate ? [] : ['rate'], currencyCode: r.currency_code, decimals: r.decimals,
      vacantSince: r.status === 'vacant' ? r.vacant_since : null, freeUntil: r.status === 'vacant' ? r.free_until : null,
    };
  });
}

/** Area and number of spaces by status, and the share of the area that is leased. */
export function summarize(spaces) {
  const area = Object.fromEntries(STATUSES.map((status) => [status, new Big(0)]));
  const count = Object.fromEntries(STATUSES.map((status) => [status, 0]));
  for (const s of spaces) {
    count[s.status] += 1;
    if (s.area !== null) area[s.status] = area[s.status].plus(s.area);
  }
  const total = STATUSES.reduce((sum, status) => sum.plus(area[status]), new Big(0));
  const share = (value) => (total.eq(0) ? null : value.div(total).times(100).round(1).toString());
  return {
    spaces: spaces.length, count, totalArea: total.toFixed(2), area: Object.fromEntries(STATUSES.map((s) => [s, area[s].toFixed(2)])),
    percent: Object.fromEntries(STATUSES.map((s) => [s, share(area[s])])), withoutArea: spaces.filter((s) => s.area === null).length,
  };
}

/** `withPlan` adds what the drawing of each building needs: its spaces with their floor, area and use. */
export async function occupancy(db, access, { on, companyCodeIds, withPlan = false }) {
  const day = await readDay(db, on);
  const spaces = await spacesOn(db, access, day, { companyCodeIds });
  const buildings = Object.values(Object.groupBy(spaces, (s) => `b${s.buildingId}`)).map((own) => ({
    id: own[0].buildingId, code: own[0].buildingCode, name: own[0].buildingName, city: own[0].city, companyCode: own[0].companyCode, ...summarize(own),
    ...(withPlan ? { plan: own.map(({ floor: name, level, area, status }) => ({ floor: name, level, area, status })) } : {}),
  }));
  return { on: day, ...summarize(spaces), buildings };
}

export async function buildingOccupancy(db, access, id, { on }) {
  const day = await readDay(db, on);
  const [head] = await db.select({ id: building.id, code: building.code, name: building.name }).from(building)
    .where(sql`${building.id} = ${id} and ${access.within('building.read', BUILDING)}`);
  if (!head) throw notFound('Building');
  const spaces = await spacesOn(db, access, day, { buildingId: id });
  return { on: day, ...head, ...summarize(spaces), showsRates: access.canAnywhere('rate.read'), items: spaces };
}

export async function vacancies(db, access, { on, companyCodeIds }) {
  const day = await readDay(db, on);
  const spaces = await spacesOn(db, access, day, { companyCodeIds });
  return { on: day, showsRates: access.canAnywhere('rate.read'), items: spaces.filter((s) => s.status === 'vacant').map((s) => ({ ...s, canOffer: access.can('offer.write', s.companyCodeId) })) };
}

const column = (name, type, value, width) => ({ name, type, value: typeof value === 'string' ? (row) => row[value] : value, width });
const PLACE = [
  column('companyCode', 'text', 'companyCode'), column('buildingId', 'text', (r) => `${r.buildingCode} – ${r.buildingName}`, 34), column('floorId', 'text', 'floor'),
  column('code', 'text', 'code'), column('name', 'text', 'name', 20), column('spaceTypeId', 'text', 'type'), column('area', 'decimal', 'area'),
];
const ASKING = [column('monthlyAsking', 'decimal', 'askingRent'), column('currencyCode', 'text', 'currencyCode')];

/** All spaces on a day with what holds them, or only the vacant ones, as an Excel file. */
export async function occupancyFile(db, access, labels, { on, companyCodeIds, vacantOnly }) {
  const day = await readDay(db, on);
  const spaces = await spacesOn(db, access, day, { companyCodeIds });
  const asking = access.canAnywhere('rate.read') ? ASKING : [];
  const file = vacantOnly
    ? await reportExcel(labels, 'vacancy', [...PLACE, ...asking, column('vacantSince', 'date', 'vacantSince'), column('freeUntil', 'date', 'freeUntil')], spaces.filter((s) => s.status === 'vacant'))
    : await reportExcel(labels, 'occupancy', [
      ...PLACE, column('spaceStatus', 'enum', 'status'), column('tenant', 'text', 'tenant', 34), column('holder', 'text', (r) => r.contractCode ?? r.offerCode),
      column('validFrom', 'date', 'heldFrom'), column('validTo', 'date', 'heldTo'), column('reason', 'text', 'reason', 30), ...asking,
    ], spaces);
  return { day, file };
}
