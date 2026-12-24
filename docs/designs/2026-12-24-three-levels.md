# Three levels of access, and the company code of each transaction

Status: reviewed by two fresh readers and corrected, 24 December 2026. All steps are built: 4 to 7 first, then 1 to 3 on the same day (review: `docs/reviews/2026-12-24-company-codes.md`). The owner wants the system level now, with a second sample client that is another holding company, so steps 4 to 7 are built before 1 to 3. Builds on `2026-12-24-clients-extension-workflow.md` (part 4) and on migration 0020. Built after `2026-12-24-links-todo-signing.md` is finished.

## Problem

The provider's people, a client's IT administrators and the users of a company code are three groups with different work. Today the provider's people are looked after only from the command line, are all the same, and work inside a client as its full Administrator. And one company code, chosen on any page (also Home), silently applies to all others, so someone can start a transaction for a company code they did not think about.

## Words

| Word | Meaning |
|---|---|
| System | The whole shared installation with all its clients. |
| Client | One customer organization, with its own database. The owner's diagram calls it "tenant". On screen it is always "client", because a tenant here is someone who rents a space. |
| System people | Product Development and Product Support. In the code: `platform_admin`. |
| All company codes | A role given without a company code. It works for the whole client, including company codes added later. |

## Decided by the owner

1. **System:** Product Development and Product Support configure the system, and configure and view any client and its customers.
   Development runs the system: adds and blocks clients, manages system people, changes system settings. Support works inside the clients given to it.
2. System people switch between clients in a window. A setting per client turns their access on or off.
3. **Client:** the client's own IT administrators configure their client and its company codes, and see all company codes. Other users may be authorized to view and transact for the whole client.
4. **Company code:** leasing officer, leasing manager, finance and so on.
5. The company code is a parameter of the transaction. A small window asks for it first, from the company codes the user is authorized for, then the page opens with it fixed. With only one, the window is skipped.
6. Lists, reports and occupancy ask for one or more company codes before they show anything.
7. Home has no company code to choose.

## Goals and limits

- Part 1 changes nothing about who may read or write a record. The windows are conveniences; the server checks every request as before. Part 2 does change what system people may do inside a client.
- Not included: a system level on a private server. It has one client and no directory, so its highest level is the client's administrator, as today. Support staff who need to get in there are ordinary users that the client creates.
- Not included: billing of clients, deleting a client from the screen, signing in with another service, and a report across several clients.

## Part 1: the company code of a transaction

### Which pages ask, and how

| Page | Before it opens | Afterwards |
|---|---|---|
| New offer, posting run, export | Window "Company code", one choice | Shown as text; cannot change. To use another one, start again. |
| Offer from a vacant space | Nothing: the space decides | As above |
| Contract, contract change, activation, reversal, approval of a document | Nothing: the record decides | As today |
| Lists of the menu (master data, transactions, financial reporting), occupancy, vacancy, saved reports | Window "Company codes", one or more | Shown above the list, with "Change" |
| Report builder | Nothing until the first preview, then the same window | As above |
| Home, bell, approvals | Nothing | All company codes the user is authorized for. Approvals show the company code of each item. |
| Configuration lists | Nothing | All, with the same "Change" to narrow them |
| New building, cost center and other master data | Nothing | The company code stays a required field in the dialog, filled in when there is only one |

### One company code (transactions)

- `base/companyChoice.js`: `chooseCompany(controller, resource)` resolves to an id, or null when closed. It loads `api/options/<resource>/companyCodeId`, which already returns only company codes where this user may save that kind of record, and none that are blocked.
- One entry: used without a window. None: a message says that the user is not authorized for any company code here. Several: a list with code and name, a search field above ten entries, nothing chosen beforehand.
- For these three pages the choice goes into the address: `offers/new?companyCode=2`, `posting-runs/new?companyCode=2`, `exports/new?companyCode=2`. So reload and Back keep it. The two routes for posting runs and exports get `:?query:`, as offers have.
- If `new` is opened without the parameter, or with a company code that is not in the options, the page asks first. Closing the window goes back; without a page before it, to the list.
- The Offer page loses its company code selection, the question about clearing spaces when it changes, and `_companyKey`. The posting run and export pages lose their selection.
- Starting another one while on a new page: the address changes, unsaved entries are asked about as today, and the form starts empty.

### One or more company codes (lists, reports, occupancy)

