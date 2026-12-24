# Payment schedule and contract changes: documents against code

Counts: 1 Blocker, 6 Major, 5 Nit. Read by tracing the code; nothing was run.
Paths are relative to `lease-management/`. "Rules" = `server/src/rules/`, "services" = `server/src/services/`.

## Findings

### 1. Blocker, unexplained: an amendment can remove agreed rent or charges from before its own start date
- Document: `docs/DESIGN.md:234` "A version holds the complete terms from a date on"; `:235` "an amendment starts on a chosen day".
- Evidence:
  - `rules/contractTerms.js:14-19`: the last day (`validTo`) is left out when deciding whether a condition is unchanged. `:55` and `:60` then apply the new last day to the whole condition, including days before the change. `:67` (`early`) does not report it, because the condition counts as unchanged.
  - `services/offerTerms.js:145-146` only checks that the date lies within the lease.
  - The normal screen sends this: `ui/webapp/base/TermsEditor.js:224-226` keeps the original condition when only "valid to" was edited.
- Example: lease from 1 Jan 2026, amendment from 1 Jul, parking charge given the last day 31 Mar. The planned April to June lines are replaced by nothing. The change can be put into force if another rent is still running (`services/contractChange.js:235`) and those lines are not posted (`:302`).
- Tests: `server/test/rules/contractTerms.test.js:169-174` uses a last day after the change only, and no test in `contractChanges.test.js` edits it.
- Action: on the server, refuse a last day of a continuing condition that is earlier than the day before the change, and add a test.

### 2. Major, unexplained: "Conditions that are over cannot be edited" holds on the screen only
- Document: `docs/DESIGN.md:236`.
- Evidence: the block is in `ui/webapp/view/Conditions.fragment.xml:21` and `ui/webapp/base/TermsEditor.js:259`. `saveChange` (`services/contractChange.js:196-222`) and `evaluateTerms` have no such check; `isOver` is used there only for display and for "at least one rent" (`:91`, `:235`). Because `validTo` is not compared (`rules/contractTerms.js:14-19`), a request that clears the last day of an ended condition bills the months since then as well.
- Action: enforce it in the same server check as finding 1.

### 3. Major, unexplained: after a change of spaces, unchanged amounts are still posted to the old spaces
- Document: `docs/DESIGN.md:256` (accounts by space type) and `:234`. Neither says that kept lines follow the earlier spaces.
- Evidence:
  - A fixed amount for all spaces does not depend on the area (`rules/contractTerms.js:21-22, 60`), so its future lines match and keep their old row and old condition (`:123-128`).
  - Posting takes the spaces from that condition's own terms (`services/posting.js:73, 81-86`) and uses them for the income account, cost center and profit center (`rules/journal.js:62-68`).
- Example: a fixed rent moves from an office in building A to a shop in building B. Later months still credit office income and the cost center of building A.
- Tests: the space changes in `server/test/contractChanges.test.js:114-138` check amounts and occupancy, not journals.
- Action: treat a line as different when its spaces changed, or take the spaces in force for the line's period when posting; add a posting test.

### 4. Major, missing: a change also applies new tax rates and payment terms to conditions nobody changed
- Document: `docs/DESIGN.md:236-237` says unchanged conditions run on and only lines that really differ are replaced. `:199` says later tax changes do not touch a submitted schedule, but that is about offers. `CLAUDE.md:35` says submitted revisions are never recalculated and does not mention changes.
- Evidence:
  - All lines are recalculated with the rates and payment-term days stored now (`services/offerTerms.js:156, 168-171`). Lines starting on or after the change are kept only when tax, withholding and due date are equal (`rules/contractTerms.js:102, 126-127`).
  - `server/test/rules/contractTerms.test.js:64-69` asserts this: tax goes from 120 to 150 with the same condition. So the code means it, but no record says so.
  - A submitted or approved change is not stored either. It is recalculated when opened and at activation (`services/contractChange.js:72-73, 300`), so tax and due dates can differ from what was approved.
- Action: state both rules in the Phase 6 notes, or store the schedule at submission.

### 5. Major, missing: posted periods are checked only at activation, and only for replaced lines
- Document: `docs/DESIGN.md:110` "A change reaching into posted periods is refused until those postings are reversed"; `:237` narrows this to replaced lines but does not say when.
- Evidence:
  - The only check is `services/contractChange.js:302`, in `activateChange`. Submitting (`:226-251`) and approving (`:254-271`) do not look at it, so a change can be approved and signed and then refused. `server/test/contractChanges.test.js:187-199` asserts the refusal at activation.
  - Only `schedule.replaced` is checked. An amendment that adds a charge to a month already posted, without replacing a line, is accepted.
- Action: write when and for which lines it is refused, and warn on the draft and at submission.

