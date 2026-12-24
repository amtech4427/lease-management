# Access, files, templates, history, backup and releases: documents against code

Counts: 0 Blocker, 3 Major, 13 Nit (3 of the Nits are intended differences where an older line was left standing).
Method: reading only. No test, build, backup or restore was run.
Paths are relative to `C:/Users/dreig/OneDrive/Projects/lease-management`.

## Major

### M1. Excel upload and deletion change records without checking `version` (unexplained)
- **Place:** CLAUDE.md:46, "Changes to business records go in a transaction, check `version`, and call `recordChange`."
- **Evidence:** `server/src/masterdata/engine.js:385` compares versions only when one was sent. The upload calls `updateIn` without one (`server/src/masterdata/excel.js:279-280`), and the downloaded file has no version column (`excel.js:32-35`). `removeIn` (`engine.js:411-420`) takes no version, and `DELETE /api/data/:resource/:id` cannot send one (`server/src/routes/masterData.js:44`). `/api/v1` also saves without one (`server/src/services/erpData.js:82-83`).
- **Effect:** someone downloads a list, a colleague edits a record, the old file is uploaded: the colleague's edit is overwritten without a message. The history shows it only afterwards. DESIGN.md:188 describes the upload without mentioning this.
- **Tests:** `server/test/excel.test.js:171-180` uploads an unchanged download; no test there uploads a stale file.
- **Action:** decide whether an upload may overwrite newer changes. Then either put a version in the file and check it, or state the exceptions (upload, deletion, ERP) in CLAUDE.md:46.

### M2. The consistency check demands a right that changing buildings does not need (unexplained)
- **Place:** DESIGN.md:283, errors block "activities without what they need".
- **Evidence:** `server/src/services/roleRules.js:17` makes `building.write` without `setup.read` an error, because it "needs types to choose". The types a building, space, measurement or permit uses are read with `building.read`: permit types (`server/src/masterdata/resources.js:742`), space types (`:751`), measurement types (`:759`). Types of uploaded files are listed without any setup right (`server/src/services/documentTypes.js:12-13`, called at `document.js:93`).
- **Effect:** a workable role for site staff cannot be saved unless it also gets `setup.read`, which shows contract types, condition types, templates, document types and approval steps (`resources.js:658, 673, 693, 709, 728`).
- **Tests:** `server/test/roles.test.js:62` expects an error on the activity `building`; it does not show that the right is needed.
- **Action:** remove the rule, or record the real reason for it.

### M3. The access test covers less than the design says (unexplained)
- **Place:** DESIGN.md:274, "`access.test.js` now calls every address of the interface as someone who only reads and as someone without a role."
- **Evidence in `server/test/access.test.js`:**
  - The reader is sent only to changing addresses, without `/api/v1`, seven listed addresses and `POST /api/reports` (`:27`, `:45`).
  - The person without a role is sent only to `GET` addresses, without `/api/v1`, `/api/me`, `/api/views` and `/api/reports/values` (`:70`), plus lists per record type (`:57-64`).
  - For addresses with `documentId` or `exports/:id`, a 404 also passes (`:49`). A missing permission check on removing a document or on answering or cancelling an export would therefore not be noticed.
  - Only the test for a stranger calls every non-public address, and expects 401 (`:22`). CLAUDE.md:41, "calls every route", is true in that sense only.
- **Action:** correct the sentence, and give the test a real document and a real export so that 404 need not pass.

## Nit

### N1. The template preview is laid out, not calculated, by the code that prints (unexplained)
- **Place:** DESIGN.md:296, "made-up data, calculated by the same code that prints the real one".
- **Evidence:** the layout is shared (`server/src/services/template.js:65`), but the amounts are typed in: the totals (`template.js:38`) and the statement amounts (`:49`). Real statements add them up (`server/src/services/letter.js:145-153`). The example is a three-year lease with only three months of rent in its schedule (`template.js:23-26, 32`), so the table's total does not match "total rent".
- **Action:** write "laid out by the same code".

