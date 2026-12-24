import { eq, isNull } from 'drizzle-orm';
import { conditionType, contractType, documentTemplate, permitType } from '../db/schema/index.js';

const OFFER_LETTER = `# Lease offer {{offer.number}}

{{offer.date}}

{{partner.name}}
{{partner.address}}
Attention: {{partner.contact}}

We are pleased to offer you the lease of the space below on the following terms.

{{spaces}}

## Lease term

From {{lease.start}} to {{lease.end}} ({{lease.term}}).

## Rent, charges and deposit

{{conditions}}

Payment: {{lease.paymentTerm}}.
Due at the start: {{total.firstBilling}}.

{{offer.notes}}

## Payment schedule

{{schedule}}

## Acceptance

This offer is valid until {{offer.validUntil}}. Neither party is bound until both have signed the lease contract.

{{signatures}}
`;

/** Sample wording only. A lawyer should review it before a client uses it. */
const CONTRACT = `# Lease contract {{contract.number}}

This contract is made on {{contract.date}} between:

{{company.name}}, the lessor
{{company.address}}
Tax number: {{company.taxNumber}}

and

{{partner.name}}, the lessee
{{partner.address}}
Represented by: {{partner.contact}}
Tax number: {{partner.taxNumber}}

## 1. Leased premises

The lessor leases to the lessee the following space:

{{spaces}}

## 2. Term

The lease starts on {{lease.start}} and ends on {{lease.end}} ({{lease.term}}).

## 3. Rent, charges and deposit

{{conditions}}

Payment: {{lease.paymentTerm}}.
Due at the start: {{total.firstBilling}}.
Total rent over the term, before tax: {{total.rent}}.

## 4. Security deposit

The lessor holds the security deposit of {{total.deposit}} for unpaid amounts and damage, and returns the balance after the lease ends and the space has been handed back.

## 5. Use and care of the premises

The lessee uses the space only for its business, keeps it in good condition, and makes alterations or sublets only with the lessor's written consent.

## 6. Default

If the lessee does not pay or comply within thirty days after written notice, the lessor may end this contract and claim what is due.

## 7. Other terms

{{contract.notes}}

This contract replaces earlier agreements about the space. Changes are valid only in writing and signed by both parties.

{{signatures}}

## Annex: payment schedule

{{schedule}}
`;

const CHANGE_PARTIES = `This agreement is made on {{contract.date}} between:

{{company.name}}, the lessor
{{company.address}}

and

{{partner.name}}, the lessee
{{partner.address}}
Represented by: {{partner.contact}}

It concerns lease contract {{contract.number}} for {{lease.spaces}}.
`;

/** Sample wording for changes of a contract, with the column of the contract type that points to it. Also for review by a lawyer. */
const CHANGES = [
  { documentType: 'amendment', field: 'amendmentTemplateId', code: 'AMENDMENT', name: 'Standard amendment', body: `# Amendment {{change.number}} of lease contract {{contract.number}}

${CHANGE_PARTIES}
## 1. Reason

{{change.reason}}

## 2. Terms from {{change.effective}}

From {{change.effective}} the lease continues on these terms:

{{spaces}}

{{conditions}}

Payment: {{lease.paymentTerm}}.

## 3. Everything else

{{contract.notes}}

All other terms of the contract stay as they are.

{{signatures}}

## Annex: payments from {{change.effective}}

{{schedule}}
` },
  { documentType: 'renewal', field: 'renewalTemplateId', code: 'RENEWAL', name: 'Standard renewal', body: `# Renewal of lease contract {{contract.number}}

${CHANGE_PARTIES}
## 1. New term

The lease, which was to end on {{change.previousEnd}}, continues from {{change.effective}} to {{lease.end}}.

## 2. Terms of the renewal

{{spaces}}

{{conditions}}

Payment: {{lease.paymentTerm}}.

## 3. Everything else

{{contract.notes}}

All other terms of the contract stay as they are.

{{signatures}}

## Annex: payments from {{change.effective}}

{{schedule}}
` },
  { documentType: 'termination', field: 'terminationTemplateId', code: 'TERMINATION', name: 'Standard early termination', body: `# Early termination of lease contract {{contract.number}}

${CHANGE_PARTIES}
## 1. Last day

The lease, which was to end on {{change.previousEnd}}, ends early on {{lease.end}}.
Reason: {{change.reason}}

## 2. Handing back

The lessee hands back the space on or before that day, empty and in good condition.

## 3. Payments until the end

{{schedule}}

The security deposit is settled after the space has been handed back.

{{contract.notes}}

{{signatures}}
` },
];

