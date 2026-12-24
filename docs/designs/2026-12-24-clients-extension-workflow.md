# Client level, authorizations and approval workflows

Status: approved by the owner on 24 December 2026; phases A to D are built and reviewed (reports in `docs/reviews/`). Built differently from this text: the workflow of a draft is part of its record, so it has no address of its own; databases of clients are called `lease_client_<code>`, and their passwords are calculated from `CLIENT_SECRET`. Corrected after a review by three readers without prior knowledge (`docs/reviews/2026-12-24-clients-extension-workflow.md`). General background: `docs/DESIGN.md`.

## Words

| Word | Meaning |
|---|---|
| Client | One customer organization with everything it owns. SAP calls it "client" too. |
| Company code | A legal entity of a client. Buildings, offers, contracts and journals belong to one. |
| Client level | Records shared by the whole client: GL accounts, tax codes, payment terms, types, partners. |
| Extend | Make a client-level record usable in a company code. |
| Client administrator | Whoever has the new activity `client.manage`. The standard role `ADMIN` has it. |
| Platform administrator | A person who looks after several clients of a SaaS installation. |
| Subject | What is approved: an offer revision or a contract change: amendment, renewal, or early end (`termination` in the code). |
| Authorization object | What a role can be limited to: company code, building, space, contract type, permit type (`server/src/auth/objects.js`). |
| Own plan | The approval steps of one draft, after someone changed them there. |

## Problem

- Shared records are visible and usable in every company code. Whoever may change finance data in all company codes may change them.
- A user working for one company code sees the business partners of all.
- The dropdown in the top bar chooses a company code. The owner wants that place for the client, for administrators only, ready for SaaS.
- A role cannot hide amounts, and creating a partner cannot be separated from changing one.
- Approval is a numbered list of roles for each company code. It cannot differ by contract type or kind of change, has no parallel steps, and is not visible before submission.

## Goals

1. Client-level records are maintained and extended by the client administrator only. Everyone else sees and uses what is extended to the company codes of their roles.
2. Roles decide the company codes, buildings, contract types and financial areas a user may see and use, and separately who may create, change and delete partners.
3. A workflow designer for administrators. The workflow is visible on every draft and can be edited there by authorized users, except mandatory steps.
4. Sample users for one, several and all company codes.
5. One application can serve one client (private server) or many (SaaS), with a database for each client.

**Not included:** self-service sign-up, billing of SaaS clients, creating clients in the browser, single sign-on, workflows for posting runs or master data, reminders by e-mail, substitutes during absence, limits by GL account.

## Decided by the owner

One database per client. Users create partners for their own company code only, with creating, changing and deleting as separate activities. Financials by area. On a draft everything except mandatory steps may change.

---

## Part 1: client level and extension

### Data

New table `master_extension`: `id`, `company_code_id` (required), and one nullable foreign key for each kind: `gl_account_id`, `tax_code_id`, `payment_term_id`, `contract_type_id`, `condition_type_id`, `space_type_id`, `measurement_type_id`, `permit_type_id`, `document_type_id`; plus the usual created/changed stamps. A check requires exactly one of them. One `unique nulls not distinct` key covers all. `role_authorization` works the same way today.

Partners use the existing `partner_company` as their extension, because it already holds the settings of a partner in a company code. It gets `is_blocked`.

The chart of accounts is assigned to a company code in the company code's own record, as today. Its GL accounts are extended one by one or all together.

Document templates are not extended. They are chosen through contract types.

### Rules