### N2. Backups are not made by `jobs`, and not at night (unexplained)
- **Place:** DESIGN.md:55 (`jobs` includes backup) and DESIGN.md:213 ("nightly backup").
- **Evidence:** `server/src/jobs.js:8-12` has three jobs: sessions, offers, contracts. Backup is a service of its own (`compose.yml:70-84`). It runs when the container starts and every 24 hours after that (`docker/backup.sh:62-65`), so a stack started at noon backs up at noon.
- **Action:** name the `backup` service and say "daily, from the time it was started".

### N3. An upgrade does not pull (unexplained)
- **Place:** DESIGN.md:59, "Upgrade = back up, pull, migrate, restart. Images can also be delivered as a file".
- **Evidence:** a release sets `pull_policy: never` (`scripts/release.mjs:35-37`), and `docs/INSTALL.md`, "Upgrade", loads images from the folder. The file is the only way, not an extra one.
- **Action:** replace "pull" with "load the images".

### N4. Permits can be uploaded too (missing in the documents)
- **Place:** DESIGN.md:168 and DESIGN.md:188 list what Excel upload works for; permits are in neither.
- **Evidence:** `server/src/masterdata/resources.js:314`, `upload: true`.
- **Action:** add permits to DESIGN.md:188.

### N5. One kind of document of an active contract can be deleted (unexplained)
- **Place:** DESIGN.md:213, "Documents of an active contract cannot be deleted."
- **Evidence:** the signed copy of a change that is not in force yet can be removed (`server/src/services/contract.js:98-99, 221`), and `server/test/contractChanges.test.js:383-385` asserts this.
- **Action:** add the exception.

### N6. After a restore, documents are copied when the database has already been replaced (unexplained)
- **Place:** DESIGN.md:288, the new database replaces the current one "only when it worked".
- **Evidence:** true for the database (`docker/backup.sh:43-48`). The files follow afterwards (`:49-53`). If that copy fails, for example on a full disk, the script stops under `set -e` with the old database gone and no message of its own. If `/backups/files` is missing, the step is skipped and the script still prints "Restored" (`:49, 54`).
- **Action:** copy the files before the swap, and report missing files.

### N7. `access.js` is not the single permission check (unexplained)
- **Place:** DESIGN.md:321, "the single permission check used by every route"; CLAUDE.md:20, "every service takes `access`".
- **Evidence:** who may decide an approval step is read from `user_role` directly (`server/src/services/approval.js:22-23, 74-78`), beside the `access` check on seeing the record. Saved views take a user id (`server/src/services/savedView.js:9-11`). The comment in `server/src/auth/access.js:9` ("nothing else decides access") makes the same claim. I found no leak from this.
- **Action:** name approvals and personal views as exceptions.

### N8. A role can be limited while requests still wait for it (missing)
- **Place:** DESIGN.md:283 (approving with limits is an error) and DESIGN.md:208 (later setup changes do not affect a submitted offer).
- **Evidence:** the check looks only at current steps, `approval_step` (`server/src/services/roleRules.js:113`), not at the copies in `approval_request_step`. After the step is deleted, the role can lose `offer.read` or be limited, and its holders then get 404 on the waiting offer (`server/src/services/offer.js:40-43`, used at `:278`). `server/test/contracts.test.js:130` is about changed steps, not a changed role. The offer can still be revised or withdrawn.
- **Action:** let the check include open requests.

### N9. The design's list of checks is incomplete (missing in the documents)
- **Place:** DESIGN.md:283.
- **Evidence in `server/src/services/roleRules.js`, not in the list:** errors for no activity (`:55`), no `company.read` (`:61`), entries that no longer exist (`:69`), and managing users with limited company codes (`:101`). Warnings for contracts without seeing offers (`:62`), chosen buildings without a chosen space (`:93`), and shared entries a limited role cannot change (`:103-104`).
- **Action:** say that the list gives examples, or complete it.