/** A starting point for new installations. Skipped as soon as any setup exists, so removed entries do not come back. */
/** Not an official invoice: that comes from the ERP. */
const BILLING = `# Billing statement {{statement.number}}

{{statement.date}}

{{partner.name}}
{{partner.address}}
Attention: {{partner.contact}}

Lease contract {{contract.number}}
{{lease.spaces}}

{{schedule}}

Total billed: {{statement.total}}
Less expected withholding tax: {{statement.withholding}}
Please pay {{statement.toPay}} by {{statement.due}}.

This statement is for your information. The official invoice is issued separately.
`;

export async function addLeaseSetup(tx) {
  if (!(await tx.select({ id: conditionType.id }).from(conditionType).limit(1)).length) {
    await tx.insert(conditionType).values([
      { code: 'RENT', name: 'Rent', kind: 'rent', isTaxable: true },
      { code: 'COMMON', name: 'Common area charge', kind: 'charge', isTaxable: true },
      { code: 'PARKING', name: 'Parking', kind: 'charge', isTaxable: true },
      { code: 'DEPOSIT', name: 'Security deposit', kind: 'deposit', isTaxable: false },
      { code: 'ADVANCE', name: 'Advance rent', kind: 'advance', isTaxable: true },
    ]);
  }
  if (!(await tx.select({ id: permitType.id }).from(permitType).limit(1)).length) {
    await tx.insert(permitType).values([
      { code: 'OCCUPANCY', name: 'Occupancy permit', reminderDays: 60 },
      { code: 'BUSINESS', name: 'Business permit', reminderDays: 45 },
      { code: 'FIRE', name: 'Fire safety certificate', reminderDays: 60 },
      { code: 'ELEVATOR', name: 'Elevator certificate', reminderDays: 30 },
      { code: 'INSURANCE', name: 'Property insurance', reminderDays: 60 },
    ]);
  }
  if (!(await tx.select({ id: contractType.id }).from(contractType).limit(1)).length) await addContractType(tx);
  // Installations from before these documents existed get the templates too.
  for (const { field, ...values } of [{ documentType: 'contract', field: 'contractTemplateId', code: 'CONTRACT', name: 'Standard lease contract', body: CONTRACT }, ...CHANGES,
    { documentType: 'billing_statement', field: 'billingTemplateId', code: 'BILLING', name: 'Standard billing statement', body: BILLING }]) {
    if ((await tx.select({ id: documentTemplate.id }).from(documentTemplate).where(eq(documentTemplate.documentType, values.documentType)).limit(1)).length) continue;
    const [template] = await tx.insert(documentTemplate).values(values).onConflictDoNothing().returning();
    if (template) await tx.update(contractType).set({ [field]: template.id }).where(isNull(contractType[field]));
  }
}

async function addContractType(tx) {
  const [template] = await tx.insert(documentTemplate)
    .values({ code: 'OFFER', name: 'Standard offer letter', documentType: 'offer_letter', body: OFFER_LETTER })
    .onConflictDoNothing().returning();
  await tx.insert(contractType).values({ code: 'COMMERCIAL', name: 'Commercial lease', proration: 'actual', offerTemplateId: template?.id });
}
