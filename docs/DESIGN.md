# Lease Contract and Site Management: design and build plan

## Context

Real estate companies need the core of SAP Flexible Real Estate (RE-FX) without its weight: one place to keep buildings and spaces, take a lease from offer through approval to contract, and produce a payment schedule their ERP can post. Nothing exists for this yet, so it is a new application.

**Success looks like:** a leasing officer picks a vacant space, prepares an offer, gets it approved, converts it to a contract without retyping, and prints the payment schedule. Finance then exports balanced journals to the ERP.

### Decided by you
- One installation per client organization, with several company codes inside it.
- Lessor side first.
- Payment schedule plus posting export. The ERP remains the ledger. Changed on 24 December 2026: the product also works without an ERP, and connects to one later.
- Generic file export and API for ERPs, with code mapping.
- Configurable approval levels per company code.
- Country-neutral, with a working Philippine setup.
- Site management covers occupancy/vacancy, and permits/site documents with expiry reminders.
- The interface follows SAP Fiori design, but not SAP's colors.
- Front end on SAP Fiori's own technology; JavaScript throughout.
- Everything runs in Docker, whatever the server's operating system.

### My calls (correct any of these)
- **No client ID on tables.** Separate installations already isolate clients, so SAP's client field would add nothing.
- **Hierarchy is exactly yours:** company code → building → space. SAP's "business entity" level is left out.
- **Contract currency = company code currency.** No exchange rates in this version.
- **OpenUI5, not SAPUI5.** Both are SAP's Fiori framework with the same core controls. OpenUI5 is free (Apache 2.0); SAPUI5 needs an SAP license. OpenUI5 lacks some extras, such as smart controls and charts, so list pages are assembled from standard controls.
- **Not SAP CAP for the backend.** Its core package has SAP's own license terms rather than an open-source one. Fastify (MIT) avoids that question.
- **Plain JavaScript, not TypeScript,** as you asked. JSDoc comments and automated type checks still catch mistakes.
- **PostgreSQL**, because it can block double-booked spaces and unbalanced journals in the database itself.
- **New project folder:** `C:\Users\dreig\OneDrive\Projects\lease-management` (working name), with its own git repository.

### Not in this version
Lessee contracts and IFRS 16, receipts/open items/aging, turnover rent, index-based (CPI) escalation, utility metering, service charge settlement, site acquisition, maintenance work orders, tenant portal, e-signature, single sign-on, ERP-specific connectors. Official tax invoices (BIR-registered in the Philippines) stay in the ERP.

## Approaches considered

| Approach | Trade-off |
|---|---|
| **OpenUI5 + Node.js + PostgreSQL in Docker (chosen)** | Genuine Fiori, no SAP license, JavaScript on both sides. List and form pages take more hand assembly than with SAP's paid tools. |
| SAPUI5 with Fiori elements + SAP CAP | Generates many screens automatically, but each client would need suitable SAP licensing. |
| React with Fiori-style components | Familiar tooling, but not the Fiori stack you asked for. |

## Technology

| Layer | Choice |
|---|---|
| Front end | OpenUI5 1.154: JavaScript controllers, XML views, i18n text files, UI5 CLI for builds |
| API | Node.js 24 + Fastify, REST/JSON, request validation, OpenAPI documentation |
| Database | PostgreSQL 17, Drizzle for queries and migrations |
| Sign-in | Server-side sessions in secure cookies, hashed passwords, CSRF protection |
| Tests | Vitest (rules, API, database), OPA5 (UI5 screen tests) |

The UI and ERPs use the same service layer, so business rules exist only once. Large lists page and filter on the server.

### Docker
- `docker compose up -d` starts everything: `proxy` (Caddy, HTTPS), `app` (API plus the built UI5 files), `db`, a one-off `migrate` job, and scheduled `jobs` (expiry, reminders, backup).
- The server needs only Docker: no Node.js, database or UI5 installation. UI5 files are bundled, so **no internet access is needed at run time**.
- Images are built for Intel/AMD and ARM. They run on Linux, Windows or macOS hosts that can run **Linux containers**; on Windows Server this must be enabled and checked first, so Linux is the simplest choice.
- Database and uploaded files live in named volumes. Settings come from one `.env` file per client.
- Images have fixed version numbers. Upgrade = back up, pull, migrate, restart. Images can also be delivered as a file for servers without internet.
- Development uses the same Compose file with live reload.
- Two products from one code and one image: Lease Private Cloud (one client on its own server) and Lease Public Cloud (SaaS, many clients). They differ in settings, guide and `compose.saas.yml`. `npm run release` makes a package for each.

## Data model