- **Visible:** a user without `client.manage` sees a client-level record only when it is extended to a company code where one of their roles may read that kind of record. Client administrators see all.
- **Parts follow their record.** Addresses and tax numbers are visible when the partner is, tax rates when the tax code is, everywhere: pages, Excel, history and `/api/v1`. Today they have no check of their own. A chart of accounts and its account assignments are visible where the chart is assigned to a company code of the user.
- **Usable:** a record can be newly chosen only when it is extended to the company code of the record being edited and not blocked. Whoever may edit that record may choose it, also without the right to open the list itself. That is how payment terms work today (`isOpenChoice`). A value chosen before stays valid, exactly as with blocked entries today (`usedBefore` in `evaluateTerms`, `value === before` in `checkReferences`).
- **Account assignments** belong to a chart, not to a company code. Only client administrators change them and may choose any entry. A GL account can be extended only to company codes that use its chart.
- **Withdraw** removes the extension. Existing offers, contracts and buildings keep the entry. Refused for a GL account that an account assignment of the company code's chart or a partner of that company code uses, because posting would stop; and for a partner with offers or contracts there, who can only be blocked.
- **Two people at once:** saving a record that newly chooses an entry locks the extension row (`for share`), and withdrawing locks it `for update`. One waits for the other and then sees the result.
- **Two entries are always extended** to every company code and cannot be withdrawn: the measurement type marked as leasable (occupancy counts it) and the document type `SIGNED_CONTRACT` (activation needs it). A new company code gets both automatically, and so does every company code when an entry is marked as leasable later.
- **New company code:** the administrator chooses what it starts with: everything, the same as another company code, or nothing. For the first one, "everything" is preset.
- **Nothing is extended silently.** After creating a record the page says "Not usable in any company code yet" with the button Extend.
- **Posting** needs GL accounts extended to its company code. Otherwise the run stops with a problem of the new kind `not_extended`, in the same list as missing accounts.

### Who may change what

| Records | Today | New |
|---|---|---|
| Charts of accounts, GL accounts, account assignment, tax codes and rates, payment terms | `finance.write` in all company codes | `client.manage` |
| Contract, condition, document types | `setup.write` in all | `client.manage` |
| Space, measurement, permit types | `building.write` in all | `client.manage` |
| Document templates | `setup.write` in all | unchanged |
| Cost and profit centers | `finance.write` | unchanged |
| General data of a partner | `partner.write` anywhere | `partner.write` in every company code the partner is extended to, or `client.manage`. Partners extended nowhere: `client.manage` only |
| A partner's company code settings | `partner.write` there | changing: unchanged; adding or removing a row (extending, withdrawing) needs `client.manage` |

`client.manage` counts only in a role that covers all company codes; the role check demands that.

### Partners

- **Create** (`partner.create`): the form asks for the company code, preset when the user has only one. Partner and first `partner_company` row are saved in one transaction.
- **Possible duplicate:** the server compares the name (lower case, without punctuation) and the e-mail with all partners of the client. On a match it answers 409 `maybe_duplicate`, and the person can save anyway. For a partner the user may see, the message names it. For any other it says only that one may exist and that an administrator can extend it. A code that is already taken is refused, as today.
- **Delete** (`partner.delete`): only when no offer or contract names the partner, and with the same reach as changing general data. Addresses, tax numbers and settings go with it. Otherwise the message says to block it.
- **Excel upload** of new partners has a column for the company code. Blank is allowed for users with one company code.

### Interface for ERPs

The promise "what programs rely on must not change" (`routes/v1/index.js`) stays:

- Accounts, tax codes, rates and payment terms are written with `client.manage`. It works only for a token without a company code, as `finance.write` in all company codes does today.
- The ERP access page gets the setting **"Extend new records"**: to no company code, or to all that this access covers. The administrator decides it once. Existing accesses are set to "all it covers", so they work as before. New ones start with "none".
- `PUT` accepts an optional `companyCodes` list. It extends and never withdraws. A company code outside the token's reach is an error for that record.
- A new partner is always extended to the company code of a limited token. A row of `partner-companies` for a company code within the token's reach may be added, as today, because the token's reach was set by the administrator.
- If a code belongs to a partner the token cannot see, the answer is `exists_elsewhere`, without details.

### Screens

