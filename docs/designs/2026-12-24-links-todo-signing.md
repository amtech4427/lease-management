# Links, action items, signed offers, saving printouts, approval before activation

Status: written on 24 December 2026 from the owner's request of that day; not built yet. Background: `docs/DESIGN.md`, `CLAUDE.md`.

The owner asked for: (1) every document or partner ID links to its record; (2) a notification bell at the top right with notifications and action items, and a summary with links on Home; (3) the signed offer letter attached when the tenant accepts; (4) "Save as" with a default file name when printing; (5) approval workflows before a contract is activated, set up by the administrator.

## 1. Links to records

- **Lists and parts:** a resource in `server/src/masterdata/resources.js` may have `links: { <column>: { to, key } }`: the target resource and the row's field with its id. A test checks that both exist (`links.test.js`), and the engine always sends `key`. `describe` leaves out links whose target the user may not open. `ui/webapp/base/cells.js` draws such a column as `sap.m.Link`; pressing it does not open the row.
  Offers: name → partner. Contracts: name → partner. Journals: name → partner, contract → contract. (The offer of a contract, and the run and export of a journal, are links on their pages; the lists have no such columns.) Spaces' occupancy: offer or contract. Permits: building and space. Spaces: building. When the title column is the partner's name, the code below stays the record's own and the row still opens the record.
- **Pages:** partner on Offer (read mode only), Contract, ContractChange and Journal; partner and contract in the journal table of posting runs and exports; code and partner on Approvals and Home. One helper `openRecordOf(resource, id)` in `BaseController` knows `ownPage` and asks about unsaved changes.
- **Reports:** columns of type `ref` whose source field has `to` (partner, contract, offer, journal, building, space) are links on rows that are not sums. `ReportTable` draws `<a>` with the address from the router.
- **Related documents** (SAP: document flow): a section on Partner, Offer and Contract. `GET /api/related/:resource/:id` (`services/related.js`) returns offers, contracts, contract changes and journals that belong together, each with kind, code, status and date, no amounts. Every kind goes through its own `access.within`. At most 100 of each, newest first.
- Without the right to open the target there is plain text. A record outside the role answers 404 as today.

## 2. Notifications and action items

Two different things, in one place:

- **Action items** are work that is open now. They are calculated, never stored, so they disappear when the work is done. `services/actionItems.js`, `GET /api/action-items?companyCodeId=`. Kinds, in this order, each with a permission and scope:

| Kind | What | Who |
|---|---|---|
| `approve` | requests this user can decide (`listApprovals`) | approvers |
| `returned` | returned offers, changes and contracts | write right on it |
| `accept` | approved offers waiting for the tenant, by validity date | `offer.write` |
| `convert` | accepted offers without a contract | `offer.read` and `contract.write` |
| `sign` | draft contracts and approved changes without a signed copy | `contract.write` |
| `submit` | signed draft contracts that need approval before activation | `contract.write` |
| `activate` | everything ready to be put into force | `contract.write` |
| `permit` | permits expired or running out | `building.write` |
| `export` | exports with a journal that is still refused, only with an ERP | `posting.write` |

  An answer has for each kind the total and the first items (`resource`, `id`, `versionNo`, `code`, `name`, `dueOn`). No amounts.
- **Notifications** are things that happened and concern one person. Table `notification` (user, kind, entity type and id, version number, actor, comment, created, read). Written in the transaction of the event by `services/notification.js`:
  - `to_approve`: a step has come to its turn → the people who can decide it. Not those who take part.
  - `approved`, `returned`, `rejected`: → whoever submitted, unless they decided it.
  - `assigned`: a step given to them.
  Code and partner name are read when shown, and only for records the reader may still see. Read ones are removed after 90 days, others after a year, by a job. `GET /api/notifications`, `POST /api/notifications/read` with `{ ids }` or `{ all: true }`; only their own.