Conventions: singular `snake_case` tables, surrogate `id` keys plus unique business codes, `valid_from`/`valid_to` on dated data, `numeric` money (never floating point), created/changed stamps, foreign keys everywhere. Used records are blocked, not deleted.

SAP names are orientation only. Those marked * are from memory; search did not confirm them.

| Area | Tables | SAP equivalent |
|---|---|---|
| Organization | `company_code`, `country`, `currency` | T001* |
| Finance master | `chart_of_accounts`, `gl_account`, `cost_center`, `profit_center`, `payment_term`, `tax_code`, `tax_rate` (dated) | SKA1*, CSKS*, CEPC* |
| Partners | `business_partner`, `partner_address`, `partner_tax_number`, `partner_company` (ERP customer no., terms, tax codes per company) | BUT000*, KNB1* |
| Property | `building`, `floor`, `space`, `space_type`, `measurement_type`, `space_measurement` (dated), `space_rate` (dated asking rent) | VIBDBU, VIBDRO, VIBDMEAS* |
| Lease setup | `contract_type` (has direction), `condition_type`, `account_determination` | RE-FX customizing |
| Commercial terms | `term_set`, `term_space`, `term_condition` | VICDCOND |
| Offer | `lease_offer`, `lease_offer_revision` | RE-FX contract offer |
| Contract | `lease_contract`, `lease_contract_version` | VICNCN, VIBPOBJREL* |
| Occupancy | `space_allocation` | RE-FX occupancy |
| Schedule | `cash_flow_item` | VICDCFPAY* |
| Approval | `approval_step`, `approval_request`, `approval_request_step` | Release/workflow |
| Posting | `posting_run`, `journal_entry`, `journal_line` | RERAPP |
| Integration | `installation_setting` (with or without an ERP), `export_batch`, `api_client`; ERP codes are fields of the records themselves | n/a |
| Site management | `permit_type`, `permit` | n/a |
| Documents | `document_type`, `document`, `document_template`, `issued_document` | Attachments |
| Control | `app_user`, `role`, `role_permission`, `role_authorization`, `user_role` (per company code), `number_range`, `change_log` | Authorizations, change documents |

Three structures matter most:

1. **`term_set` is shared by offers and contracts.** Each offer revision and contract version points to its own term set holding spaces, conditions and escalations. Conversion copies the approved set, so there are no duplicate offer/contract tables and every version stays readable.
2. **`space_allocation` is the only source of occupancy.** Each row is a space, a date range, and a kind (`reserved`, `leased`, `unavailable`). A PostgreSQL exclusion constraint rejects overlapping ranges for one space. "Vacant" is calculated, never stored.
3. **`cash_flow_item` stores the generated schedule.** It keeps condition, period, due date, net, tax, expected withholding and status, so past amounts never change when a rate does.

## Process and rules

```
OFFER     draft → submitted → approved → accepted → converted
                     ├→ returned (new revision)
                     └→ rejected        approved → expired / withdrawn
CONTRACT  draft → active → expired / terminated
CHANGE    draft → submitted → approved → in force
                     ├→ returned (edited and submitted again)
                     └→ rejected        cancelled at any time before it is in force
SCHEDULE  planned → posted (a reversal sets it back to planned)
```

- **Offer:** choose tenant, spaces and dates. Rent defaults from measurement × asking rate. The schedule preview updates before submission.
- **Approval:** steps run in order by role, each with an optional minimum offer value (total net rent over the term). The route is fixed at submission. Whoever submitted an offer, in any revision, cannot approve it. Each step needs a different person, so an offer or change can be submitted only when enough people hold the roles, and someone who alone is needed for a later step cannot take an earlier one. Any edit after submission needs a new revision and approval.
- **Reservation:** several drafts may target one space. Final approval reserves it until the offer's validity date; the second approval for the same space fails with a clear message.
- **Contract:** created from an accepted offer. Activation needs a signed copy attached, turns the reservation into a lease, and generates the final schedule in one transaction.
- **Changes:** amendment, renewal and early termination create a new contract version through the same approval engine. They replace only `planned` items. Nothing before the start date of a change can be altered, neither by its terms nor by the last day of a charge. When a lease ended within a billing period, its renewal starts a new line. A change reaching into posted periods says so from the first draft on, and cannot take effect until those postings are reversed. It needs a signed copy uploaded after its approval.

### Schedule calculation
- Pure functions in `server/src/rules/`, with no database access, using a decimal library.
- Condition methods: fixed amount, or rate × area. Frequency: one-time, monthly, quarterly, semiannual, annual. Due in advance or in arrears, on a set day.
- Escalation: percentage or amount every N months, compounding or not, with optional rent-free periods.
- Partial months prorate by actual days or 30/360, set per contract type. Rounding follows the currency's decimals.
- **Security deposit:** a liability, with no tax by default.
- **Advance rent:** billed upfront and applied to the first or last N months. Those months release the advance to income instead of billing again.