- **Top bar:** the company code dropdown goes. The client's name stands there as text. (Part 4 makes it a button for platform administrators.)
- **Company code as a filter on the page:** lists, Home, occupancy, vacancy, approvals, finance pages and reports get a "Company code" field in their filter bar, only for users with more than one. The choice stays while moving between pages: it keeps using `session>/companyCodeId`. A new control `base/CompanyFilter.js` replaces `onCompanyCode` in `App.controller.js`.
- **Record page of a client-level record:** section "Company codes" with the extensions, and the buttons Extend (dialog with a multiple choice) and Withdraw, for client administrators.
- **Lists of client-level records:** client administrators can select rows and use "Extend to…". For GL accounts, "Extend all accounts of a chart" is on the chart's page.

### Existing data

A migration extends every client-level record except partners to every company code. Partners keep their rows in `partner_company` and get missing ones for company codes with their offers or contracts. If the client has only one company code, all partners get it. Partners left without a row are visible to client administrators only, who find them with the filter "Not extended".

**What users will notice:** fewer partners in the lists; general data of a partner shared with other company codes is read-only for people who do not work for all of them; shared records are maintained by client administrators.

| New permission | Existing roles that get it | Standard roles on new installations |
|---|---|---|
| `client.manage` | `ADMIN`; and roles used by an ERP access without company code that have `finance.write`, cover all company codes and belong to no person | `ADMIN`, `ERP` |
| `partner.create` | all with `partner.write` | `ADMIN`, `MASTER_DATA`, `LEASING_OFFICER`, `FINANCE`, `ERP` |
| `partner.delete` | `ADMIN` | `ADMIN`, `MASTER_DATA` |

If an ERP access loses its write access because a person has the same role, `migrate.js` names it in its output, and the ERP access page shows it with the remedy: a role of its own. Both lists are needed, because migrations run before the standard roles are created.

---

## Part 2: authorizations and sample users

### Partners

The area "Business partners" of a role gets four activities: display, create, change, delete. They follow the company codes of the role.

### Buildings and contract types

These exist as authorization objects and already limit offers, contracts, buildings, permits, occupancy and reports. Two rules change:

- From phase C on, a role limited to buildings, spaces or contract types may be used for approval. Until then that stays refused. See "Who can decide" in part 3.
- Posting still needs a role without such limits, because a run covers a whole company code.

### Financials by area

New activities in the area "Financials":

| Activity | Shows |
|---|---|
| `rent.read` | Rents and charges of offers and contracts with their tax, their lines in the schedule, and the total rent |
| `deposit.read` | Deposits and advance rent, their lines in the schedule, and the total of deposits |
| `rate.read` | Asking rents of spaces, in lists, records and vacancy |
| `report.financial` | Amounts in reports at all: the sources "payments" and "journal lines", and amount fields in the others. Each amount also needs its own area, see below |

Sums that mix both kinds (first billing, amounts to collect, rent due on Home, billing statements) need `rent.read` and `deposit.read`.

Journals and exports stay with `posting.read`. Accounts, tax codes, account assignment, cost and profit centers stay with `finance.read`.

They work like every other activity: `access.within('rent.read', CONTRACT)` decides for each record, so a role can show rents for some buildings only.

**Hidden means absent.** The server sends null instead of the value and names the area in `hidden: ['rent', …]`, so the screen can say "Not included in your role". This applies to:

| Place | What happens without the activity |
|---|---|
| Lists and records (`resources.js`) | A field marked `amount: 'rent' \| 'deposit' \| 'rate'` returns null. Sorting and filtering use the same guarded expression, so order reveals nothing. |
| Offer, contract, change pages | Conditions of hidden kinds keep their name and dates, without amounts. Schedule lines of hidden kinds are absent; totals need both `rent.read` and `deposit.read`. |
| Printed offers, contracts, statements | Refused with 403 unless both are held, because these texts contain everything. |
| Uploaded documents of contracts | The same. A signed contract names the rent. |
| Change history | Entries about amounts, conditions and totals are left out. |
| Approvals list | The amount is left out; see part 3 for who can approve. |
| Home, vacancy, Excel files | Built from the same services, so the same rules apply. |
| Reports | Two checks. Without `report.financial`, fields marked `amount` in `sources.js` can neither be chosen nor filtered, and a shared report names what is missing. With it, each row still needs the area for that lease: amounts of "contracts" and "offers" are null where `rent.read` is missing, and lines of "payments" are left out by their kind of condition (`rent.read` or `deposit.read`). A note says that rows were left out. "Journal lines" need `posting.read`, as today. |
| Workflow of a draft or request | Minimum amounts, "not needed at this amount" and left-out steps show rents. Without `rent.read` only the names of the steps are shown. |
| Choices for offers (`termChoices`), previews | They contain asking rents and amounts. The role check makes sure that whoever may use them sees these areas. |

**Role check** (`roleRules.js`):

- Error: `offer.write` or `contract.write` without `rent.read`, `deposit.read` and `rate.read`; `building.write` without `rate.read`, because asking rents would be overwritten unseen; a role used for approval without `rent.read` and `deposit.read` (also in `whyNotApprover`); `rent.read` without seeing offers or contracts; `rate.read` without `building.read`; `client.manage` without all company codes; `partner.create`, `.write` or `.delete` without `partner.read`.
- Warning: `deposit.read` without `rent.read`, because a deposit in months of rent reveals the rent; `posting.read` without `rent.read`, because journals show rents; `report.financial` without any amount to show.

**Existing roles:** roles that see offers or contracts get `rent.read` and `deposit.read`; roles with `building.read` or `offer.write` get `rate.read`; all of these get `report.financial`. All standard roles except `ERP` have the four. Nothing changes until an administrator changes a role.

The areas follow the lease or space, so a user with `rent.read` in one role and `contract.read` in another sees amounts only where both apply.

### Sample users

The sample data gets a third company code, `3000` "Sample Retail Centers, Inc.", with one building and six spaces, so that "several" and "all" differ. All users share the password from `SAMPLE_PASSWORD`.

| Set | Company codes | Users |
|---|---|---|
| One | 1000, 2000 and 3000, each | `data.1000@`, `leasing.1000@`, `manager.1000@`, `finance.1000@`, `viewer.1000@example.test`; the same for 2000 and 3000 (15 users) |
| Several | 1000 and 2000 | `data.multi@` … `viewer.multi@example.test` (5 users) |
| All | `*` | `data.all@` … `viewer.all@example.test` (5 users) |

The five users of today (`data@`, `leasing@`, …) stay, because tests and guides use them. The administrator is the existing account from `.env`. The Excel file with the test accounts lists all of them. It stays out of git.

Existing sample installations get company code 3000 through a new step `addSampleCompany` in `scripts/seed-ph.js`; `seedPhilippines` itself stops as soon as a company code exists.

---

## Part 3: approval workflows

### What a workflow is

Stages in order, each with one or more steps. All steps of a stage must be approved before the next stage opens; steps in one stage run at the same time. Each step names a role or a person.

| Table | Fields |
|---|---|
| `workflow` | company code, name, `subject_kind` (null: all; `offer`, `amendment`, `renewal`, `termination`), contract type (null: all), status (`draft`, `active`, `retired`), `replaces_id`, version stamps |
| `workflow_step` | workflow, `step_key` (stays the same when a workflow is copied into its next version), `stage_no`, `position`, name, role or user (exactly one), `minimum_amount` (null: always), `is_mandatory` |
| `approval_plan` | offer revision or contract version (exactly one), `workflow_id` it came from, who changed it and when |
| `approval_plan_step` | plan, `source_key` (the `step_key` it came from; null: added), and the same fields as `workflow_step` |
| `approval_request_step` (exists) | gets `stage_no`, name, `user_id`, `is_mandatory`, `is_added`; `role_id` becomes nullable, and exactly one of role and user is set |