### 6. Major, missing: no amendment can start before the latest version in force
- Document: `docs/DESIGN.md:235` "an amendment starts on a chosen day", without a limit.
- Evidence: `services/contractChange.js:114` refuses a date before `current.effectiveFrom`. A renewal takes effect on the day after the old last day (`:121`) but becomes the current version as soon as it is activated (`:313-315`). Once a renewal is signed early, the rest of the running term cannot be amended. Only an early termination can go back (`:125-126`). `server/test/contractChanges.test.js:173-177` covers only a date before the original start.
- Action: document the limit and ask the owner whether it is wanted.

### 7. Major, missing: "months of rent" is a third calculation method
- Document: `docs/DESIGN.md:114` lists "fixed amount, or rate × area". A search for "months of rent" and "rent_months" in both documents found nothing.
- Evidence: `rent_months` in `services/offerTerms.js:27`, limited to deposits and advance rent (`:139-140`), and used by the sample data (`services/sampleData.js:203, 359`). It has rules of its own (`rules/schedule.js:119-126`): it takes all repeating rent valid on the first day, ignores rent-free months, and gives an error when no rent starts that day.
- Action: add the method and these rules to "Schedule calculation".

### 8. Nit, missing: editing a condition rounds the amount reached to four decimals
- Document: `docs/DESIGN.md:236` "the amount reached by then".
- Evidence: `rules/contractTerms.js:86` (`toFixed(4)`), while an unedited condition keeps 24 decimals (`rules/schedule.js:34`). Example: 1,000 per sqm after five increases of 5% is 1,276.2815625 and becomes 1,276.2816. For 1,000 sqm that is 0.04 more a month, even if only the billing day was edited. The test at `contractTerms.test.js:186-191` uses 1,100.0000, where nothing is lost.
- Action: mention the rounding.

### 9. Nit, missing: advance rent is not used for a month that has already begun when a lease ends early
- Document: `docs/DESIGN.md:238` "set against the new last months. What is left over is returned".
- Evidence: only rent periods starting on or after the change count (`rules/schedule.js:211`), and an early termination takes effect today or on the last day, whichever is earlier (`services/contractChange.js:126`). In `contractTerms.test.js:131-137` (change 10 May, end 30 June, three months of advance) May stays payable and two months are returned. The total is right; the split differs from the text.
- Action: add "months that have already begun are not covered".

### 10. Nit, missing: activation also uses today's payment-term days
- Document: `docs/DESIGN.md:211` names only "the tax rates known on that day".
- Evidence: `services/contract.js:142` recalculates through `services/offerTerms.js:156`, which reads the current `netDays`. Due dates can differ from the approved offer.
- Action: add payment terms to the sentence.

### 11. Nit, missing: where increases and longer billing periods are counted from
- Document: `docs/DESIGN.md:114-115`, `:196`.
- Evidence: increases count from the start of the condition, rent-free months included (`rules/schedule.js:49-62`; asserted in `schedule.test.js:105-110`). Quarters and longer periods run from the condition's first month, not calendar quarters (`rules/schedule.js:67-76`; `schedule.test.js:147-151`), so editing a condition in mid-quarter starts new quarters.
- Action: add one sentence for each.

### 12. Nit, unexplained: the list of rule files is wrong
- Document: `docs/DESIGN.md:319` names `server/src/rules/{schedule,escalation,proration,tax,journal}.js` "with tests alongside".
- Evidence: the folder holds `contractTerms.js`, `dates.js`, `journal.js`, `schedule.js`, `template.js`. Escalation, proration and tax are inside `schedule.js` (`:21, :31, :133`). Tests are in `server/test/rules/`. `contractTerms.js`, which decides what a change replaces, is not named.
- Action: correct the line.

## Checked and confirmed

Schedule
- Pure functions without database access, decimal library (DESIGN:113, CLAUDE:33): `rules/schedule.js:1-15`, `rules/contractTerms.js:1-12`.
- Preview, saving and letters share one calculation (CLAUDE:33): `services/offer.js:116, 164, 218`; `services/contract.js:54`; `services/contractChange.js:51`.
- One-time, monthly, quarterly, semiannual, annual (DESIGN:114): `rules/schedule.js:17, 158-163`; `schedule.test.js:137-151, 161`.
- In advance or arrears, on a set day (DESIGN:114): `rules/schedule.js:78-81`; `schedule.test.js:137, 153`.
- Periods are calendar months; amounts are per month (DESIGN:196): `rules/schedule.js:66-76, 162-177`.
- Due date = billing date + payment term (DESIGN:196): `rules/schedule.js:144`; `schedule.test.js:137-144`.
- Increase by percentage or amount every N months, compounding or not (DESIGN:115): `rules/schedule.js:31-63`; `schedule.test.js:97-103`.
- Agreed date of the first increase, also in offers (DESIGN:236): `rules/schedule.js:38`; `schedule.test.js:233-237`.
- Rent-free months (DESIGN:115): `rules/schedule.js:52, 59`; `schedule.test.js:105-116`.
- Actual days or 30/360 (DESIGN:116): `rules/schedule.js:21-28`; set by the contract type (`services/offerTerms.js:152`) and kept for changes (`services/contractChange.js:52`); `schedule.test.js:63-80`.
- Rounding to the currency's decimals, once per item (DESIGN:116, 196): `rules/schedule.js:101, 146-152`; `schedule.test.js:37-42` asserts zero, two and three decimals.
- Worked example (DESIGN:123): `schedule.test.js:20-29` asserts every figure.
- Rent over the term counts rent only (DESIGN:198): `rules/schedule.js:274`; approval uses it (`services/offer.js:230`).