- **Bell** (`Button` with badge in `App.view.xml`, left of the gear): the badge counts unread notifications the reader may still open. `to_approve` is marked read for everyone when its step closes. It opens a popover (full screen on phones) with two tabs, "Action items (n)" and "Notifications (n)". Each entry opens its record; opening one marks it read. It loads again when a page opens, after `reminders/changed`, and every two minutes while the browser tab is visible. `/api/reminders` returns `unread` too, a count only; action items are loaded when the popover or Home opens.
- **Home:** a card "Action items" first, over the full width: each kind with its total, and up to three items that open their record. It replaces the card "Waiting for you". The other cards stay.
- No e-mail in this version.

## 3. Signed offer letter

- New fixed document type `SIGNED_OFFER`, "Signed offer letter", and `for_offers` on document types, so administrators can allow others. `document` gets `offer_id` and, for this type only, `offer_revision_id`. The rules that hold for `SIGNED_CONTRACT` (cannot be blocked, moved, or withdrawn from a company code) hold for it too; new company codes get it.
- The offer page gets the section "Documents" with `DocumentTable`. Addresses `/api/offers/:id/documents` like those of contracts. A role without all amounts sees names but cannot open files.
- **Accepting needs a signed letter of the current revision, uploaded after its approval.** "Tenant accepts" opens a dialog with the file; when one is there already it only asks to confirm. Upload and acceptance are two calls; if the second fails the file stays and can be used or removed. The service refuses acceptance without it (`no_signed_letter`).
- A signed letter can be removed only until acceptance. A new revision needs a new one. Offers accepted earlier stay as they are.

## 4. Save as

- The bar on every printed page gets "Save as PDF" beside "Print". It asks the server for a PDF: the same address with `format=pdf`.
- The PDF is made from the same saved or rendered HTML, so both always say the same: `services/pdf.js` reads our own small set of elements (header, notice, h1, h2, p, table, signatures) and gives them to `pdfmake` (MIT), with full Inter files for the server (the app has them only in parts for browsers) and page numbers. Tested with ₱, ñ and Ł. No browser on the server.
- Default name: `<number> <what it is> - <partner>.pdf`, for example `LC-00001 Lease contract - Bayanihan Coffee Roasters, Inc.pdf`; characters Windows refuses are replaced. In Chrome and Edge the system's "Save as" window opens with it (`showSaveFilePicker`); elsewhere the file is downloaded under that name. The page title is the same name, so "Save as PDF" in the print window proposes it too.
- The bar and the title are added when a page is sent, not saved with it, so pages saved before get both. Old saved bars are replaced.
- "Save as" opens its window first and fetches the PDF after it, because browsers allow the window only right after a click.
- Drafts keep their notice. Same rights as the page.

## 5. Approval before activation

- New kind `activation` for workflows ("Contract activation"). **It is off until an administrator activates a workflow of that kind** for a company code, for all or one contract type, in the existing designer. Only workflows with this very kind count: neither the one "for everything" nor one for "all kinds" of a contract type, or installations would suddenly need approvals nobody switched on (`chooseWorkflow`). Retiring it turns it off. The workflow page says this.
- Only the first version of a contract. Changes have their approval before signing already.
- `lease_contract.status` stays `draft`; the version goes draft → submitted → approved, or returned. Approvers approve or return; ending a contract is "Cancel contract", which also cancels an open request (`cancelApproval`).
- **"Take back"** (`contract.write`, `/api/contracts/:id/take-back`) brings a submitted or approved version back to draft and ends its approval. Without it a wrong scan found after approval could only be corrected by cancelling the contract and starting again with a new offer.
- **Submitting needs the signed copy**, because that is what they approve. From submission until it is returned, the signed copy cannot be added or removed, and the printed page is no longer replaced: for the first version `contractPage` and `keepPage` render and save in draft and returned, and show the saved page when submitted or approved.
- Activation is possible when the version is approved, or is a draft or returned and no such workflow applies now. The rule for changes that the signed copy must be newer than the approval does not apply here.
- Uses `requestApproval`, `decide`, `planView`, `savePlan`, `assignStep` as they are; `subjectOf` maps `original` to `activation`; the amount is the rent over the term. Whoever submits cannot approve, also in later rounds, so `submitted` is logged with `versionNo` 1. Whoever submitted may activate.
- Addresses: `/api/contracts/:id/submit|approve|return|approval-plan`. The contract page shows the section "Approval" and the buttons as the offer page does. Approvals, Home and notifications open the contract page for it.