`approval_step` is no longer used. The table is dropped one release later, so its data survives a problem. A migration turns the steps of each company code into one active workflow "Standard approval" for all kinds and types. Each step gets its own stage and is mandatory, so approvals run as before. Open requests keep their steps; `stage_no` is their `step_no`.

Two cases need care. A company code without steps, where nothing can be submitted today, gets one step for the role `ADMIN`. A company code whose steps all have a minimum amount is taken over as it is; amounts below it are refused as today, and the designer shows the error until it is corrected.

A new company code gets a "Standard approval" with one step: `LEASING_MANAGER` if that role can approve there, otherwise `ADMIN`.

**The amount** is what `requestApproval` receives today, in the currency of the company code: for offers the total rent over the term, for contract changes the larger of the total rents before and after the change.

### Which workflow applies

Only one active workflow can exist for the same company code, kind and contract type. The first match counts:

1. this kind and this contract type
2. this contract type, all kinds
3. this kind, all contract types
4. all kinds, all contract types

The last one must always exist, so nothing is ever without a workflow. It can be replaced but not retired.

### Designer

Configuration → Leasing → Approval workflows. The new activity `workflow.manage` counts for the company codes of the role. Page `Workflow`, built from OpenUI5 controls; the process flow control of SAPUI5 needs a license.

- The workflow is drawn from left to right: Submitted, the stages, Approved. Steps are cards with the name, who decides, and from which amount.
- A step is dragged from the palette between two stages (new stage) or onto a stage (at the same time). Everything also works by keyboard: Add step, Move earlier, Move later, Same time as before, Remove.
- The selected card's settings stand beside the drawing: name, role or person, from amount, mandatory.
- **Try it:** kind, contract type and amount show which steps would run and who could decide each.
- **Check** lists errors and warnings, as for roles. **Activate** needs a clean check. Changing an active workflow makes a new draft that replaces it when activated. Earlier versions stay readable.
- **Copy to company code** makes a draft there.

**Choosing a person:** `GET /api/workflows/people` returns the names of those who could decide in this company code, for whoever has `workflow.manage` or `workflow.edit` there. The list of users itself stays with administrators.

Errors: every step has a minimum amount, so small amounts would have none; a role or person who cannot see offers, contracts, rents and deposits there; more than 20 steps. Warning: too few different people for all steps.

### On a draft

- Offers, amendments, renewals and early ends show the section "Approval" from the first draft on, with the same drawing in small. Everyone who sees the record sees it. Steps below their minimum amount are shown as "not needed at this amount".
- As long as nobody changed it, the drawing follows the standard. No `approval_plan` row exists then.
- With the new activity `workflow.edit` and the right to change the draft, a user can add steps, remove or change optional ones, and move them. Mandatory steps cannot be removed or changed, and stay in their order among each other. Steps can be added between them.
- The first change saves an own plan. **Back to standard** deletes it. A plan needs at least one step without a minimum amount, so it can never be empty.
- Saving a plan sends the version of the offer or contract, locks it like every other change and raises its version. It cannot cross with a submission.
- A new revision of an offer, or a change returned to its author, keeps the own plan.

### At submission

In the transaction that submits:

1. Find the workflow that applies now, from company code, kind, contract type.
2. Without an own plan, take its steps. With one, compare by `step_key`: every mandatory step of the workflow that applies now must be in the plan with the same person or role and minimum amount, and in the same order. Stage numbers may differ. If not, answer 409 `plan_outdated`. The page then offers "Update": mandatory steps are taken from the workflow, former mandatory steps that it no longer has are removed, and optional and added steps stay.
3. Leave out steps whose minimum amount is not reached. If none remains, refuse with `no_approval_step`, as today.
4. Check that different people can decide all steps (`canStaff`, as today).
5. Copy the steps to `approval_request_step`. Later changes of the setup do not alter a running request, as today.

### Who can decide

