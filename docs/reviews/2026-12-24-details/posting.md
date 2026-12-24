# Review: posting, exports, ERP interface and reports against the code

Static reading only; no test was run. Paths are relative to `C:/Users/dreig/OneDrive/Projects/lease-management`.
Counts: 0 Blocker, 7 Major, 6 Nit. All are "unexplained" unless marked otherwise.

## Major

### 1. The ERP can be told about a reversal of a journal it never took (unexplained)
- **Place:** docs/DESIGN.md:259 "No ERP is told about what it never received."
- **Evidence:** the rule holds only while the original is `open` or `rejected`. If it is `sent` and unanswered, its reversal stays `open` (server/src/services/erpSetting.js:37-42).
  `toExport` then takes every `open` journal without looking at the original's status (server/src/services/export.js:70-77).
  Sequence: J1 is sent in export A. J1 is reversed by R1. Export B sends R1 with `reversesDocumentNo` empty. The ERP rejects J1, or export A is cancelled.
  Now R1 is `sent`, so the pair is not settled (erpSetting.js:39 needs both to be open or rejected). J1 is open or rejected again and goes into export C, although it is reversed.
  Cancelling checks only the journals of its own export (export.js:205-206).
  This also contradicts server/src/routes/v1/openapi.js:83: a rejected journal "goes into the next export unless it is reversed first".
  Tests cover a reversal after rejection and after acceptance only (server/test/posting.test.js:232-244, server/test/erpApi.test.js:150-154).
- **Action:** hold a reversal back from exports while its original is `sent`, with a test for reject and for cancel.

### 2. Posting does not stop when accounts or dates differ from the simulation (unexplained)
- **Place:** docs/DESIGN.md:255 "posting repeats the calculation and stops if the result differs from what the user saw."
- **Evidence:** only the number of journals and the total are compared (server/src/services/posting.js:176; the request carries nothing else, server/src/routes/posting.js:19).
  The user is also shown totals by account (posting.js:140). If someone changes an account assignment, a partner's receivable account or a building's cost center in between, count and total stay equal, and the run posts to accounts the user never saw.
  The test sends only a wrong total (server/test/posting.test.js:73-76).
- **Action:** compare a fingerprint of all journal lines from the preview, or limit the sentence to "number of journals and total".

### 3. Repeating a rejection can fail with 400 (unexplained)
- **Place:** docs/DESIGN.md:262 "Repeating a call changes nothing"; CLAUDE.md:38 "make every call safe to repeat"; also server/src/routes/v1/openapi.js:66 and server/src/services/export.js:156.
- **Evidence:** no data changes, but the repeated call is refused in two cases:
  - The rejected journal had been reversed. The first answer turns it into `not_needed` in the same transaction (export.js:148, erpSetting.js:37-39). The identical repeat matches neither status nor the skip in export.js:172, and gets "was reversed after it was rejected" (export.js:174).
  - The rejected journal has gone into a later export. The lookup is by current export (export.js:164), so the repeat gets "is not in this export" (export.js:171).
  All answers of a call are saved or none (export.js:181), so one such journal makes the whole repeated call fail.
  The test named "repeating an answer changes nothing" repeats an acceptance only (server/test/erpApi.test.js:140).
- **Action:** treat an answer identical to the stored one as done in both cases, and test repeated rejections.

### 4. The API library does differ from the interface (unexplained)
- **Place:** docs/DESIGN.md:299 "so it cannot differ from the interface"; CLAUDE.md:38 "Keep `openapi.js` in step".
- **Evidence:** the library is built from `openapi.json`, but that description is partly written by hand, apart from the route schemas (server/src/routes/v1/openapi.js:33-43 and 68-87 against server/src/routes/v1/index.js:24-36).
  Differences today:
  - Reading master data returns `updatedAt` (server/src/services/erpData.js:42); the described record has only the definition's fields (openapi.js:9-18).
  - Sending that record back is refused: `updatedAt` "does not exist" (erpData.js:53-54). The library does not say so.
  - Length limits of `journal`, `documentNo` and `message` (index.js:32) are not described (openapi.js:84).
  The test checks two paths, one schema and the references, not agreement with the routes (server/test/erpApi.test.js:157-164).
- **Action:** describe `updatedAt` as read-only and ignore it on PUT, add the limits, and test real answers against the schema. Until then soften "cannot differ".

### 5. "Master data" through the API covers finance and partners only (missing)
- **Place:** docs/DESIGN.md:131 "create/update master data" and :262 "reads and saves master data by code". docs/DESIGN.md:162 counts buildings, floors and spaces as master data.
- **Evidence:** the list is fixed at 11 resources, without buildings, floors, spaces, asking rents or tax rates (server/src/services/erpData.js:11-14). Any other name gets 404 (erpData.js:21-24).
  Company codes can be read but not written (erpData.js:15-16; tested in server/test/erpApi.test.js:107). A code comment gives the reason for company codes; neither document records a limit.
