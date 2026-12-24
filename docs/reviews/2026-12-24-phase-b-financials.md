# Phase B, financials by area: goldfish review, 24 December 2026

Read: part 2 of the design, the changed server code and screens. Goldfish: one auditor who had not seen the work. Confirmed 9, dropped 0 as wrong. No blocker: the auditor found no way for someone without an activity to learn an amount of its area.

## Corrected

- **[Major] `report.financial` ignored the limits of its role.** Held for one company code, it opened amounts in reports for all. Now it counts for each record, together with the activity for the area (`reports/access.js`).
- **[Major] Roles for one company code lost the history of deleted asking rents.** The history now asks once whether the role shows asking rents of this record (`masterdata/engine.js`).
- **[Major] A contract change said "The terms are still the same as before" when only hidden amounts differed.** It now shows that the conditions differ, with "Not included in your role".
- **[Major] Own roles that prepare offers without showing buildings could not be saved after the update.** Preparing a lease shows asking rents of the spaces to choose from, so the check allows this.
- **[Major] Reports with an amount broke on screen without the activity for amounts in reports.** The report and the builder now say what is missing.
- **[Nit]** Hidden increases showed as "+–%"; hidden amounts in lists, vacancy and occupancy looked empty; a report about amounts answered "not found" to its owner; the hand-over in `CLAUDE.md` was old.
- **Found while testing the corrections:** when a page could not open, its message closed again before anyone could read it, on all pages. It stays now (`BaseController.showError`).

## Checked and fine

Offers, contracts and changes; lists with sorting, search and Excel; history; printed texts and documents; Home, approvals, occupancy, filters and choices; interface for ERPs; posting; saving never writes an empty amount over a real one; the migration's rights for the standard roles.

Tests after the corrections: all 366 server tests; the screen suites amounts, reports, amend, site, roles, offers, viewer.

## Not checked

- The migration on a copy of the trial data (done together with phase C, see its report).
- `services/export.js` in detail.
- `amounts.test.js` does not call report files and previews. The auditor read that code.
