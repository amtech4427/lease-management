/** Every permission the application checks. Roles are sets of these. */
export const PERMISSIONS = [
  'client.manage',
  'company.read', 'company.write',
  'finance.read', 'finance.write',
  'partner.read', 'partner.create', 'partner.write', 'partner.delete',
  'building.read', 'building.write',
  'setup.read', 'setup.write',
  // Designing approval workflows, and changing the workflow of one draft.
  'workflow.manage', 'workflow.edit',
  'offer.read', 'offer.write',
  'contract.read', 'contract.write',
  // Which amounts someone sees of the leases and spaces they may see. See auth/amounts.js.
  'rent.read', 'deposit.read', 'rate.read', 'report.financial',
  'posting.read', 'posting.write',
  'report.manage',
  'user.manage',
];

/** Code of the role of the provider's people inside a client. See services/providerRole.js. */
export const PROVIDER = 'PROVIDER';

const READ_ALL = ['company.read', 'finance.read', 'partner.read', 'building.read', 'setup.read', 'offer.read', 'contract.read', 'posting.read', 'rent.read', 'deposit.read', 'rate.read', 'report.financial'];

/**
 * Roles created on a new installation. When a release adds permissions,
 * a migration grants them to the roles that already exist.
 */
export const STANDARD_ROLES = [
  { code: 'ADMIN', name: 'Administrator', permissions: PERMISSIONS },
  { code: 'MASTER_DATA', name: 'Master data officer', permissions: [...READ_ALL, 'partner.create', 'partner.write', 'partner.delete', 'building.write'] },
  { code: 'LEASING_OFFICER', name: 'Leasing officer', permissions: [...READ_ALL, 'partner.create', 'partner.write', 'offer.write', 'contract.write'] },
  { code: 'LEASING_MANAGER', name: 'Leasing manager', permissions: [...READ_ALL, 'offer.write', 'contract.write', 'workflow.edit', 'report.manage'] },
  { code: 'FINANCE', name: 'Finance', permissions: [...READ_ALL, 'finance.write', 'partner.create', 'partner.write', 'posting.write', 'report.manage'] },
  // For programs, not people: keeps finance data and partners up to date, and collects journals.
  { code: 'ERP', name: 'ERP interface', permissions: ['company.read', 'client.manage', 'finance.read', 'finance.write', 'partner.read', 'partner.create', 'partner.write', 'posting.read', 'posting.write'] },
  { code: 'VIEWER', name: 'Viewer', permissions: READ_ALL },
];