- `base/CompanySelection.js` replaces `base/CompanyFilter.js`: a line "Company codes: 1000, 2000" with the button "Change".
- The window has a checkbox for each company code, "All company codes" on top, and "Show", which needs at least one. It loads `api/me` when it opens, so a company code added meanwhile is there. The page's last choice since signing in is ticked beforehand; the first time nothing is.
- People with one company code, or none yet (a new client), see neither line nor window, and nothing is sent.
- **The choice is kept in memory, for each page and each list separately** (`session>/selection/<page>`), never in the address. Choosing an entry of the menu asks again. Everything else that leads to the page (Back, Cancel, the browser's Back, a link in the application) uses the last choice of that page, and asks only when there is none. Reloading the browser asks again.
- Links from Home and the bell set the choice "all" for that list first, because the number beside them counts all, and a status filter where the list has a fitting one.
- Closing the window: a page with an earlier choice keeps it and shows that. One without goes to Home. Going elsewhere while the window is open closes it without an effect, also between two lists, which share one view.
- "All" sends no company code and means all the user is authorized for. This matters for partners without a company code, which only administrators see: they appear under "All" and never under single ones. Every box ticked one by one is not "All".
- "Not extended to any" ignores the choice and hides its line. "Clear" empties the filters and keeps the company codes. "New" fills in the company code only when exactly one is chosen.
- Downloads, downloads of parts, suggestions in report filters and the summary of folded filters use the page's choice. A saved view keeps no company codes; opening one keeps the page's choice.
- Saved reports and the report builder share one choice, so changing the layout of a report does not ask again.
- The report builder asks when the source of the data is chosen. Closing stays on the page and uses "All". "Change" there and on a saved report only runs the report again and keeps every unsaved change.

### Server

- Lists, options for list filters, reports, occupancy, vacancy and their files accept `companyCodeIds`: one to 500 ids, separated by commas in addresses (declared with its own pattern and length, because undeclared values are limited to 200 characters), an array in the report bodies. `companyCodeId` stays accepted for lists, because uploads and dialogs use it; elsewhere it goes at the end of step 3.
- One helper, `companiesOf(query)`, reads both names. The conditions become `= any(...)`, always together with the existing `access.within`, so an id without a right finds nothing and does not tell that it exists.
- For extended records the condition keeps its rule: found when extended to a wanted company code where this user may look.
- `/api/home`, `/api/action-items`, `/api/reminders` and `/api/approvals` lose their company code parameter at the end of step 3.

### Removed

`session>/companyKey`, `/companyCodeId`, `/companyMenu`, the channel `session/companyCode`, `CompanyFilter.js` and their texts. Known uses: List, LiveController, ReportPage, reportFilter, RecordForm, ExtensionTable, FinancePage, Record, Vacancy, workItems, Report and Approvals views, App. A search for the three names ends step 3.

## Part 2: the system level

Only in a shared installation.

### Teams and rights

`platform_admin` gets `team`: `development` or `support`.

| May | Development | Support |
|---|---|---|
| Open a client whose access is on | Every client | Only clients assigned to them |
| See the system page: clients and their state | All | Assigned ones, read only |
| Add, rename, block a client; time zone, color, logo | Yes | No |
| Turn access to a client on or off | Yes | No |
| Add, block, assign system people; give a new password | Yes | No |

- Existing platform administrators become `support` and keep their clients, so the migration gives nobody more than before. `npm run platform -- team <email> development` names the first developer from the command line.
- The last active person of Development cannot be blocked or moved to Support on the page. Nobody changes their own team or blocks themselves.

### Access per client

- `client.support_access` (boolean, true for existing clients). When it is off, neither team can open the client, and requests of system people inside are refused at once: `mayStay`, `clientsOf` and `openClient` use one shared condition for team, assignment, access and active client.
- Development can still see the client's entry (name, state) on the system page, but nothing of its data. Turning access on again needs a reason, which is recorded.
- **What the switch cannot end:** ordinary users and ERP tokens that system people made, and passwords they gave to someone, still work, because they belong to the client. When access is turned off, the client's administrators see the list of them, taken from the client's history, on their configuration page, so that they can block what they do not want.
- The client's administrators see the state as a line on their configuration page: product support and development can, or cannot, open this client. The switch is only on the system level, as decided.

### What system people may do inside a client

- They "configure and view any client's tenant and customers". So the linked user gets a new role, `PROVIDER` ("Product support and development"), instead of `ADMIN`.
- It has every permission except `offer.write`, `contract.write` and `posting.write`: they configure, look after customers and master data, and see everything, but do not make a client's offers, contracts or postings.
- **Nobody can add to it.** The roles of a linked user cannot be changed by anyone, and `openClient` sets them to exactly `PROVIDER`. `decide` refuses system people whatever their role; today they are only left out when approvers are looked for.
- The role belongs to the program: it cannot be changed, given to ordinary users, given to an ERP access or used in workflows. Opening a client creates it when it is missing and makes its permissions exactly the list, adding and removing. A private server never gets it.
- They manage users, so they could make an ordinary one with more rights than their own and sign in as that user. This is accepted, because setting up a client's first users is their work. It stands in the client's history under their name.
- Migration 0021 first gives a client's own role with the code `PROVIDER` another code (as 0020 does for `SIGNED_OFFER`) and ends the sessions of linked users. They get the role when they next open the client.

### The system page

- After signing in without a client code, system people see the system page instead of only a window. It has the parts "Clients" and, for Development, "System people" and "History". "Open" beside a client enters it. Inside a client the name in the top bar opens the window as today, with a link back to the system page.
- It is a page of its own (`view/System.view.xml`, route `system`) that uses only `/api/platform/*`. These routes check the session of the directory, never a client's.
- "History" lists who changed what at system level and who opened which client: table `platform_log` (person, action, client, person concerned, details, time). The entries of `client_choice` move there, and that table goes.
- System people get a password from Development, and must change it at their first sign-in: `platform_admin.must_change_password` and `/api/platform/password`. Otherwise whoever gave it could act under their name.
- The rule about the last developer locks the rows it counts, so two people cannot remove each other at the same moment.

### Adding and opening a client from the page

- The application never gets the login that may create databases. This stays. The page only places a request in a table of its own, `client_request`: kind (`add` or `open`), code, name, time zone, color, name of a logo file already in the branding folder, the first administrator's e-mail and name, the hash of their first password, state (`waiting`, `working`, `done`, `failed`), message, who and when. The table `client` gets its row only when the database is finished, so updates, jobs, sign-in and backup never meet a half-made client.
- A new small service `setup` in `compose.saas.yml`, with the same image and the login that `migrate` has, looks for waiting requests every ten seconds. It holds an advisory lock while it runs, so there is one worker, and saves `working` before it begins. When it starts and finds `working`, that request was interrupted and becomes `failed`.
- `add` runs `addClient`, which with `saveUser` learns to take a password hash and to demand a new password at the first sign-in. The hash is removed from the request when it ends, either way.
- `addClient` removes what it made when it fails. After an interruption a database may be left; the message then names it and says that a server administrator must look at it and remove it. Nothing removes it automatically. Then a new request with the same code works.
- `open` (a blocked client) updates its database first, as the command line does, because blocked clients are left out of updates. Blocking works at once and needs no request.
- The command line stays and does the same.

## Part 3: the client level

This exists already and is only made visible:

- The dialog for a user's roles says "All company codes (whole client)" instead of leaving the field empty.
- A tenant-wide user is any role given for all company codes, for example Leasing officer. They choose a company code before each transaction like everyone else with several.
- A new report in the user list is not needed: the column "Roles" already names the company code of each role.

## Other ways considered

- **Keep one company code for the whole session, chosen after signing in.** Less asking, but it is what the owner wants to leave: a choice made earlier applies unseen to a later transaction.
- **Company code as first field on the page.** The owner chose the window.
- **Database administrator login in the application.** Adding clients would be instant, but a fault in the application would then reach every client's data.
- **`PROVIDER` by limiting `ADMIN` in the code.** Special cases in every check; a role is visible to the client and uses the checks that exist.

## Risks

- **More clicks.** Someone with several company codes meets the window at every menu entry. The ticked last choice makes it one click ("Show").
- **Bookmarks** without parameters ask first; they do not fail.
- **People who work as platform administrators today** can no longer prepare offers inside a client. Nobody does so in the trial, which is a private server.
- The trial has no system level. To show part 2, a separate shared installation is needed for testing; the trial itself stays as it is.

## Plan

Each step leaves the system working and starts with its tests.

1. **Server, company codes:** `companiesOf`, `engine.js`, `reports/run.js`, `occupancy.js`, routes. Both names are accepted everywhere. Tests: several ids, 500 ids, an id without a right, extended records, partners without company code only under "all", files.
2. **Transactions:** `companyChoice.js`, List, Vacancy, Offer, FinancePage, PostingRun, Export; `:?query:` for posting runs and exports in `manifest.json`. Suite `company`: window with several, none with one, address reloaded, closing goes back, not authorized.
3. **Lists, reports, occupancy:** `CompanySelection.js` and every use named under "Removed"; then the old parameter goes from the server. Suites adapted (`everyPage.js` meets the window). `company` checks that a choice on one page does not reach another, that Back does not ask, and that a report being built survives a change.
4. **Directory:** migration (`team`, `support_access`, `must_change_password`, `platform_log`, `client_request`), one shared condition, rights of the teams, scripts. Tests in `clients.test.js`: every route refused for the other team, access turned off while inside, last developer.
5. **Role `PROVIDER`:** migration 0021, `openClient`, protection of the role, `decide`. Tests: configures and sees everything; cannot save an offer, contract or posting, approve, or add a role to itself.
6. **System page:** view, controller, routes. Suite `system`.
7. **Service `setup`:** script, `compose.saas.yml`. Tests: add, open after an update, failure, interruption, hash removed.
8. **Documents and review:** `DESIGN.md`, `INSTALL.md`, `CLAUDE.md`, test accounts, a goldfish review of the finished work.

Steps 1 to 3 are useful on their own and can go to the trial before 4 to 7.
