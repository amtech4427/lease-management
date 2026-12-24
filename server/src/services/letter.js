import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import {
  businessPartner, cashFlowItem, companyCode, conditionType, contractType, country, documentTemplate, issuedDocument, journalLine, leaseContract, leaseContractVersion, measurementType, partnerAddress, partnerTaxNumber, termCondition,
} from '../db/schema/index.js';
import { hiddenAreas, needAll } from '../auth/amounts.js';
import { CONTRACT } from '../auth/scopes.js';
import { conflict, notFound } from '../errors.js';
import { addDays, addMonths, lengthOf } from '../rules/dates.js';
import { parseTemplate } from '../rules/template.js';
import { asOf, isOver } from '../rules/contractTerms.js';
import { findContract, getContract } from './contract.js';
import { getChange } from './contractChange.js';
import { getOffer } from './offer.js';
import { sum } from '../rules/journal.js';
import { getJournal } from './posting.js';
import { withTotals } from './termSets.js';

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c]);
const unesc = (html) => html.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => Object.keys(ESCAPES).find((c) => ESCAPES[c] === entity));
export const longDate = new Intl.DateTimeFormat('en', { dateStyle: 'long', timeZone: 'UTC' });
const mediumDate = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' });
/** Dates in tables break between two dates, never within one. */
const shortDate = { format: (date) => mediumDate.format(date).replaceAll(' ', '\u00a0') };
const monthName = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const asDate = (text) => new Date(`${text}T00:00:00Z`);

/** A whole month by its name, anything else by its first and last day. */
const periodText = ({ periodFrom, periodTo }) => {
  if (periodFrom === periodTo) return '';
  const isMonth = periodFrom.endsWith('-01') && addMonths(periodFrom, 1) === addDays(periodTo, 1);
  return isMonth ? monthName.format(asDate(periodFrom)) : `${shortDate.format(asDate(periodFrom))} – ${shortDate.format(asDate(periodTo))}`;
};

const address = (row) => [row.addressLine, [row.city, row.region, row.postalCode].filter(Boolean).join(', '), row.country].filter(Boolean).join('\n');

/** Where the notice goes. It depends on the status today, so saved pages keep only this mark. */
const NOTICE = '<!--notice-->';
export const withNotice = (html, notice) => html.replace(NOTICE, () => (notice ? `<div class="notice">${esc(notice)}</div>` : ''));

/** A page with what it is called: number, kind and partner. The name becomes the title and the file name (services/printed.js). */
const named = (html, number, what, partnerName) => {
  // A saved page keeps the partner's name of its day, also where the partner was renamed since.
  const title = unesc(html.match(/<title>(.*?)<\/title>/s)?.[1] ?? '');
  return { html, name: `${number} ${what} - ${title.startsWith(`${number} `) ? title.slice(number.length + 1) : partnerName}` };
};

/** Our own layout, because a payment schedule needs no wording of the client's. */
const SCHEDULE_BODY = `# {{title}}

{{partner.name}}
{{partner.address}}

{{lease.spaces}}
{{lease.start}} – {{lease.end}} ({{lease.term}})

{{schedule}}
`;

const templateOf = async (db, contractTypeId, field) => {
  const [template] = await db.select({ body: documentTemplate.body }).from(contractType).innerJoin(documentTemplate, eq(documentTemplate.id, contractType[field]))
    .where(eq(contractType.id, contractTypeId));
  if (!template) throw conflict('no_template', 'Choose a template for this document in the contract type first.');
  return template.body;
};

/**
 * The offer letter as a page to print or save as PDF. Once the offer is approved, the letter is saved
 * when it is first opened, and later changes to the template or an address no longer alter it.
 */