A person can decide a step when they are the named person or hold the named role for the company code, may see this offer or contract with its rents and deposits (`access.holds` for each needed activity), did not submit it in any round, did not change its own plan, and have not decided another step of it. Without the rule about the plan, a manager could remove an optional check from someone's draft and then approve it alone. The same function serves submission, "my approvals", the pages and the decision itself. It replaces `holdsRole` and `notInvolved` in `approval.js`.

For lists, SQL finds candidates by role or name as today, and `loadAccess` of the signed-in user gives the conditions. For submission, and for the question whether someone is needed for a later step, the access of each candidate is loaded; a step has rarely more than a few.

**Steps at the same time:** a decision names its step. The server locks the request and checks that this step is open in the current stage, instead of comparing the version of the offer, so two people can decide different steps at the same moment. Whoever could decide two steps chooses one on the page. Returning or rejecting ends the whole request; other open steps become `cancelled`. Spaces are reserved, as today, when the last step is approved.

### Approvers see what differs

The section "Approval" says who changed the standard and how: added, removed, changed, moved. The history of the offer or contract records each change. The inbox marks such entries "Changed workflow".

### A request that got stuck

When someone leaves, `workflow.manage` can give an open step to another role or person, with a reason. It is recorded, and the same rules decide who qualifies.

### Permissions for existing roles

`ADMIN` gets `workflow.manage` and `workflow.edit`. `LEASING_MANAGER` gets `workflow.edit`. Other roles get neither; an administrator adds them.

---

## Part 4: several clients in one application

### How it works

- **Private server (as today):** `DATABASE_URL` names the one database. There is one client, its name comes from `BRAND_NAME`, and nobody chooses anything.
- **SaaS:** `DIRECTORY_URL` names a small extra database, the directory. It has `client` (code, name, database name, files folder, time zone, brand color, logo, active), `platform_admin` (e-mail, password, active) and `platform_admin_client`, plus their sessions. `DIRECTORY_URL` set means SaaS. Each client's database has a login of its own, which can open no other.
- Every request belongs to one client. The hook in `app.js` finds it and sets `request.db`, `request.files` and `request.access`. Routes and services take the database as an argument already; the routes change from the shared `db` to `request.db`.
- `clients.js` opens a connection pool for a client on first use, with at most five connections, and closes it after 15 idle minutes. `compose.saas.yml` sets PostgreSQL to 300 connections, enough for about 50 clients in use at the same moment. More need a connection pooler, which is not part of this design.

### Signing in

- In SaaS the sign-in page asks for the client code besides e-mail and password. The link `/?client=acme` fills it in, and the browser remembers it; clearing the field forgets it. A wrong code gives the same message as a wrong password. Before sign-in the page shows neutral colors and no logo, because a logo would confirm the code.
- The session cookie holds `<client code>.<token>`. The token is looked up in that client's database only, so a cookie never opens another client.
- Tokens for `/api/v1` start with the client code in the same way. Existing tokens without one keep working on private servers.

### The pop-up

- A platform administrator signs in with the client field empty. The pop-up window opens with the clients assigned to them (search, code, name) and cannot be closed without a choice.
- Later, the client's name in the top bar is a button that opens the same pop-up. For everyone else it is text.
- Signing in creates a session in the directory with a cookie of its own. It opens only the list of clients and the choice, and lasts as long as a normal session.
- Choosing a client starts a second session in that client's database for a linked user, and Home opens. Unsaved changes are asked about first. Signing out ends both.
- For linked users every request also checks in the directory that the person is active and still assigned to this client. Removing someone there works at once.
- The linked user is an ordinary `app_user` marked `is_platform`, with the name of the person, the role `ADMIN` and no password (`password_hash` becomes nullable). Sign-in with a password and setting one are refused for these users, and they do not count as the last administrator. The e-mail is unique for each value of `is_platform`, so an ordinary user may have the same one. So the client's history shows who did what, and the client's administrator can see and block that user.
- Each choice is recorded in the directory and in the client's change log.

### Operating it