### N10. The proposed signing date is the browser's today (unexplained)
- **Place:** DESIGN.md:294 ("proposes today") with DESIGN.md:202 (`TIME_ZONE` decides what "today" is).
- **Evidence:** `ui/webapp/controller/Contract.controller.js:108` uses `new Date()`. The server compares with `current_date` in `TIME_ZONE` (`server/src/services/contract.js:128`, `server/src/db/client.js:7`) and refuses later dates. A browser in a time zone ahead of the server can have its own proposal refused.
- **Action:** send the server's date to the screen.

### N11. "`document_type` is a fixed list" (intended: DESIGN.md:295)
- **Place:** DESIGN.md:214. **Evidence:** it is a table that administrators maintain (`server/src/masterdata/resources.js:726-738`).
- **Action:** remove or mark the old sentence.

### N12. No job sends reminders (intended: DESIGN.md:224-225)
- **Place:** DESIGN.md:55 lists reminders under `jobs`. **Evidence:** `server/src/jobs.js:7`, "Permit reminders need no job, because they are calculated."
- **Action:** correct DESIGN.md:55 together with N2.

### N13. The payment schedule has no template and is not saved (intended: DESIGN.md:212)
- **Place:** DESIGN.md:170 says all four printed documents use editable templates and are saved unchanged. **Evidence:** fixed layout and no saving in `server/src/services/letter.js:39-49, 123-130`.
- **Action:** make the exception in DESIGN.md:170.

## Checked

Confirmed by following the code, unless a finding above limits it.

**Sign-in and sessions**
- Sessions on the server, only a hash of the cookie stored: `server/src/auth/sessions.js:51-53`; asserted in `test/auth.test.js:24-29`.
- Secure, http-only, same-site cookie: `src/routes/auth.js:10`; secure by default in `src/config.js:15` and `compose.yml:51`.
- Hashed passwords: `sessions.js:16-22`. CSRF check on every changing call with a session: `src/app.js:81`; `test/auth.test.js:31-36`.
- Every sign-in opens Home: `ui/webapp/controller/Login.controller.js:31-33`. Refreshing does not go through this code.

**Roles and authorization objects**
- Five objects, chosen entries or `*`, no value means no access: `src/auth/objects.js:8-14`, `src/auth/access.js:78-89`; `test/roles.test.js:210-213`.
- A real foreign key per kind of value: `drizzle/0014_roles.sql:20-25`.
- Roles add up and never mix; an assignment's company code narrows the role: `access.js:42-52, 92-107`; `test/roles.test.js:197-216`.
- An offer or contract is covered only when all spaces of all versions are: `src/auth/scopes.js:12-19`; for offers `test/roles.test.js:173-195`.
- Check on request and at every save; errors block, warnings need a yes: `src/services/role.js:104-117, 152, 168`; `test/roles.test.js:85-95`.
- Assignments only for covered company codes, also for programs: `roleRules.js:142-144`, `resources.js:806, 829`. Approval steps only for unlimited roles that see offers and contracts: `roleRules.js:147-157`; `test/roles.test.js:97-114`.
- Limited roles cannot add buildings, spaces, contract types or permit types: `access.js:74`, `engine.js:78`; for spaces `test/roles.test.js:127-129`.
- Business partners have no object; rights in one company code are enough to edit them, and settings per company code stay separate: `resources.js:375, 427`.
- Other shared records need the right for all company codes: `engine.js:68-72`; `test/masterData.test.js:63`.
- Migration 0014 gives existing roles `*`: `drizzle/0014_roles.sql:27`.
- Company code pages need `company.write`, which only the administrator role has by default; names show elsewhere: `resources.js:618`, `engine.js:54`, `permissions.js:21-30`; `test/roles.test.js:254-260`.
- Records outside the role answer 404: `engine.js:133-139`, `offer.js:39-45`, `contract.js:23-29`. Checked again after writing: `engine.js:361, 405`, `offer.js:174, 203`, `contractChange.js:211`.
- Limits hold in occupancy, home and reports: `occupancy.js:39, 59`, `home.js:19, 47`, `reports/run.js:13, 71`; `test/roles.test.js:117-171`.
- The submitter, in any round, and earlier deciders cannot approve: `approval.js:25-30, 79`; `test/contracts.test.js:53-77, 90`.
- Program tokens stored hashed and shown once: `apiClient.js:36-40`. `/api/v1` refused without an ERP: `app.js:74-78`; `test/configuration.test.js:175-182`.