## Settled after the review

- **Links:** `to` may also be a function of the row, for the holder of a space (offer or contract), with the same redaction as its text. The engine adds the id columns a link needs. Report rows carry ids in `links` beside `cells`, so `cells` and Excel stay texts. A press goes through the router and `confirmLeave`; the address is only for opening in a new tab.
- **Status in lists:** `contractStatus` gets the calculated values `submitted`, `returned` and `approved` for a first version, as the version says; the column in the database stays `draft`.
- **Printed page:** if a contract was never printed before it is submitted, the first print after that is saved. A draft contract carries no draft notice, because this very page gets signed.
- **Signed letter:** `OTHER` is allowed for offers. Only a letter uploaded after the approval counts. Validity is checked first (`expired`), then the letter.
- **Bell:** covers all company codes of the user; Home follows the company filter. `to_approve` is marked read when the step is decided, or the request returned, taken back or cancelled. A step given to a role notifies its people when its turn comes; one given to a person notifies them at once.
- **PDF:** the client's logo is included as SVG, PNG or JPEG; a WebP logo is left out of the PDF. `client=` stays in the address. A final dot of a partner's name is dropped before `.pdf`. Closing the "Save as" window does nothing. Without https the file is downloaded.
- `/api/home` keeps `approvals`; only the card goes.

## Database

One migration `0020`: `notification`; `document.offer_id`, `offer_revision_id` and its owner check (`document_subject`); `document_type_signed` also rules out offers for `SIGNED_CONTRACT`; a type a client already made with the code `SIGNED_OFFER` is renamed first, with its documents; `document_type.for_offers`, the type `SIGNED_OFFER` extended to all company codes; the kind `activation` in `workflow_kind`. Existing data keeps its meaning.

## Other ways considered

- **Storing action items:** they would go stale when someone else does the work.
- **PDF with a browser on the server:** exact, but adds about 300 MB and a program to keep secure.
- **Only the print window:** it proposes the name, but people must find "Save as PDF" in it themselves.
- **A switch per company code for activation approval:** a second place that can contradict the workflow.

## Risks

- `to_approve` asks who can decide, which loads the access of each candidate. Requests already do that; the result is reused.
- Action items run several queries; each is limited and Home loads them once.
- Letters with scripts Inter does not have (for example Chinese) print well but show gaps in the PDF. Said in INSTALL.md.

## Plan

Built in a copy, because the trial system reloads `server/src` and has no migration 0020 yet. Each step has its tests first and its screens with it.

1. Try pdfmake with full Inter files (₱, ñ, Ł, logo). If it fails, decide again about section 4.
2. Migration and schema; signed offer letter with the offer page, sample data and the tests that accept offers.
3. Approval before activation with the contract page and designer (`contractActivation.test.js`: off by default, general workflows do not count, submit without signed copy, own submission also in an earlier round, return, take back, locked copy, retired meanwhile, cancel, plan of its own).
4. Notifications and action items with bell and Home (`notifications.test.js`: right people, none twice, access lost, other users' entries).
5. Links and related documents (`links.test.js`: every link has a target; hidden kinds left out).
6. PDF and "Save as" (`pdf.test.js`: every printout, old saved pages, name, notice, roles without amounts).
7. All server and screen suites, fresh review, documents. Then the trial system with the owner's yes.