- **Action:** name the covered lists in the design, and say company codes are read-only.

### 6. Without an ERP, Excel files still show ERP codes and status (unexplained)
- **Place:** docs/DESIGN.md:298 "exports, ERP codes and ERP status are hidden".
- **Evidence:** the screens filter on the `erp` mark (server/src/masterdata/engine.js:447-453). Excel downloads and upload templates take every field and never look at it (server/src/masterdata/excel.js:32); a search for `erp` in that file finds nothing, and the route passes no setting (server/src/routes/masterData.js:57-66).
  So files for GL accounts, tax codes, cost centers, company codes and journals carry these columns.
  The test checks the screen description only (server/test/configuration.test.js:118-131).
- **Action:** pass the setting to `fileColumns` and leave out fields marked `erp`.

### 7. Moving the start date later can keep a needed reversal from the ERP (unexplained)
- **Place:** docs/DESIGN.md:298 "the date from which journals are sent. Earlier journals stay here."
- **Evidence:** every `open` journal dated before the start date becomes `not_needed`, with no exception for the reversal of a journal the ERP has accepted (server/src/services/erpSetting.js:34-36). Nothing stops an administrator from moving the date later (erpSetting.js:58-77).
  An accepted journal reversed with a posting date before the new start then stays in the ERP's books without its reversal. Moving the date back repairs it (erpSetting.js:74-75).
  The test only sets a first date and then clears it (server/test/configuration.test.js:147-164).
- **Action:** exempt reversals whose original is `sent` or `accepted`, or refuse a later date while such reversals are open.

## Nit

### 8. A program has one role for one company code or all, not "a role per company code" (unexplained)
- **Place:** docs/DESIGN.md:262.
- **Evidence:** one `role_id` and one optional `company_code_id` (server/src/db/schema/control.js:67-79). A program for two of three company codes needs a role limited to them, or two records.
- **Action:** write "one role, for one company code or all".

### 9. "Due" items are selected by billing date (unexplained)
- **Place:** docs/DESIGN.md:128 "selects due items" and :255 "bills the due lines".
- **Evidence:** the filter is `billingDate between` (server/src/services/posting.js:77). The due date is a different field (DESIGN.md:196), and future months can be posted (server/test/posting.test.js:137).
- **Action:** write "items billed in the period".

### 10. No wizard for posting runs (unexplained)
- **Place:** docs/DESIGN.md:147 lists `sap.m.Wizard` for posting runs.
- **Evidence:** a search for "Wizard" in the XML, JS and manifest under `ui/webapp` finds nothing. The run is one page with Simulate, then Post (ui/webapp/controller/PostingRun.controller.js:26-48). DESIGN.md:200 records the change for offers only.
- **Action:** record it for posting runs too, or drop the row.

### 11. Existing exports are not guarded when the ERP is off (unexplained)
- **Place:** CLAUDE.md:32: everything that only makes sense with one calls `needsErp`, is marked, or checks `session>/hasErp`.
- **Evidence:** `needsErp` is called in preview and create only (server/src/services/export.js:82, 92). Reading, downloading, answering and cancelling do not call it (export.js:120, 159, 189, 202, 231). The export link on a journal does not check `hasErp` (ui/webapp/view/Journal.view.xml:42), unlike the status above it (line 32).
  Effect is small: the ERP cannot be switched off while an export waits.
- **Action:** hide the link, and state that old exports stay readable or guard them.

### 12. File list names rules that do not exist (unexplained)
- **Place:** docs/DESIGN.md:319 `rules/{schedule,escalation,proration,tax,journal}.js` "with tests alongside".
- **Evidence:** `server/src/rules/` holds contractTerms, dates, journal, schedule and template. The tests are in `server/test/rules/`.
- **Action:** correct the line.

### 13. "Code mapping" is still stated as the decision (intended)
- **Place:** docs/DESIGN.md:13 "with code mapping" and :250 "mapping".
- **Evidence:** the codes are fields on the records (server/src/masterdata/resources.js:45, 434, 627). The change is recorded in DESIGN.md:260 and CLAUDE.md:37.
- **Action:** add "see Notes on Phase 7" to line 13.

## Checked and confirmed