export async function offerLetter(db, access, labels, offerId, revisionNo) {
  const offer = await getOffer(db, access, offerId, revisionNo);
  needAll(offer.hidden);
  const isIssued = offer.approval?.status === 'approved';
  const key = { draft: 'draftNotice', submitted: 'submittedNotice', returned: 'returnedNotice', rejected: 'rejectedNotice', expired: 'expiredNotice', withdrawn: 'withdrawnNotice' };
  const notice = offer.isCurrent ? key[offer.status] : 'oldNotice';
  const render = async () => {
    // A draft that no longer adds up must not go out with wrong or missing amounts.
    if (!offer.schedule.totals) throw conflict('incomplete', 'This offer has problems to correct before it can be printed.', offer.schedule.errors);
    const [{ today }] = await db.select({ today: sql`coalesce(${offer.submittedAt}::timestamptz::date, current_date)::text` }).from(sql`(select 1) as one`);
    return page(db, labels, offer, {
      body: await templateOf(db, offer.contractTypeId, 'offerTemplateId'), title: `${offer.code}-${offer.revisionNo}`,
      values: {
        'offer.number': offer.code, 'offer.revision': String(offer.revisionNo), 'offer.date': longDate.format(asDate(today)),
        'offer.validUntil': longDate.format(asDate(offer.validUntil)), 'offer.notes': offer.notes,
      },
    });
  };
  let html;
  if (isIssued) {
    const saved = () => db.select({ html: issuedDocument.html }).from(issuedDocument).where(eq(issuedDocument.offerRevisionId, offer.revisionId));
    if (!(await saved()).length) await db.insert(issuedDocument).values({ offerRevisionId: offer.revisionId, html: await render() }).onConflictDoNothing();
    [{ html }] = await saved();
  } else html = await render();
  return named(withNotice(html, notice && labels.get(`letter_${notice}`)), `${offer.code}-${offer.revisionNo}`, labels.get('letter_nameOffer'), offer.partnerName);
}

/**
 * Saves a printed page with the version it belongs to. Until signing, each printout by someone who may write contracts replaces the last;
 * someone who only reads never does. A page prepared just before activation is not saved after it.
 */
const keepPage = (db, access, contractId, versionId, toSign, html) => db.transaction(async (tx) => {
  const contract = await findContract(tx, access, contractId, true);
  const [{ status, kind }] = await tx.select({ status: leaseContractVersion.status, kind: leaseContractVersion.kind }).from(leaseContractVersion).where(eq(leaseContractVersion.id, versionId));
  // A new contract is signed before its approval, a change after it.
  if (['draft', kind === 'original' ? 'returned' : 'approved'].includes(status) !== toSign || (toSign && !(await access.holds(tx, 'contract.write', CONTRACT, leaseContract, contract.id)))) return;
  const insert = tx.insert(issuedDocument).values({ contractVersionId: versionId, html });
  await (toSign ? insert.onConflictDoUpdate({ target: issuedDocument.contractVersionId, set: { html, issuedAt: sql`now()` } }) : insert.onConflictDoNothing());
});

/**
 * The contract to sign. Each printout of the draft replaces the saved one, so after activation
 * the page shows what was printed last before signing. The same holds while it waits for approval.
 */
export async function contractPage(db, access, labels, id) {
  const contract = await getContract(db, access, id);
  needAll(contract.hidden);
  const [saved] = await db.select({ html: issuedDocument.html }).from(issuedDocument).where(eq(issuedDocument.contractVersionId, contract.versionId));
  let html = saved?.html;
  const toSign = contract.status === 'draft' && ['draft', 'returned'].includes(contract.versionStatus);
  if (toSign || !html) {
    if (!contract.schedule.totals) throw conflict('incomplete', 'The payment schedule of this contract cannot be calculated. Check the tax rates of its tax codes.', contract.schedule.errors);
    html = await page(db, labels, contract, {
      body: await templateOf(db, contract.contractTypeId, 'contractTemplateId'), title: contract.code,
      values: {
        'offer.number': contract.offerCode, 'contract.number': contract.code, 'contract.notes': contract.notes,
        'contract.date': contract.signedOn ? longDate.format(asDate(contract.signedOn)) : '____________________',
      },
    });
    await keepPage(db, access, id, contract.versionId, toSign, html);
  }
  return named(withNotice(html, contract.status === 'cancelled' && labels.get('letter_cancelledNotice')), contract.code, labels.get('letter_nameContract'), contract.partnerName);
}

/** The payment schedule alone, for the tenant. */
export async function schedulePage(db, access, labels, id) {
  const contract = await getContract(db, access, id);
  needAll(contract.hidden);
  if (!contract.schedule.totals) throw conflict('incomplete', 'The payment schedule of this contract cannot be calculated. Check the tax rates of its tax codes.', contract.schedule.errors);
  const title = labels.get('letter_scheduleTitle').replace('{0}', contract.code);
  const html = await page(db, labels, contract, { body: SCHEDULE_BODY, title, values: { title } });
  const notice = { draft: 'draftScheduleNotice', cancelled: 'cancelledNotice' }[contract.status];
  return named(withNotice(html, notice && labels.get(`letter_${notice}`)), contract.code, labels.get('letter_nameSchedule'), contract.partnerName);
}