- `npm run client -- add|list|block` creates a client's database, runs the migrations, adds the standard data and the first administrator, and registers it.
- `npm run platform -- add|assign|unassign|block` looks after platform administrators. The first password is entered at the prompt.
- `migrate.js`, `jobs.js` and `backup.sh` go through all active clients. One failing client is reported and does not stop the others. A client whose database is behind the program answers "being updated" (503) until it is migrated.
- Restore works for one client.
- `compose.saas.yml` adds the directory. A private installation does not change.

---

## Other ways considered

| Idea | Why not |
|---|---|
| A client column on every table | The owner chose separate databases. One forgotten filter would show another client's data, and restoring one client would be hard. |
| A schema for each client in one database | Migrations and backups of single clients are harder than with databases, and the separation is weaker. |
| Extension as a list of company codes inside each record | No foreign keys, no history for each company code, and slow lists. |
| One extension table for each kind | Nine equal tables and definitions. `role_authorization` already solved the same case with one. |
| Financials as an authorization object with values | It would need values that are not records. As activities, they get company codes, buildings and contract types for free. |
| A library for the designer (BPMN) | Loops, timers and scripts nobody asked for, and a look unlike Fiori. |
| Free conditions (formulas) in workflows | Kind, contract type and amount cover the known cases and can be checked before activation. |

## Risks and limits

- **Hidden amounts can still be told by people,** or be in a building's documents and free notes. Only the listed places are covered.
- **A leak through a forgotten place** is the main risk of part 2. The test described below goes through every route.
- **Duplicate check:** someone who enters a name learns that the client may already have such a partner. Without this, the same partner would soon exist many times. No code, name or company code is shown.
- **More setup for administrators:** every new tax code or type must be extended. The mass action keeps this short.
- **Approval with a limited role:** if an offer later gets spaces outside the approver's role, the check at submission catches it.
- **SaaS:** all clients share one application and one version. Sign-in attempts are limited for each address and account, as today. One very large client can slow down others.
- **Going back:** each part has its own migration. Before an upgrade the backup is the way back, as today; whatever was entered after the upgrade is then lost.

## Plan

One phase at a time, each checked in with the owner. The system works after each.

### Phase A: client level, extension, partners (part 1), partner activities, sample users

1. `server/src/db/schema/extension.js` new; `partner.js` gets `isBlocked`; `schema/index.js`; migration `0016_extension.sql` with the data steps above.
2. `auth/permissions.js`: `client.manage`, `partner.create`, `partner.delete`; `roleRules.js` rules; texts.
3. `masterdata/resources.js`: `extension: '<column>'` on the nine kinds; `create` and `remove` permissions for partners; `write: 'client.manage'`. `engine.js`: `visible`, `canWrite`, `listOptions`, `checkReferences` and `describe` follow them. The company code of the edited record is its `companyCodeId`, else that of its building or space.
4. `services/extension.js` new: list, extend, withdraw, extend all; `routes/masterData.js`: `GET`, `POST`, `DELETE /api/data/:resource/:id/extensions`, and `POST /api/data/:resource/extensions` for several. They check the permission before the kind of record.
5. `services/offer.js` (`checkPartner`, `tenantOf`, `termChoices` accept and return everything today), `offerTerms.js`, `contract.js`, `contractChange.js`, `document.js`, `documentTypes.js` (gets the company code), `leaseSetup.js`, `posting.js`, `erpData.js`, `apiClient.js` and its table ("Extend new records"), `routes/v1/openapi.js`, `masterdata/excel.js`, `scripts/migrate.js`.
6. Screens: `base/CompanyFilter.js`, `base/ExtensionTable.js` new; `App`, `List`, `Record`, `Home`, `Vacancy`, occupancy, finance and report pages.
7. `services/sampleData.js`: company code 3000 (`addSampleCompany`) and the 25 users, in `startTestApp` only on request, because hashing their passwords takes time.