**Files and Excel**
- PDF, JPG and PNG up to 20 MB, recognized by content: `fileStore.js:25-32`, `routes/files.js:2`; `test/contracts.test.js:270-285`.
- One table and one service, each file belongs to exactly one record and follows its rights: `db/schema/contract.js:141`, `document.js:58-62, 90-125`; `test/site.test.js:216-232`.
- Files in a Docker volume and part of the backup: `compose.yml:57, 81`, `backup.sh:23`.
- Document types have places of use; the signed copy cannot be blocked or moved: `documentTypes.js:9-29`, `drizzle/0015_document_types_erp.sql:24`; `test/configuration.test.js:53-76`. No other type is named in `server/src` or in the JavaScript of `ui/webapp`.
- Excel is read only after `repack`, limited to 50 MB: `excel.js:13, 123-174`, the only use of the reader; `test/excel.test.js:182-192`.
- Every row is checked, and all are saved or none: `excel.js:283-304`; `test/excel.test.js:202-231`.
- Upload works for every type listed in DESIGN.md:188: `upload: true` in `resources.js`. Lists offer the files of their parts: `ui/webapp/controller/List.controller.js:351-356`.

**Templates**
- Plain text without HTML, values escaped: `rules/template.js:1-4`, `letter.js:279-282`; `test/configuration.test.js:92-103`.
- Notices for drafts and offers waiting for approval: `letter.js:65-66, 85`; "for approval" asserted in `test/contracts.test.js:314-329`.
- Approved letters saved when first opened: `letter.js:80-83`. A contract keeps the last printout before activation, and a reader never replaces it: `letter.js:92-98`; `test/contracts.test.js:331-347`.
- Unknown fields refused on saving and marked with the likely one: `resources.js:717-720`, `ui/webapp/model/template.js:35-48`. `{{` and Ctrl+Space open suggestions: `ui/webapp/base/TemplateEditor.js:4-9, 112-114`.

**Change log**
- Rows cannot be changed or deleted: `drizzle/0001_guards.sql:11-17`; `test/buildings.test.js:121`.
- Written in the same transaction for master data, roles, offers, contracts and changes, documents, reports, the ERP setting and tokens: `engine.js:291-307`, `role.js:137-146`, `offer.js:143`, `contract.js:46`, `document.js:42, 54`, `report.js:50-56`, `erpSetting.js:79`, `apiClient.js:31`.

**Backup, restore, releases, installation**
- An unreadable or incomplete database copy leaves the current database alone: `backup.sh:38-48`.
- Services and volumes as in DESIGN.md:55-58, except for N2 and N12: `compose.yml`. Database copies removed after `BACKUP_DAYS`: `backup.sh:25`.
- PostgreSQL 17.12 and Caddy 2.11.9 have exact versions: `compose.yml:22, 71, 87`.
- A release holds images for both processors, settings, scripts, guide and checksums, and an existing one is never overwritten: `scripts/release.mjs:23-51`. The folder `.release/lease-management-1.0.0` has these files, and its `INSTALL.md` equals `docs/INSTALL.md`.
- Migrations run before the app starts: `compose.yml:37-45, 59`.

## Not checked

- Nothing was run: no tests, no app in a browser, no installation, backup, restore, upgrade or release. I found no automated test of backup or restore (searched `server/test`, `ui/test`, `ui/webapp/test` for both words).
- `.env` and `.env.example` (not opened, as told), so whether the example matches `compose.yml`, and whether copying `.env` during an upgrade could fix an old `APP_VERSION`.
- The Excel file with test accounts, `docs/guides/`, `README.md`.
- The contents of the image files, the checksums, and whether the ARM image starts.
- Whether a released migration was edited later: nothing is committed, so there is no history to compare.
- The screen `Role` beyond its save call, and the screen tests under `ui/`.
- Calculation, posting, exports and design claims outside this assignment, except where they touch access.