### Philippine sample setup
PHP, VAT 12%, expanded withholding tax 5% on rent before VAT, TIN fields, and Philippine document templates. These are dated, editable data, never code.

Example: 100 sqm × ₱1,000 = ₱100,000 rent; + ₱12,000 VAT; ₱112,000 billed; less ₱5,000 expected EWT = ₱107,000 to collect. With 5% yearly escalation, year 2 rent is ₱105,000.

EWT is shown on the schedule but not posted here, because the ERP records it at collection. Documentary stamp tax is left out of the sample data because sources conflict on the rate. **A Philippine tax adviser should confirm the setup before live use.**

### Posting and ERP
- A posting run selects due items for one company code and period, simulates first, then posts. Each item can post only once.
- Rent: debit tenant receivable, credit rental income, credit output VAT. Accounts come from `account_determination`; missing setup stops the run and lists what to fix.
- Export as CSV/Excel using the ERP codes kept on the records. An unmapped code blocks the export.
- `/api/v1` with hashed, revocable tokens: create/update master data, fetch journal batches, and acknowledge with the ERP document number or error. Repeating a call never duplicates records.

## Design system: Fiori patterns, own colors

**Components:** standard OpenUI5 controls, so behavior matches SAP Fiori rather than imitating it.

**Layouts**

| Fiori pattern | OpenUI5 control | Used for |
|---|---|---|
| Shell bar + side navigation | `sap.f.ShellBar`, `sap.tnt.ToolPage` | Every page: menu, configuration, user menu (company codes are asked for before a transaction or a list) |
| Overview page | `CSSGrid`, `sap.f.Card` | Home |
| List report | `sap.f.DynamicPage`, `sap.m.Table`, `sap.m.VariantManagement` | Buildings, spaces, partners, offers, contracts, journals |
| Object page | `sap.uxap.ObjectPageLayout` | One building, space, partner, offer or contract |
| Worklist | `sap.f.DynamicPage`, `sap.m.Table` | Approvals, permits due, vacant spaces |
| Flexible columns | `sap.f.FlexibleColumnLayout` | Building → floor → space |
| Wizard | `sap.m.Wizard` | New offer, contract conversion, posting run |

Fiori conventions also apply: value help dialogs for picking codes, message popover for errors, draft indicators, status shown by text and icon as well as color, and compact density on desktop with larger targets on touch.

**Colors (chosen by the owner, 22 December 2026):** graphite `#333A42` for main actions, dark slate `#1F2D3A` for the top bar, warm light gray `#F6F5F2` for page backgrounds, and amber `#B87514` to mark the current menu item and tab. Links are underlined, because graphite alone looks like ordinary text. Green, orange and red keep their status meanings. When a client sets a brand color, it replaces both graphite and the amber markers. No SAP blue, logo or SAP "72" font; use Inter, hosted with the app. (The first proposal was evergreen.)

Colors live in one custom theme based on SAP's open-source Horizon theme. Each client installation can supply its own brand color and logo through settings. Light theme first.

**Settle first:** I found no clear build instructions for a custom OpenUI5 theme. Phase 1 therefore starts by building the theme and one sample page inside Docker. If a full custom theme proves unreliable, the app overrides Horizon's color variables in its own stylesheet.

## Screens

- **Home:** my approvals, expiring leases, expiring permits, vacancy, rent due.
The menu has three sections, in this order (changed by the owner, 23 December 2026):

- **Master data:** buildings (floors, spaces, documents), partners, finance.
- **Transactional data:** offers, approvals, contracts, occupancy, permits, posting runs, exports.
- **Reporting:** reports, report builder and journals.

**Configuration** has its own page behind the gear at the top right: company codes (enterprise structure, administrators only), contract, condition and document types, templates, account assignment, space and permit types, roles, users, and ERP access. Approval steps are on the company code.

Lists support Excel download; company codes, buildings, spaces, partners and GL accounts also support validated upload.

**Printable documents:** offer letter, lease contract, payment schedule, billing statement. They use editable templates with merge fields, and the issued version is saved unchanged. PDF is produced through the browser's print function.

## Build phases

Each phase ends with something usable, passing tests, and a short check-in with you.

**Status (23 December 2026):** All eight phases are built. The owner approved the look after graphite and amber replaced the first palette. Phase 8 is waiting for review.