/** What a posted journal bills, for the tenant. Saved when it is first opened, like an approved offer letter. */
export async function billingStatement(db, access, labels, journalId) {
  const journal = await getJournal(db, access, journalId);
  if (journal.reversesId) throw notFound('Billing statement');
  await findContract(db, access, journal.contractId);
  needAll(await hiddenAreas(db, access, CONTRACT, leaseContract, journal.contractId));
  const saved = () => db.select({ html: issuedDocument.html }).from(issuedDocument).where(eq(issuedDocument.journalEntryId, journalId));
  if (!(await saved()).length) {
    const contract = await getContract(db, access, journal.contractId);
    const lines = await db.select({
      itemKind: cashFlowItem.itemKind, periodFrom: cashFlowItem.periodFrom, periodTo: cashFlowItem.periodTo, dueDate: cashFlowItem.dueDate,
      net: cashFlowItem.net, tax: cashFlowItem.tax, withholding: cashFlowItem.withholding, conditionName: conditionType.name,
    }).from(cashFlowItem).innerJoin(termCondition, eq(termCondition.id, cashFlowItem.conditionId)).innerJoin(conditionType, eq(conditionType.id, termCondition.conditionTypeId))
      .where(inArray(cashFlowItem.id, db.select({ id: journalLine.cashFlowItemId }).from(journalLine).where(eq(journalLine.entryId, journalId)))).orderBy(asc(cashFlowItem.dueDate), asc(cashFlowItem.id));
    const items = withTotals(lines, contract.decimals);
    const amounts = new Intl.NumberFormat('en', { minimumFractionDigits: contract.decimals, maximumFractionDigits: contract.decimals });
    const total = (field) => `${contract.terms.currencyCode} ${amounts.format(sum(items, field))}`;
    const html = await page(db, labels, { ...contract, schedule: { ...contract.schedule, items } }, {
      body: await templateOf(db, contract.contractTypeId, 'billingTemplateId'), title: journal.code,
      values: {
        'offer.number': contract.offerCode, 'contract.number': contract.code, 'statement.number': journal.code, 'statement.date': longDate.format(asDate(journal.documentDate)),
        'statement.due': longDate.format(asDate(items[0].dueDate)), 'statement.total': total('gross'), 'statement.toPay': total('toCollect'),
        'statement.withholding': items.some((i) => Number(i.withholding)) ? total('withholding') : '',
      },
    });
    await db.insert(issuedDocument).values({ journalEntryId: journalId, html }).onConflictDoNothing();
  }
  const [{ html }] = await saved();
  return named(withNotice(html, journal.reversedBy && labels.get('letter_reversedNotice')), journal.code, labels.get('letter_nameStatement'), journal.partnerName);
}

/** The agreement on an amendment, renewal or early termination. Once approved, each printout is saved until the change is in force. */
export async function changePage(db, access, labels, id, versionNo) {
  const change = await getChange(db, access, id, versionNo);
  needAll(change.hidden);
  const saved = () => db.select({ html: issuedDocument.html }).from(issuedDocument).where(eq(issuedDocument.contractVersionId, change.versionId));
  let html = (await saved())[0]?.html;
  if (change.status !== 'active' || !html) {
    if (!change.schedule.totals) throw conflict('incomplete', 'This change has problems to correct before it can be printed.', change.schedule.errors);
    const { terms, effectiveFrom, schedule } = change;
    // The agreement states what applies from its first day, not amounts from before earlier increases.
    const conditions = terms.conditions.filter((c) => !isOver(c, effectiveFrom, terms.startDate)).map((c) => asOf(c, effectiveFrom, terms.startDate))
      .map((c) => (c.firstIncreaseOn > terms.endDate ? { ...c, escalationKind: null, firstIncreaseOn: null } : c));
    html = await page(db, labels, {
      ...change, terms: { ...terms, conditions },
      schedule: { ...schedule, items: schedule.items.filter((i) => i.periodTo >= effectiveFrom) },
    }, {
      body: await templateOf(db, change.contractTypeId, `${change.kind}TemplateId`), title: `${change.code}-${versionNo}`,
      values: {
        'offer.number': change.offerCode, 'contract.number': change.code, 'contract.notes': change.notes,
        'contract.date': change.signedOn ? longDate.format(asDate(change.signedOn)) : '____________________',
        'change.number': String(versionNo - 1), 'change.effective': longDate.format(asDate(effectiveFrom)), 'change.reason': change.reason,
        'change.previousEnd': longDate.format(asDate(change.before.endDate)),
      },
    });
    if (['approved', 'active'].includes(change.status)) await keepPage(db, access, id, change.versionId, change.status === 'approved', html);
  }
  const notice = { draft: 'draftChangeNotice', submitted: 'submittedChangeNotice', returned: 'draftChangeNotice', rejected: 'rejectedChangeNotice', cancelled: 'cancelledNotice' }[change.status];
  return named(withNotice(html, notice && labels.get(`letter_${notice}`)), `${change.code}-${versionNo}`, labels.option('changeKind', change.kind), change.partnerName);
}

