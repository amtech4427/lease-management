import { eq } from 'drizzle-orm';
import { measurementType } from '../db/schema/index.js';
import { forbidden, invalid } from '../errors.js';
import { addDays, addMonths } from '../rules/dates.js';
import { BLOCK_FIELDS, DOCUMENTS, TEXT_FIELDS, unknownFields } from '../rules/template.js';
import { layout, longDate, withNotice } from './letter.js';
import { withTotals } from './termSets.js';

/*
 * What the template editor needs: the fields each document type has, and a preview with made-up data.
 * The preview goes through the same layout as real documents, so what it shows is what will be printed.
 */

const mayRead = (access) => { if (!access.canAnywhere('setup.read')) throw forbidden(); };
const START = '2027-01-01';
const written = (day) => longDate.format(new Date(`${day}T00:00:00Z`));

/** Made-up data. It says so in the names, in case a preview is ever printed. */
function example(documentType, areaUnit) {
  const space = { spaceId: 1, spaceName: 'Unit 501', buildingName: 'Sample Tower', spaceTypeText: 'Office', area: '100' };
  const condition = { spaceId: 1, calculation: 'per_area', frequency: 'monthly', timing: 'advance', freeMonths: 0, validFrom: START };
  const line = (conditionName, periodFrom, periodTo, net, tax, withholding) => ({ itemKind: 'charge', conditionName, periodFrom, periodTo, dueDate: addDays(periodFrom, 5), net, tax, withholding });
  const lines = [
    line('Security deposit', START, START, '300000.0000', '0.0000', '0.0000'),
    ...[0, 1, 2].map((n) => line('Base rent', addMonths(START, n), addDays(addMonths(START, n + 1), -1), '100000.0000', '12000.0000', '5000.0000')),
  ];
  const change = ['amendment', 'renewal', 'termination'].includes(documentType);
  return {
    record: {
      contractTypeIdText: 'Commercial lease', decimals: 2,
      terms: {
        startDate: START, endDate: '2029-12-31', currencyCode: 'PHP', paymentTermIdText: 'NET5 – 5 days after billing', spaces: [space],
        conditions: [
          { ...condition, conditionTypeIdText: 'Base rent', amount: '1000', escalationKind: 'percent', escalationValue: '5', escalationEveryMonths: 12, firstIncreaseOn: '2028-01-01' },
          { ...condition, conditionTypeIdText: 'Security deposit', calculation: 'rent_months', amount: '3', frequency: 'one_time' },
        ],
      },
      schedule: { items: withTotals(documentType === 'billing_statement' ? lines.slice(1, 2) : lines, 2), totals: { rent: '3783000.0000', deposit: '300000.0000', firstBilling: '412000.0000' } },
    },
    parties: {
      company: { name: 'Sample Properties, Inc.', taxNumber: '000-111-222-000', addressLine: '1 Example Avenue', city: 'Makati City', region: 'Metro Manila', postalCode: '1226', country: 'Philippines' },
      partner: { name: 'Sample Tenant Corporation', contact: 'Alex Santos', addressLine: '25 Example Street', city: 'Taguig City', region: 'Metro Manila', postalCode: '1634', country: 'Philippines' },
      taxNumber: '000-333-444-000', areaUnit,
    },
    values: {
      'offer.number': 'LO-00001', 'offer.revision': '1', 'offer.date': written('2026-12-01'), 'offer.validUntil': written('2026-12-31'), 'offer.notes': 'Two parking slots are included.',
      'contract.number': 'LC-00001', 'contract.date': written('2026-12-15'), 'contract.notes': 'Two parking slots are included.',
      ...(change ? { 'change.number': '1', 'change.effective': written('2028-07-01'), 'change.reason': 'The tenant asked for different terms.', 'change.previousEnd': written('2029-06-30') } : {}),
      'statement.number': 'JE-000001', 'statement.date': written(START), 'statement.due': written(addDays(START, 5)), 'statement.total': 'PHP 112,000.00', 'statement.withholding': 'PHP 5,000.00', 'statement.toPay': 'PHP 107,000.00',
    },
  };
}

/** The fields of every document type. Those in `tables` stand on a line of their own. */
export function templateFields(access) {
  mayRead(access);
  return { documents: Object.fromEntries(DOCUMENTS.map((type) => [type, { fields: TEXT_FIELDS[type], tables: BLOCK_FIELDS }])) };
}

export async function previewTemplate(db, access, labels, { documentType, body }) {
  mayRead(access);
  if (!DOCUMENTS.includes(documentType)) throw invalid('Some fields need correcting.', { documentType: 'Choose an entry from the list.' });
  const [unit] = await db.select({ unit: measurementType.unit }).from(measurementType).where(eq(measurementType.isLeasable, true));
  const { record, parties, values } = example(documentType, unit?.unit ?? '');
  const html = layout(labels, record, parties, { body, title: labels.get('letter_exampleNotice'), values });
  // The preview runs no scripts, so it has no button to print.
  const plain = html.replace(/<script.*<\/script>\n/, '').replace(/<div class="toolbar">.*<\/div>\n/, '');
  return { html: withNotice(plain, labels.get('letter_exampleNotice')), unknown: unknownFields(body, documentType) };
}