Phase 1:
- The custom theme builds reliably with UI5's own tools, so the fallback was not needed. A client brand color is applied at run time, without a rebuild.
- Buildings, floors, spaces and measurements were brought forward from Phase 2, so the sample screens use real data. Floors and spaces are view-only for now.
- The header uses `sap.tnt.ToolHeader` instead of `sap.f.ShellBar`, which did not show a company code menu filled after sign-in.

Phase 2:
- All master data shares one engine (`server/src/masterdata/engine.js`). `resources.js` describes each record type; lists, forms, Excel files and access checks follow it. Adding a record type needs a table, a definition and its texts.
- **Shared records** (charts of accounts, GL accounts, payment terms, tax codes, space and measurement types) affect every company code, so changing them needs the right for all company codes. **Partners** are the exception: anyone with partner rights in one company code may add and edit them, while their settings per company code stay separate.
- **Dated values:** starting a new rate, measurement or tax rate ends the open one the day before. The database refuses overlaps.
- **Leasable area** counts one measurement type, marked "Counts as leasable area".
- **Excel upload** works for company codes, buildings, floors, spaces, measurements, asking rents, partners (with addresses, tax numbers and company settings), GL accounts, cost centers and profit centers. Every row is checked first; all rows are saved or none. The buttons on a list also offer its parts, such as floors on Buildings and asking rents on Spaces.
- Countries and currencies are fixed ISO lists. ExcelJS was rejected because of known security flaws in its packages; `read-excel-file` and `write-excel-file` are used.
- Not built: editing number ranges on screen. Roles: see "Roles and authorization objects".

Phase 3:

- Offers with revisions, live payment schedule, submission, withdrawal and a printable offer letter. Contract types, condition types and letter templates are master data under Setup.
- **Simpler tables than planned.** `flow_type` is folded into `condition_type` (rent, charge, deposit or advance; accounts are assigned to it in Phase 7). `term_escalation` is dropped: each condition holds one regular increase, and irregular steps are entered as several conditions with their own dates.
- **Periods are calendar months.** Repeating amounts are entered per month whatever the billing frequency. Each item is rounded once. The tax rate is the one valid on the billing date; due date = billing date + payment term.
- **Advance rent** is billed and taxed at the start, then taken off the first or last months.
- **Rent over the term** counts rent only, without charges, taxes and deposits. Phase 4 uses it for approval limits.
- **Submitting fixes the schedule.** Later tax or price changes do not touch it. Changing a submitted offer needs a new revision; earlier revisions stay readable. Tenant and contract type are fixed after the first submission.
- **One page instead of a wizard** for new offers, so the schedule stays in view while entering terms.
- Templates are plain text with merge fields, without HTML. Letters are marked as draft or for approval until the offer is approved.
- `TIME_ZONE` in `.env` decides what "today" is.
- Not included: rents entered with VAT included, billing periods that start mid-month, and pick lists of more than 2,000 entries.

Phase 4:

- Approval steps, an approvals list for each approver, reservation of spaces, contracts with activation and signed copies, and printouts of the contract and its payment schedule.
- **Approval steps belong directly to a company code**; there is no separate policy table. Each step names a role and, if needed, the rent over the term from which it applies. The steps are copied when an offer is submitted, so later setup changes do not affect it.
- **No offer approves itself.** Submitting is refused when no step covers the amount or nobody else holds the role. The person who submitted cannot approve, and one person cannot decide two steps. Returning and rejecting need a reason.
- **One space, one holder.** The last approval reserves the spaces for the whole lease period. Approvals at the same moment wait for each other, and a database constraint refuses any overlap. The reservation ends when the offer is revised, withdrawn or runs out; after the tenant accepts, it stays until the contract is active or cancelled. An hourly job closes offers past their validity.
- **Contract terms are the approved ones** and cannot be edited. A draft can only be activated or cancelled. Activation needs a signing date and an uploaded signed copy, marks the spaces as leased and stores the final schedule, using the tax rates known on that day.
- **Printouts are saved.** An approved offer letter is saved when first opened. A contract shows what was printed last before activation. The payment schedule has a fixed layout and always follows the stored schedule.
- **Documents** are PDF, JPG or PNG up to 20 MB, recognized by content. They are kept in a Docker volume, not in the database, and are part of the nightly backup. Documents of an active contract cannot be deleted.
- One tenant per contract, so `contract_partner` is left out. `document_type` is a fixed list.
- Not included: contracts without an offer, so taking over existing leases needs an import (a candidate for Phase 8); e-mail notices to approvers; deputies for absent approvers; billing statements (Phase 7).

Phase 5:

- Start page, occupancy by building and floor, list of vacant spaces, permits with reminders, and documents on buildings, spaces and permits.
- **Occupancy on any day** is one query over `space_allocation`; totals, buildings, the vacancy list and the Excel files all come from it. Shares are by leasable area. Blocked spaces and buildings count only while something holds the space.
- **Reserved starts with the lease.** A space reserved from March is vacant until then and shows until when it is free.
- **Spaces out of use** (renovation, own use) are entered on the space with dates and a reason. They block approval of offers for those dates. Periods held by offers and contracts are shown in the same list and change only with them.
- **Vacant spaces lead to an offer** with the space and its asking rent filled in.
- **Permit status is calculated, never stored:** each permit type sets how many days before the end people are reminded. Renewing makes a new permit that replaces the old one, which stays readable. A permit without an end date never runs out.
- **Reminders are in the application:** cards on the start page and numbers in the menu. There is no e-mail.
- **Start page:** approvals waiting, permits due, occupancy, amounts to collect in 30 days and leases ending in 180 days. Each part appears only with the right to see it. Amounts come from the stored schedules, include tax and leave out expected withholding; payments are recorded in the ERP, so it cannot say what is overdue.
- **Documents** share one table and one service. Each belongs to exactly one contract, building, space or permit, and follows the rights to that record.
- Permits use the rights for buildings, so there are no new permissions.
- Not included: floor plan drawings with clickable spaces, maintenance work orders, reminders by e-mail.

Phase 6:

- Amendment, renewal and early termination of contracts, each with its own page, approval, printed agreement and signed copy. Contracts close by themselves after their last day.
- **A version holds the complete terms from a date on.** The contract stays as it is until the change is in force. One change at a time; it can be cancelled until then. Every version stays readable with its own schedule.
- **Dates:** an amendment starts on a chosen day and keeps the last day of the lease. A renewal starts the day after the last day and is also possible once the contract has expired. An early termination sets a new last day, which may lie in the past; the spaces cannot be changed with it.
- **Conditions run on unless they are changed.** An unchanged condition keeps its start and its increases. Editing one opens it as it stands on the first day of the change: the amount reached by then and the date of the next increase (`first_increase_on`, which offers can use too). Conditions that are over cannot be edited.
- **Only lines that really differ are replaced.** The old lines stay in `cash_flow_item` with `replaced_by_id`. A change is refused when one of them is no longer `planned`; Phase 7 sets the other statuses.
- **Advance rent** at an early end is set against the new last months. What is left over is returned as a negative line. A rent-free period is not charged afterwards; add a fee as a condition if that is agreed.
- **Approval amount** is the higher of the rent over the term before and after, so giving up rent needs the same approvers as agreeing to it did. A returned change is edited and submitted again; the contract keeps its version number.
- **Spaces:** the last approval reserves added spaces and days. They are leased, and removed ones freed, when the change is in force.
- **Printed agreements** state the amounts that apply from the first day of the change. They have one template each per contract type; existing installations get sample wording, which a lawyer must review.
- Not included: transfer to another tenant, changing the start date, and paying back security deposits (done in the ERP).

1. **Foundation:** project, full Docker setup, PostgreSQL, login, roles by company code, change log, number ranges. OpenUI5 theme and a sample list report and object page **for your review of look and colors before other screens are built**. Save this design to `docs/DESIGN.md`.
2. **Master data:** organization, finance, partners, buildings, spaces, measurements, rates, Excel upload, Philippine sample data.
3. **Calculation and offers:** schedule engine (tests written first), offers, revisions, live preview, offer letter.
4. **Approval and contracts:** policies, approval inbox, reservation, conversion, activation, final schedule, contract printouts.
5. **Site management:** occupancy views, vacancy, documents, permit expiry reminders (in-app), home page.
6. **Contract changes:** amendment, renewal, termination, expiry.
7. **Posting and ERP:** account determination, runs, reversal, journals, mapping, export, API.
8. **Release readiness:** permission review, multi-platform images, backup/restore and upgrade guide, offline delivery, per-client install guide, full walkthrough.

Notes on Phase 7:

- **One journal per contract and billing date.** A run bills the due lines of one company code in a period. The simulation shows journals and account totals; posting repeats the calculation and stops if any line, account or cost center differs from what the user saw. Amounts are posted for the spaces in force on the first day of their period; advance rent leaves the account it was billed to.
- **Accounts** are found through `account_determination` of the chart of accounts: tenant receivables, each condition type (optionally by space type), and each output tax. Missing setup or a blocked account stops the run, with links to what to fix. Deposits and advance rent are credited to liabilities; the months an advance covers release it to income.
- **Expected withholding is information on the journal, never a line.** The ERP records it at collection.
- **Journals are permanent.** The database refuses unbalanced ones and any change except the ERP's answer. A mistake is reversed, which plans the payments again. A reversal has its own posting date and cannot itself be reversed.
- **No ERP is told about what it never received.** Reversing a journal that was not exported marks both as not needed. The reversal of a journal that was sent waits for the ERP's answer: if the ERP takes the journal, the reversal follows, whatever the start date; otherwise neither is needed.
- **ERP codes instead of mapping tables.** Company codes, GL accounts, cost centers, profit centers and tax codes have an optional ERP code; the customer number is on the partner's company code settings. This way the Excel upload and the change history cover them too. A company code can state that the ERP uses the same codes. Otherwise a missing code blocks the export.
- **An export is stored as sent**, so a later change of codes does not alter the file. It can be accepted, rejected or cancelled on screen, or journal by journal through the interface. Rejected and cancelled journals go into the next export, rejected ones also when the start date has moved past them. An export the ERP has answered in part cannot be cancelled.
- **Interface `/api/v1`** for ERPs, described at `/api/v1/openapi.json`. Each program is a record under Configuration → ERP access with a role per company code and one token, which is stored hashed and shown once. It reads and saves master data by code, fetches exports and answers them. Repeating a call changes nothing.
- **Billing statement** per journal, from a template per contract type. It is not a tax invoice; that stays in the ERP.
- Not included: locking of closed periods (the ERP does this), posting on a schedule, and sending journals to the ERP without being asked.

Reports (added with Phase 8):

- **Report builder:** in the menu under Reporting, for everyone who may see data of at least one source. Fields are dragged to rows, columns, values and filters, or added with the keyboard. The result shows beside the layout and can be downloaded as Excel.
- **Sources** are payments, journal lines, contracts, offers, spaces and permits. A report shows only company codes the reader may see. Amounts in different currencies are never added up.
- **A report is private until it is shared.** Seven standard reports are supplied. Name and filters of a shared report are visible to all who may open it.

Notes on Phase 8:

- **An independent permission review** found no way to another company code's records. What it found is fixed: a crafted Excel file could use up the server's memory; someone could approve what they had submitted earlier, if a colleague submitted it again; a reader could replace the saved copy of a contract printed for signing; and four smaller leaks and races. `access.test.js` now calls every address of the interface as someone who only reads and as someone without a role.
- **Open decision:** a manager may still approve an offer they wrote if a colleague submitted it. The rule is about submitting.
- **The currency of a company code** is fixed once it has offers.

### Roles and authorization objects (added on the owner's request, 23 December 2026)
- **Company codes are enterprise structure, not master data.** Their pages need the right to change them, which only administrators have by default. Everyone still sees their names on records and in the switcher.
- **A role is activities plus values.** For each object (company code, building, space, contract type, permit type) it holds chosen entries or `*`. No value means no access. `role_authorization` has a real foreign key for each kind of value.
- **Several roles add up, but never mix.** Each role is checked on its own: right activity and every object, in one SQL condition (`Access.within`). The company code of an assignment narrows the role further.
- **Offers and contracts** count as covered only when all spaces of all their versions are, because amounts and documents are for all of them together.
- **Consistency check** (`services/roleRules.js`), on request and at every save. Errors block: missing values, change without display, activities without what they need, buildings or spaces outside the chosen company codes or buildings, posting or approving with limits, and losing company codes the role is assigned for. Warnings need a yes: values without effect, blocked entries, company codes without a chosen building, changing without being able to add.
- **The same rules hold from the other side:** a role can be assigned only for company codes it covers, and an approval step takes only a role that can decide every offer there.
- **Limits:** a role with chosen buildings, spaces or types cannot add new ones, since a new entry is not in the list yet. Business partners are shared and have no object.
- Existing roles were given `*` for every object by migration 0014, so nothing changed for their users, except that company code pages are now for administrators.
- **A release** is a folder with everything a server without internet needs. PostgreSQL and Caddy have exact versions.
- **A restore** goes into a new database that replaces the current one only when it worked, so a damaged backup harms nothing.
- Not included: taking over running leases without an offer. A client with existing contracts needs this import.

### Second round of changes (owner's request, 24 December 2026)