/** Fills a template for an offer or a contract. */
async function page(db, labels, record, document_) {
  const [[company], [partner], [taxNumber], [unit]] = await Promise.all([
    db.select({
      name: companyCode.name, taxNumber: companyCode.taxNumber, addressLine: companyCode.addressLine, city: companyCode.city,
      region: companyCode.region, postalCode: companyCode.postalCode, country: country.name, countryCode: companyCode.countryCode,
    }).from(companyCode).innerJoin(country, eq(country.code, companyCode.countryCode)).where(eq(companyCode.id, record.companyCodeId)),
    db.select({
      name: businessPartner.name, contact: businessPartner.contactPerson, addressLine: partnerAddress.addressLine, city: partnerAddress.city,
      region: partnerAddress.region, postalCode: partnerAddress.postalCode, country: country.name,
    }).from(businessPartner).leftJoin(partnerAddress, eq(partnerAddress.partnerId, businessPartner.id)).leftJoin(country, eq(country.code, partnerAddress.countryCode))
      .where(eq(businessPartner.id, record.partnerId))
      .orderBy(sql`array_position(array['registered', 'billing', 'mailing'], ${partnerAddress.addressType}::text)`).limit(1),
    db.select({ value: partnerTaxNumber.taxNumber }).from(partnerTaxNumber).innerJoin(companyCode, and(eq(companyCode.id, record.companyCodeId), eq(companyCode.countryCode, partnerTaxNumber.countryCode)))
      .where(eq(partnerTaxNumber.partnerId, record.partnerId)).limit(1),
    db.select({ unit: measurementType.unit }).from(measurementType).where(eq(measurementType.isLeasable, true)),
  ]);
  return layout(labels, record, { company, partner, taxNumber: taxNumber?.value, areaUnit: unit?.unit ?? '' }, document_);
}

