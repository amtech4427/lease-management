# Process claims in DESIGN.md and CLAUDE.md compared with the code

Blockers 0, Major 3, Nits 13. Code read, nothing run. Paths are relative to the project; `S/` = `server/src/services/`.
Kind: **missing** (the documents do not say it), **intended** (another record explains it), **unexplained**.

## Major

### M1. An accepted offer can still be withdrawn, which frees the space (unexplained)
- Place: docs/DESIGN.md:210 "after the tenant accepts, it stays until the contract is active or cancelled"; docs/DESIGN.md:96-98 (offer diagram).
- Evidence: `WITHDRAWABLE` includes `accepted` (S/offer.js:32); `withdrawOffer` calls `releaseSpaces` (S/offer.js:256-262). server/test/contracts.test.js:186-187 withdraws an accepted offer and asserts that no allocation is left. The Withdraw button follows the same flag (ui/webapp/view/Offer.view.xml:39).
- The diagram has further gaps. It shows expiry and withdrawal only from `approved`. The code also withdraws from draft, submitted, returned and accepted (S/offer.js:32), expires `submitted` offers (S/offer.js:311), and starts revisions from submitted, approved and expired, not only returned (S/offer.js:31).
- Action: correct line 210 and the diagram; if withdrawing after acceptance is not wanted, ask the owner before changing the code.

### M2. A signed copy uploaded before approval, or before later edits, is enough to activate a change (missing)
- Place: docs/DESIGN.md:233 "each with its own page, approval, printed agreement and signed copy"; also :109. Neither says the copy must be of the approved terms.
- Evidence: a signed copy attaches to any open version, including draft, submitted and returned (S/contract.js:42, 204-207; S/contractChange.js:26, 96). Activation only checks that some document exists for the version (S/contract.js:129-130). `saveChange` (S/contractChange.js:196-222) and a return (:254-271) leave that document in place; the only deletion of documents is `detach` (S/document.js:52). So: upload in draft, edit the rent, submit, approve, activate with the old copy. server/test/contractChanges.test.js:381-383 uploads to a draft renewal and expects success; no test covers edit after upload.
- The change page offers the upload only once approved (ContractChange.view.xml:30), but the contract page (Contract.controller.js:64) and the API accept it earlier.
- Action: accept the signed copy of a change only when it is approved, or require a copy uploaded after the last approval; then state the rule at :233.

### M3. An approval route that needs two people can be submitted when only one exists (missing)
- Place: docs/DESIGN.md:209 "Submitting is refused when no step covers the amount or nobody else holds the role ... one person cannot decide two steps."
- Evidence: `requestApproval` looks for one approver per step on its own and never checks that the steps have different people (S/approval.js:43-48). If the same single person holds both roles, submission succeeds, they decide step 1, and step 2 refuses them with `second_person` (S/approval.js:29-30, 79; also the unique key in server/src/db/schema/approval.js, `approval_request_step_person_key`, line 68). Nobody can finish it until a role is granted. server/test/contracts.test.js:124-126 tests `no_approver` only for a single step.
- Action: check at submission that the steps can be given to different people, or document the limit.

## Nits

### N1. Contract diagram lacks two status changes (missing in the diagram, described elsewhere)
- Place: docs/DESIGN.md:99. Evidence: draft to `cancelled` (S/contract.js:156-164), and `expired` back to `active` by a renewal (S/contractChange.js:132, 316; contractChanges.test.js:307-313). Text at :211 and :235 describes both.
- Action: add both to the diagram.

### N2. Cancelling a draft contract leaves its offer `converted` for good (missing)
- Place: docs/DESIGN.md:210-211. Evidence: `cancelContract` does not touch the offer (S/contract.js:156-168); `converted` is in neither `REVISABLE` nor `WITHDRAWABLE` (S/offer.js:31-32); one contract per offer (server/src/db/schema/contract.js:21). A new offer is needed.
- Action: add one sentence.

### N3. Expired offers can block a contract change for up to an hour (missing)
- Place: docs/DESIGN.md:210 "The reservation ends when the offer ... runs out". Evidence: `decideOffer` clears expired offers first (S/offer.js:275-276); `decideChange` does not (S/contractChange.js:254-262), so it waits for the hourly job (server/src/jobs.js:10). contracts.test.js:193-194 covers offers only.
- Action: call `expireOffers` in `decideChange` too.

### N4. Reminder numbers are not refreshed after every change to approvals or permits (unexplained)
- Place: CLAUDE.md:54. Evidence: publishers are Offer.controller.js:336 (decisions), ContractChange.controller.js:189, List.controller.js:348 and Record.controller.js:351. Submit, revise and withdraw of an offer go through `step()`, and submit of a change through `onSubmit` (ContractChange.controller.js:166-179); neither publishes. Nor does the Excel upload of permits (List.controller.js:377). An approver who withdraws or revises a waiting offer keeps the old number.
- Action: publish in those places.