- **Search dialogs instead of dropdowns** for business partners and payment terms, everywhere they are chosen: forms, offers, contract changes and list filters. The server searches and sends 50 entries at a time. Other lists stay dropdowns while they are short.
- **Signing date:** activating a contract or a change proposes today.
- **Document types** are records under Configuration → Leasing, with the places they can be used: contracts, buildings, spaces, permits. "Signed copy" is needed for activation, so it cannot be blocked or moved.
- **Template editor:** typing `{{` or Ctrl+Space suggests the fields of that document. Wrong fields are marked, with the one probably meant. The finished document shows beside the text with made-up data, calculated by the same code that prints the real one.
- **Reports for everyone:** each user builds, saves and shares reports of their own, from the data their roles allow. `report.manage` allows changing or deleting shared and standard reports of others.
- **Without an ERP:** a new installation starts this way. Posting, journals, statements and reports work; exports, ERP codes and ERP status are hidden, also in Excel files, and `/api/v1` refuses calls. Under Configuration → ERP access an administrator switches the ERP on, optionally with the date from which journals are sent. Earlier journals stay here. It cannot be switched off while an export waits for an answer. Installations that already had exports or access tokens stay connected.
- **API library** on the same page: every call with its parameters, fields and an example, made from `openapi.json`, so it cannot differ from the interface.
- **Every sign-in opens Home**, whatever page was open before. Refreshing while signed in stays on the page.

### Clients, extension and workflow (owner's request, 24 December 2026)

The design is `docs/designs/2026-12-24-clients-extension-workflow.md`, built in four phases. **All four are built.** Reviews are in `docs/reviews/`. Phase A:

- **Records of the client:** GL accounts, tax codes, payment terms, and contract, condition, permit, document and other types are kept only by roles with "Shared records of all company codes" (`client.manage`). They work in the company codes they are extended to (`master_extension`). Charts of accounts, tax rates and account assignments follow what they belong to.
- **Withdrawing** stops new choices. What already uses an entry keeps it.
- **Partners** belong to company codes through their settings there. Users create them for a company code of their own; create, change and delete are separate activities. A possible duplicate elsewhere is mentioned without details.
- **A new company code** starts with nothing, everything, or the same as another one.
- **The company code dropdown in the top bar is gone.** Since then each transaction and each list asks for its own; see "Company codes of transactions and lists".
- **An ERP** extends its new records automatically where the access says so.
- **Sample users:** five jobs, each for one, several and all company codes.

Still to come: B financials by area, C workflow designer, D several clients (SaaS).

### Design review with "unslop" (owner's request, 24 December 2026)

Checked against github.com/heydamir/unslop (a method by Damir Sokolovsky). The colors, the font and the Fiori patterns stay; where the two differ, Fiori wins.

- **Floor plan** (stacking plan) on a building's occupancy page: floors from top to bottom, larger spaces wider, each named with its tenant or use. A space opens its record. The Tab key stops once, arrow keys move between spaces, and the table below says the same in full.
- **Home** leads with occupancy across the whole width: the share leased, and the five buildings with the most vacant area, drawn small.
- **One color per use:** leased graphite, reserved amber, unavailable hatched, vacant empty. Reserved keeps its amber when a client has a brand color, so it cannot look like leased.
- **Currency** stands beside its amount in lists; Excel files keep the separate column.
- **Payment schedule:** totals as separate figures, whole months by name ("Apr 2025"), and withholding in its own column where there is room.
- Digits in tables have one width. A record's number appears once, in the path above its name.

Phase B, financials by area:

- Four activities decide which amounts a role sees: rents and charges, deposits, asking rents, and amounts in reports. Hidden amounts are never sent; the page says that they are not included. This covers lists, records, schedules, Excel files, Home, history, documents and reports.

Phase C, approval workflows:

- Administrators draw a workflow for each company code: for everything, or for one kind of approval, one contract type, or both. The closest one applies. Steps are in stages; steps side by side can be decided in any order. A step names a role or a person, from which amount it is needed, and whether it is mandatory.
- A workflow is changed through a draft, checked and tried with an amount, and then activated. Running approvals keep their steps.
- On a draft offer or contract change, people with "Change for one draft" add, move or remove everything except mandatory steps. Who does that cannot approve that draft.
- Each step needs a different person. A step nobody can decide any more is given to someone else, with a reason.

Links, action items and signing (design `designs/2026-12-24-links-todo-signing.md`):

- Numbers of documents and partners are links to their records, for those who may see them. Offers, contracts and partners list their related documents.
- The bell shows notifications and open work. Home shows the open work of each kind, with links.
- An offer can be accepted only with the signed offer letter attached.
- Printed pages can be saved as a PDF with a suggested file name.
- Activating a contract needs approval where an administrator has activated a workflow for "Contract activation". General workflows do not count.

Phase D, several clients:

- A private server works as before, with one client set by its settings.
- A shared installation (`compose.saas.yml`) has a directory and a database, a login and a folder of files for each client. The sign-in page asks for the client code; `/?client=code` fills it in.
- System people sign in without a code and get the system page. Product Development looks after clients and system people and opens every client; Product Support opens those assigned to it. A switch per client keeps both out at once.
- Inside a client they have the fixed role `PROVIDER`: they configure and see everything, but make no offers, contracts or postings and approve nothing. The client's history shows what they do. What they made for a client stays when they leave.
- The application has no login that may make databases. The system page places a request, and the service `setup` does it.

### Company codes of transactions and lists

Design: `docs/designs/2026-12-24-three-levels.md`, part 1.

- A new offer, posting run or export asks for one company code first. It is part of the address and cannot be changed on the page. An offer from a vacant space takes that of the space.
- Lists, occupancy, vacant spaces and reports ask for one or more, or all. Each page keeps its own choice until the user signs out. Choosing it in the menu asks again.
- Home, the bell and approvals always cover every company code of the user. Their links open the lists the same way.
- Whoever has one company code is never asked.
- The window is a convenience. What someone may see or change is still decided by the server for every request.

## Key files

All under `lease-management/`:
- `ui/webapp/`: UI5 app (`manifest.json`, `view/`, `controller/`, `fragment/`, `i18n/`); shared list and object page helpers in `ui/webapp/base/`
- `ui/theme/`: custom colors
- `server/src/db/schema/*.js`: one file per area above; `server/drizzle/`: migrations, including the hand-written exclusion constraint and journal balance trigger
- `server/src/rules/{schedule,escalation,proration,tax,journal}.js`: pure rules with tests alongside (no database access)
- `server/src/services/{offer,approval,contract,allocation,posting,export}.js`: transactions and status changes
- `server/src/auth/access.js`: the single permission check used by every route and file download
- `server/src/routes/` for the UI and `server/src/routes/v1/` for ERPs; `server/scripts/seed-ph.js`
- `docker/Dockerfile`, `compose.yml`, `compose.saas.yml`, `compose.dev.yml`, `compose.local.yml`, `editions/`, `scripts/release.mjs`

**From `wedding-platform`:** it uses a different stack, so only ideas carry over, rewritten in JavaScript: session handling (`src/server/session.ts`), file storage (`src/server/storage.ts`), Excel templates (`src/lib/templates/`), and the migration job and health check in its `Dockerfile`.

## Verification

- **Calculation tests:** the example above, mid-month start and end, leap February, rent-free months, compounding, quarterly in arrears, advance rent on last months, zero- and three-decimal currencies.
- **Database tests on real PostgreSQL:** overlapping allocation rejected, two simultaneous approvals for one space (only one succeeds), unbalanced journal rejected, item posted only once.
- **Permission tests:** a user limited to company code 1000 cannot read or change 2000 through screens, actions, files or API; self-approval is refused.
- **End-to-end in the browser**, against the Docker stack: create building and space → offer → two-level approval → acceptance → activation → print schedule → post one month → export → acknowledge by API → amend → confirm posted rows are unchanged.
- **Look and accessibility:** no SAP colors left in any state (hover, focus, selected), text contrast at least 4.5:1, full keyboard use, and layouts checked at desktop, tablet and phone widths.
- **Reconciliation:** schedule total = journal total = export total for the period.
- **Clean install:** on a machine with only Docker and no internet, load the images, start the stack, then back up, upgrade and restore. Check both Intel/AMD and ARM images start.

Docker is installed but was not running when checked; start Docker Desktop before Phase 1.

## Sources

- SAP tables: [conditions](https://www.testingbrain.com/sap/real-estate-management-module/vicdcond-table-in-sap.html), [rental object](https://www.testingbrain.com/sap/real-estate-management-module/vibdro-table-in-sap.html), [contract tables](https://saptable-11ty.pages.dev/s4hana2020/sap-re-fx-cn-real-estate-contract-tables)
- SAP posting: [RE-FX accounting](https://help.sap.com/doc/ac60d0531d8b4208e10000000a174cb4/3.6/en-US/0f5fd0531d8b4208e10000000a174cb4.html)
- Fiori: [choosing a floorplan](https://www.sap.com/design-system/fiori-design-web/v1-154/page-types/floorplans/when-to-use-which-floorplan), [SAPUI5 and OpenUI5 compared](https://ui5.github.io/docs/02_Read-Me-First/sapui5-vs-openui5-5982a97.html), [Horizon theme package](https://www.npmjs.com/package/@openui5/themelib_sap_horizon)
- Philippine tax (secondary commentary): [EWT on commercial leases](https://www.respicio.ph/commentaries/guide-to-the-5-expanded-withholding-tax-on-commercial-lease), [VAT threshold](https://www.respicio.ph/commentaries/vat-requirements-for-commercial-lease-below-three-million-pesos-annual-gross-in-the-philippines)