/** The page itself, without the database. Everything entered by people is escaped. */
export function layout(labels, record, { company, partner, taxNumber, areaUnit }, { body, title, values: ownValues }) {
  const { terms, schedule, decimals } = record;
  const t = (key, ...args) => args.reduce((text, arg, i) => text.replaceAll(`{${i}}`, arg), labels.get(`letter_${key}`));
  const count = (key, n) => t(n === 1 ? key : `${key}s`, String(n));
  const amounts = new Intl.NumberFormat('en', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  const rates = new Intl.NumberFormat('en', { minimumFractionDigits: decimals, maximumFractionDigits: 4 });
  const quantities = new Intl.NumberFormat('en', { maximumFractionDigits: 4 });
  const money = (value) => `${terms.currencyCode} ${amounts.format(value)}`;

  const { months, days } = lengthOf(terms.startDate, terms.endDate);
  const length = [[Math.floor(months / 12), 'year'], [months % 12, 'month'], [days, 'day']].filter(([n]) => n).map(([n, key]) => count(key, n)).join(', ');
  const spaceNames = new Map(terms.spaces.map((s) => [s.spaceId, `${s.spaceName}, ${s.buildingName}`]));

  const values = {
    'company.name': company.name, 'company.address': address(company), 'company.taxNumber': company.taxNumber,
    'partner.name': partner.name, 'partner.address': address(partner), 'partner.contact': partner.contact, 'partner.taxNumber': taxNumber,
    'lease.type': record.contractTypeIdText, 'lease.start': longDate.format(asDate(terms.startDate)), 'lease.end': longDate.format(asDate(terms.endDate)),
    'lease.term': length, 'lease.spaces': [...spaceNames.values()].join('; '), 'lease.paymentTerm': terms.paymentTermIdText?.split(' – ').slice(1).join(' – '),
    'total.rent': money(schedule.totals.rent), 'total.deposit': money(schedule.totals.deposit), 'total.firstBilling': money(schedule.totals.firstBilling),
    ...ownValues,
  };

  const table = (headings, rows, { footer, numbers = [] } = {}) => {
    const cells = (tag, row) => row.map((cell, i) => `<${tag}${numbers.includes(i) ? ' class="number"' : ''}>${esc(cell).replaceAll('\n', '<br>')}</${tag}>`).join('');
    return `<table><thead><tr>${cells('th', headings)}</tr></thead><tbody>${rows.map((row) => `<tr>${cells('td', row)}</tr>`).join('')}</tbody>${
      footer ? `<tfoot><tr>${cells('td', footer)}</tr></tfoot>` : ''}</table>`;
  };

  const conditionAmount = (c) => {
    if (c.calculation === 'rent_months') return count('rentMonth', Number(c.amount));
    const amount = `${terms.currencyCode} ${rates.format(c.amount)}`;
    const perArea = c.calculation === 'per_area' ? ` ${t('perArea', areaUnit)}` : '';
    return `${amount}${perArea}${c.frequency === 'one_time' ? '' : ` ${t('perMonth')}`}`;
  };
  const conditionDetails = (c) => [
    c.frequency === 'one_time' ? t('oneTime') : `${labels.option('frequency', c.frequency)}, ${labels.option('timing', c.timing).toLowerCase()}`,
    c.validFrom && c.frequency !== 'one_time' && t('from', shortDate.format(asDate(c.validFrom))),
    c.validFrom && c.frequency === 'one_time' && t('on', shortDate.format(asDate(c.validFrom))),
    c.validTo && t('to', shortDate.format(asDate(c.validTo))),
    c.freeMonths > 0 && count('freeMonth', c.freeMonths),
    c.escalationKind && t(c.escalationKind === 'percent' ? 'increasePercent' : 'increaseAmount', c.escalationKind === 'percent'
      ? quantities.format(c.escalationValue) : `${terms.currencyCode} ${rates.format(c.escalationValue)}`, count('month', c.escalationEveryMonths)),
    c.firstIncreaseOn && t('firstIncrease', shortDate.format(asDate(c.firstIncreaseOn))),
    c.applyTo && t(c.applyTo === 'first' ? 'applyFirst' : 'applyLast', count('month', c.applyMonths)),
  ].filter(Boolean).join('\n');

  const tables = {
    spaces: () => table([t('space'), t('building'), t('type'), t('area')],
      terms.spaces.map((s) => [s.spaceName, s.buildingName, s.spaceTypeText, s.area ? `${quantities.format(s.area)} ${areaUnit}` : '–']), { numbers: [3] }),
    conditions: () => table([t('item'), t('appliesTo'), t('amount'), t('details')],
      terms.conditions.map((c) => [c.conditionTypeIdText, spaceNames.get(c.spaceId) ?? t('allSpaces'), conditionAmount(c), conditionDetails(c)])),
    schedule: () => {
      const all = (field) => amounts.format(schedule.items.reduce((sum, i) => sum + BigInt(i[field].replace('.', '')), 0n).toString().replace(/^(-?)(\d*)$/, (_, sign, digits) => {
        const text = digits.padStart(decimals + 1, '0');
        return `${sign}${decimals ? `${text.slice(0, -decimals)}.${text.slice(-decimals)}` : text}`;
      }));
      return table([t('due'), t('item'), t('period'), t('net', terms.currencyCode), t('tax'), t('withholding'), t('toPay')],
        schedule.items.map((i) => {
          const name = i.conditionName;
          const kind = { advance_applied: 'applied', advance_returned: 'returned' }[i.itemKind];
          return [shortDate.format(asDate(i.dueDate)), kind ? t(kind, name) : name, periodText(i), ...['net', 'tax', 'withholding', 'toCollect'].map((f) => amounts.format(i[f]))];
        }), { numbers: [3, 4, 5, 6], footer: [t('total'), '', '', ...['net', 'tax', 'withholding', 'toCollect'].map(all)] });
    },
    signatures: () => `<div class="signatures">${[t('signCompany', company.name), t('signPartner', partner.name)]
      .map((text) => `<div><p>${esc(text)}</p><div class="line"></div><p>${esc(t('signature'))}</p></div>`).join('')}</div>`,
  };
  const TAGS = { title: 'h1', heading: 'h2' };
  const content = parseTemplate(body, values).map((block) => {
    if (block.type === 'paragraph') return `<p>${block.lines.map(esc).join('<br>')}</p>`;
    return TAGS[block.type] ? `<${TAGS[block.type]}>${esc(block.text)}</${TAGS[block.type]}>` : tables[block.type]();
  }).join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(`${title} ${partner.name}`)}</title>
<link rel="icon" href="/branding/logo">
<link rel="stylesheet" href="/css/letter.css">
<script src="/print.js" defer></script>
</head>
<body>
<div class="toolbar"></div>
<main>
${NOTICE}
<header><img src="/branding/logo" alt=""><div><strong>${esc(company.name)}</strong><br>${esc(address(company)).replaceAll('\n', '<br>')}</div></header>
${content}
</main>
</body>
</html>`;
}