Tests: `extension.test.js` (visible, usable, withdrawn but still in use, always extended, partner in two company codes, duplicate with and without sight of it, delete used and unused, API with both settings, upload, addresses and tax numbers of a hidden partner on every way out, a foreign partner number in choices, creating and changing an offer, withdrawing while an offer is saved, a role with `offer.write` but no `finance.read`). Updated: `masterData` and `contracts` (both create a company code 3000 of their own, which becomes 9000), `roles`, `access` (input for the new routes), `erpApi`, `sampleData`; screen suites `setup`, `offers`, `admin`, and a new `extend`.

### Phase B: financials by area (part 2)

1. Permissions, migration `0017_financials.sql`, `roleRules.js`.
2. `auth/amounts.js` new: which kinds of amount are hidden for a record, and the function that removes them from terms, schedules, totals and history.
3. `resources.js`, `engine.js`, `offer.js`, `contract.js`, `contractChange.js`, `letter.js`, `document.js`, `home.js`, `occupancy.js`, `approval.js`, `reports/sources.js`, `reports/run.js`, `services/report.js`.
4. Screens: "Not included in your role" in the shared fragments; role page.

Tests: `amounts.test.js` signs in a user without any financial activity, calls every GET route in `app.routeList`, each record type, and the POST routes that only read (running a report, its file, previews) for records with known, unusual amounts, and searches each answer for those numbers. Excel files are unpacked first. The same with only `rent.read`, only `deposit.read`, only `rate.read`, only `report.financial`, and with `rent.read` for one building but `contract.read` for all. Role check: each new error and warning. Screen suite `viewer`.

### Phase C: workflows (part 3)

1. `schema/approval.js`, migration `0018_workflow.sql`.
2. `rules/workflow.js` new, pure and tested first: choose the workflow, steps for an amount, compare a plan with its workflow, add missing mandatory steps, `canStaff` moved here.
3. `services/workflow.js` new (design, check, activate, copy, reassign); `services/approval.js` (stages, persons, plans); `offer.js`, `contractChange.js`, `roleRules.js`, `setup.js`, `sampleData.js`; `approval-steps` leaves `resources.js`, `workflows` joins as a `managedBy` resource with its own page.
4. `routes/workflows.js` new; `GET`, `PUT`, `DELETE` of `/api/offers/:id/approval-plan` and `/api/contracts/:id/change/approval-plan`.
5. `base/WorkflowCanvas.js` new, used by page `Workflow` and, smaller, by the section "Approval"; `Configuration`, `Offer`, `ContractChange`, `Approvals`.

Tests: `rules/workflow.test.js`, `workflow.test.js` (each choice of workflow, parallel steps, two people at the same moment, one person who fits two steps, return with other steps open, named person, limited role, a workflow replaced while a plan exists, another contract type while a plan exists, mandatory steps through the API, the person who changed the plan, reassigning, migrated requests, company codes without steps or with minimum amounts only). Updated: `contracts`, `roles`, `access` and `sampleData` tests, which use `approval_step`; screen suites `workflow` (mouse and keyboard), `offers`, `amend`, `approval`.

### Phase D: several clients (part 4)

1. `config.js`, `clients.js`, `directory/schema.js` with its own migrations, `scripts/client.js`, `scripts/platform.js`; `schema/control.js` (`is_platform`, nullable password).
2. `app.js` hook; every route file from `db` to `request.db`; `sessions.js`, `apiClient.js`, `branding.js`, `fileStore.js`, `jobs.js`, `migrate.js`, `backup.sh`, `compose.saas.yml`, `INSTALL.md`.
3. `Login`, `App`, `base/ClientDialog.js` new.

Tests: `clients.test.js` with two clients: the same e-mail in both, a cookie and a token of one used on the other, every route in `app.routeList` asked with ids of the other client, files, a blocked client, a platform administrator removed while signed in, a password for a linked user refused, a client behind in migrations, a job failing for one. The whole existing suite runs in private mode.

After each phase: `DESIGN.md`, `CLAUDE.md`, a review of the changes by someone who has not seen the work, release. The guides are updated when the owner asks.