### N5. A document of an active contract can be deleted in one case (unexplained)
- Place: docs/DESIGN.md:213 "Documents of an active contract cannot be deleted." Evidence: the signed copy of an open change can be (S/contract.js:98-99, 221; contractChanges.test.js:383-385).
- Action: add the exception.

### N6. "`document_type` is a fixed list" is out of date (intended: docs/DESIGN.md:295, CLAUDE.md:30)
- Place: docs/DESIGN.md:214. Evidence: table `document_type` (server/src/db/schema/contract.js:98-114).
- Action: mark line 214 as replaced.

### N7. Floor plan listed as not included (intended: docs/DESIGN.md:306)
- Place: docs/DESIGN.md:229. Evidence: ui/webapp/base/FloorPlan.js and BuildingOccupancy.controller.js.
- Action: mark line 229 as replaced.

### N8. The `jobs` service does no reminders and no backup (reminders intended: docs/DESIGN.md:224; backup unexplained)
- Place: docs/DESIGN.md:55. Evidence: server/src/jobs.js:7-12 has sessions, offers and contracts only; backup is its own service (compose.yml:69-84).
- Action: correct line 55.

### N9. Occupancy is also read outside `occupancy.js` (unexplained)
- Place: CLAUDE.md:26 "Read occupancy with `services/occupancy.js`"; docs/DESIGN.md:220 "one query". Evidence: `spaceStatusToday` queries `space_allocation` itself (server/src/masterdata/resources.js:67), and the report on spaces reuses that field (server/src/reports/sources.js:122). site.test.js:67-69 checks that the vacant counts agree.
- Action: name the exception, or share the SQL.

### N10. "Today" as signing date comes from the browser (unexplained)
- Place: docs/DESIGN.md:294, with :202 "`TIME_ZONE` ... decides what 'today' is". Evidence: `isoDate.format(new Date())` (Contract.controller.js:108, ContractChange.controller.js:199); the server refuses dates after its own `current_date` (S/contract.js:128). With `TIME_ZONE` at its default UTC, a user in Manila early in the morning is offered a date the server rejects.
- Action: take today from the server.

### N11. Permits: `closed` status and Excel upload are not described (missing)
- Place: docs/DESIGN.md:224 and :188. Evidence: `isClosed` gives status `closed` and ends reminders (server/src/masterdata/resources.js:70, 323; site.test.js:167-169); permits have `upload: true` (resources.js:314).
- Action: add both.

### N12. The day an amendment may start is limited (missing)
- Place: docs/DESIGN.md:235 "starts on a chosen day". Evidence: not before the start of the current version (S/contractChange.js:114). A version becomes current when activated, even if its first day is months away (:313-315), so an earlier amendment is then impossible.
- Action: state the limit.

### N13. A submitted or approved change is still recalculated (missing)
- Place: docs/DESIGN.md:199 and CLAUDE.md:35 fix the schedule of submitted offer revisions; :234-239 say nothing about changes. Evidence: `submitChange` stores no schedule (S/contractChange.js:226-251); viewing and activation calculate again (:72-73, :300). A tax rate changed after approval therefore alters lines from the first day of the change.
- Action: say so, as :211 does for new contracts.

## Checked and confirmed

Offers and revisions
- Several drafts may target a space; only final approval reserves (DESIGN:108): S/offer.js:283-284; contracts.test.js:88, 94.
- Edits need a draft; a submitted offer needs a new revision, old ones stay readable (DESIGN:107, 199): S/offer.js:184, 238-254; offers.test.js:167-181.
- Tenant and contract type fixed after first submission (DESIGN:199): S/offer.js:189-190; offers.test.js:179-180.
- Submitting stores the schedule (DESIGN:199): S/offer.js:228, 76; offers.test.js:153-168.
- Reservation ends on revision, withdrawal and expiry; accepted offers do not expire (DESIGN:210): S/offer.js:245, 261, 311, 319; contracts.test.js:178-200.
- Hourly expiry job (DESIGN:210): server/src/jobs.js:10.

Approval
- Steps by role, in order, with optional minimum on rent over the term (DESIGN:107, 208): S/approval.js:31-39; contracts.test.js:79-95.
- Steps copied at submission (DESIGN:107, 208): S/approval.js:49; contracts.test.js:130-136.
- Refused without a step or another holder of the role (DESIGN:209): S/approval.js:40, 47; contracts.test.js:114-127 (limit: M3).
- Nobody who ever submitted the offer or change may approve it (DESIGN:107, 274): S/approval.js:24-30; contracts.test.js:66-76, contractChanges.test.js:262-269.
- One person, one step (DESIGN:209): S/approval.js:29-30; contracts.test.js:89-91.
- Return and reject need a reason (DESIGN:209): S/offer.js:274, S/contractChange.js:256; contracts.test.js:99-100.
- Someone who wrote but did not submit an offer may approve it, as the open decision says (DESIGN:275, CLAUDE:14): S/approval.js:24-30 looks at submissions only.
- Approver roles must see offers and contracts without limits, checked from both sides (DESIGN:284): S/roleRules.js:113-120, 147-157; resources.js:666.
- Decisions only in approval.js (CLAUDE:25): callers S/offer.js:283, S/contractChange.js:261.