Taxes, deposit, advance rent
- Tax rate of the billing date (DESIGN:196): `rules/schedule.js:133-151`, `services/offerTerms.js:175-178`; `schedule.test.js:44-47`.
- Withholding is worked out on rent before VAT, shown, and never a journal line (DESIGN:121, 125, 257): `rules/schedule.js:150-151`, `rules/journal.js:55-58`.
- Deposit is a liability, without tax by default (DESIGN:117): `services/leaseSetup.js:223`, `ui/webapp/base/TermsEditor.js:129-132`, `services/sampleData.js:316`; `journal.test.js:42-46`.
- Advance rent is billed and taxed at the start, then set against the first or last N months with its tax (DESIGN:118, 197): `rules/schedule.js:207-236`; `schedule.test.js:182-220`.
- Those months release the advance to income (DESIGN:118, 256): `rules/journal.js:51-79`; `journal.test.js:48-53`. Net effect of two entries: the rent credits income, and the applied line debits the advance.
- Rent posts to receivable, income and output VAT (DESIGN:129): `rules/journal.js:55-79`.

Fixed schedules
- Submitting an offer stores the schedule, and it is then read, not recalculated (DESIGN:199, CLAUDE:35): `services/offer.js:76, 228`.
- Activation stores the final schedule and leases the spaces in one transaction (DESIGN:109, 211): `services/contract.js:135-153`; `server/test/contracts.test.js:249-253` changes the tax rate afterwards.

Changes
- Amendment, renewal and early end make new versions through the same approval (DESIGN:110, 233): `services/contractChange.js:129-160, 226-271`; `contractChanges.test.js:235-270`.
- One change at a time, cancellable until in force (DESIGN:234): `services/contractChange.js:133, 273-287`.
- An amendment keeps the last day (DESIGN:235): `services/contractChange.js:115, 164`; `contractChanges.test.js:168-169`.
- A renewal starts the day after the last day, also once expired (DESIGN:235): `services/contractChange.js:121, 132`; `contractChanges.test.js:290-314`.
- An early end may lie in the past, and its spaces are fixed (DESIGN:235): `services/contractChange.js:123-126, 165`; `contractChanges.test.js:328-346`.
- An unchanged condition keeps its start and increases (DESIGN:236): `rules/contractTerms.js:51-66`; `contractTerms.test.js:56-62, 100-105`.
- Editing opens the current state (DESIGN:236): `rules/contractTerms.js:82-95`; `contractTerms.test.js:176-184`. See finding 8.
- Replaced lines stay, marked with `replaced_by_id`; only planned lines can be replaced (DESIGN:110, 237): `services/contractChange.js:302-305`; database check `server/src/db/schema/leasing.js:189`; `contractChanges.test.js:106-110`.
- The schedule is all lines of versions in force that none of them replaced (CLAUDE:34): `services/termSets.js:43-52`; `contractChanges.test.js:351-361`.
- What is left of advance rent comes back as a negative line with its tax (DESIGN:238): `rules/schedule.js:233-234`; `contractTerms.test.js:131-142`.
- Approval amount is the higher of before and after (DESIGN:239): `services/contractChange.js:244`; `contractChanges.test.js:242-243`.
- The last approval reserves added spaces and days; they are leased or freed when in force (DESIGN:240): `services/allocation.js:78-104`; `contractChanges.test.js:114-126, 299-301`.
- Posting marks a line posted with its journal; a reversal plans it again (CLAUDE:36): `services/posting.js:183, 209`; `leasing.js:188`; `posting.test.js:115-134`.
- Contracts close after the last day (DESIGN:233): `services/contract.js:171-187`, `server/src/jobs.js:12`; `contractChanges.test.js:364-375`.

## Not checked
- Nothing was run: no tests, app or database. The examples in findings 1, 3 and 8 are worked out from the code.
- `.env` files, `docs/*.xlsx`, `docs/INSTALL.md`, `docs/guides/`.
- Whether the Philippine tax rates and rules are right.
- Exports, the ERP interface, reports, roles, permits, most of the printed documents and the design system.
- Screens, beyond the code that enters and edits conditions.