Posting and journals
- Simulates first and saves nothing: DESIGN.md:128; server/src/services/posting.js:129-142; server/test/posting.test.js:37-46
- Each item posts once, also with runs at the same moment: DESIGN.md:128; posting.js:170-184; posting.test.js:48-71
- One journal per contract and billing date within a run: DESIGN.md:255; server/src/rules/journal.js:81-83; server/test/rules/journal.test.js:71-74
- Receivable, income and output tax lines: DESIGN.md:129; journal.js:55-79; journal.test.js:32-40
- Accounts by chart, condition type, optional space type and tax code: DESIGN.md:256; posting.js:90-105. Missing or blocked accounts stop the run and are listed: posting.js:117-124, 173; posting.test.js:89-101. Links: ui/webapp/base/FinancePage.js:104-113
- Deposits and advances only on liabilities; an advance is released against the month: DESIGN.md:256; server/src/masterdata/resources.js:92, 101-103; journal.test.js:42-53
- Withholding is information, never a line: DESIGN.md:257; journal.js:57
- The database refuses unbalanced or changed journals: DESIGN.md:258; server/drizzle/0011_posting_rules.sql:2-38; posting.test.js:105-113
- `posted` exactly when there is a `journalEntryId`: CLAUDE.md:36; server/src/db/schema/leasing.js:188
- A reversal plans items again, has its own date, happens once and cannot be reversed: DESIGN.md:258; posting.js:195-236; posting.test.js:115-134
- Reversing a journal that was not exported marks both as not needed: DESIGN.md:259; erpSetting.js:37-39; posting.test.js:120-122
- A contract change into posted periods is refused: DESIGN.md:110; server/src/services/contractChange.js:302
- Billing statement per journal, saved when first opened: DESIGN.md:263; server/src/services/letter.js:133-163; posting.test.js:136-149

Exports and ERP codes
- CSV and Excel with ERP codes; a missing code blocks: DESIGN.md:130, 260; export.js:37-66, 96, 231-243; posting.test.js:190-219
- A company code can state that the ERP uses the same codes: DESIGN.md:260; export.js:49-58
- Content is stored and served as sent: DESIGN.md:261; export.js:99, 231-234, 246-252 (read in the code; no test changes a code after an export)
- Accept, reject or cancel; rejected and cancelled journals go again: DESIGN.md:261; export.js:75, 189-213; posting.test.js:221-245
- `not_needed` is set only in `settleUnsent`: CLAUDE.md:32; search for `not_needed` in `server/src`
- Schedule, journal and export agree: DESIGN.md:334; server/test/walkthrough.test.js (posting and ERP parts); posting.test.js:247-252

Interface `/api/v1`
- Tokens are hashed, shown once, revocable, and open only this interface: DESIGN.md:131, 262; server/src/services/apiClient.js:14-42; server/src/app.js:74-78; server/test/erpApi.test.js:29-58
- Master data by code, repeated without duplicates: DESIGN.md:131, 262; erpData.js:50-84; erpApi.test.js:64-98
- Fetching exports, answering with document number or error, repeating an acceptance: DESIGN.md:131; server/src/routes/v1/index.js:25-36; erpApi.test.js:120-155
- A repeated export call answers `nothing_to_export` when nothing new is waiting: export.js:94; erpApi.test.js:126

With or without an ERP
- New installations start without; those with exports or access records stay connected: DESIGN.md:298; server/drizzle/0015_document_types_erp.sql:42; configuration.test.js:118-121
- `/api/v1` refuses calls when off, its description stays open: DESIGN.md:298; app.js:73-77; configuration.test.js:175-183
- Administrators only; cannot be switched off while an export waits: DESIGN.md:298; erpSetting.js:45, 68-70; configuration.test.js:143-144, 166-170

Reports
- Every query goes through `visibleRows`: CLAUDE.md:39; server/src/reports/run.js:13, 71, 146; server/test/reports.test.js:149-157
- Currencies are never added up: DESIGN.md:269; run.js:37; reports.test.js:87-98
- Six sources: DESIGN.md:269; server/src/reports/access.js:2-4. Seven standard reports: DESIGN.md:270; server/drizzle/0013_standard_reports.sql:12-25; reports.test.js:136-144
- Open to everyone who may read a source, private until shared; `report.manage` for those of others: DESIGN.md:268, 270, 297; server/src/services/report.js:18-27, 58-92; reports.test.js:159-199
- Excel gives the same figures: DESIGN.md:268; reports.test.js:202-216

## Not checked
- Nothing was run: no tests, server, database or browser. Findings 1, 2, 3 and 7 come from tracing the code, not from reproducing them.
- Behavior against a real ERP, and whether the CSV or Excel file loads into one.
- How the pages look; drag and drop and keyboard use in the report builder; the journal lines on the printed statement.
- The schedule calculation behind the amounts, and the tax rules.
- Upgrading an existing installation through migrations 0010 to 0015 (only parts of the SQL were read).
- Speed and limits with large runs, exports or reports.
- Claims outside this scope: offers, approvals, occupancy, permits, design, Docker, releases.
- `.env` files and `docs/*.xlsx` (excluded by the task); `docs/guides/`; `docs/INSTALL.md` beyond a keyword search.