Reservation and occupancy
- Exclusion constraint against overlaps (DESIGN:90, 210): server/drizzle/0007_approval_contract_rules.sql:2-3; contracts.test.js:165-170.
- Simultaneous approvals wait, one fails with a clear message (DESIGN:108, 210): S/allocation.js:31-41; contracts.test.js:149-163.
- Vacant is calculated (DESIGN:90): S/occupancy.js:37.
- Only allocation.js writes rows of offers and contracts (CLAUDE:26): search for insert, update and delete on `spaceAllocation`; the only other write is an `unavailable` sample row (S/sampleData.js:275).
- Reserved starts with the lease; free until is shown (DESIGN:221): site.test.js:44-54.
- Out of use has dates and a reason, blocks approval; held rows cannot be edited by hand (DESIGN:222): resources.js:288-307; site.test.js:105-147.
- Blocked spaces count only while held (DESIGN:220): S/occupancy.js:60; site.test.js:72-85.
- A vacant space leads to an offer with the space and its asking rent filled in (DESIGN:223): Vacancy.controller.js:18-21, ui/webapp/base/TermsEditor.js:185-197.

Contracts
- Conversion only from accepted, with a copy of the terms, spaces stay reserved (DESIGN:89, 109): S/contract.js:102-121; contracts.test.js:211-229.
- Drafts can only be activated or cancelled (DESIGN:211): S/contract.js:138, 161; no route edits a contract's own terms (server/src/routes/contracts.js).
- Activation needs a date and a signed copy, leases the spaces and stores the schedule with that day's tax rates, in one transaction (DESIGN:109, 211): S/contract.js:135-153; contracts.test.js:231-256.
- Contracts close after their last day (DESIGN:233): S/contract.js:171-187, jobs.js:11; contractChanges.test.js:364-376.

Changes
- One change at a time, cancellable until in force (DESIGN:234): S/contractChange.js:133, 273-287; index `lease_contract_version_open_key`; contractChanges.test.js:140-170.
- Dates of renewal and early termination; expired contracts can be renewed; spaces fixed on termination (DESIGN:235): S/contractChange.js:117-126, 132, 165; contractChanges.test.js:289-349.
- Only differing lines replaced; refused when one is posted, until reversed (DESIGN:110, 237): S/contractChange.js:302-305; contractChanges.test.js:76-112, 187-231.
- Approval amount is the higher rent (DESIGN:239): S/contractChange.js:244; contractChanges.test.js:242-243.
- Returned changes are edited and submitted again with the same version number (DESIGN:239): S/contractChange.js:25, 230; contractChanges.test.js:249-254.
- Approval reserves added spaces and days; activation leases them and frees removed ones (DESIGN:240): S/allocation.js:78-104; contractChanges.test.js:114-126, 298-301.
- Schedule lines are planned or posted, and a reversal plans them again (DESIGN:103, CLAUDE:36): S/posting.js:183, 209; constraint in server/drizzle/0010_posting_erp.sql:168.

Permits, reminders and home
- Status calculated from the type's reminder days; no end date never expires (DESIGN:224): resources.js:69-74; site.test.js:157-163.
- Renewal replaces the old permit, which stays readable (DESIGN:224): resources.js:322-326; site.test.js:172-181.
- Reminders are cards and menu numbers (DESIGN:225): S/home.js:65-92, App.controller.js `showReminders`.
- Home: 30 days of amounts from stored schedules with tax, less withholding; 180 days of leases; parts follow rights (DESIGN:226): S/home.js:12-13, 37-83; site.test.js:244-281.
- Permits use the building permissions (DESIGN:228): resources.js:312.

## Not checked

- No tests, application or database were run; findings come from reading, so M2, M3 and N3 are traced, not reproduced.
- Calculation: schedule, escalation, proration, advance rent, and "conditions that are over cannot be edited" (DESIGN:113-118, 236, 238).
- Posting, exports, ERP interface, reports, and sign-in, beyond the schedule status.
- Wording and layout of printouts; colors, layouts and accessibility.
- Screen tests in ui/webapp/test, the guides, INSTALL.md, README.md, backup and restore.
- `.env` files and docs/*.xlsx, as instructed.
- Access rules in general; only who may approve was followed.
