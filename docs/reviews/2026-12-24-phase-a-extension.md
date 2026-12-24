# Phase A, clients and extension: goldfish review, 24 December 2026

Read: `docs/designs/2026-12-24-clients-extension-workflow.md` (parts 1 and 2), the server and screen code of phase A. Goldfish: 2, one for server rules and access, one for screens, samples and scripts. 30 findings: 16 Major, 14 Nit, no Blocker. Dropped as wrong: 0. The server findings were mostly proven by running them on a temporary database; the screen findings were read.

## Needs your decision

Nothing.

## Corrected

Each server finding has a test in `server/test/extension.test.js`, "found by the review of phase A".

**Server, Major**
1. The history of a chart of accounts showed accounts not extended to the user's company codes.
2. A client administrator limited to some contract or permit types could extend and withdraw the others.
3. "Shared records of all company codes" also allowed creating and deleting partners, without those activities.
4. Uploading an unchanged Excel file failed on rows whose entry had been withdrawn.
5. The same for a program repeating a call.
6. One unchanged partner shared with another company code stopped a whole partner upload.
7. People who may change but not create could not upload changes.
8. New partners from an ERP could fail when any company code was blocked.
9. Offers, contract changes and documents did not hold what they newly chose against a withdrawal at the same moment.

**Server, Nit**
10. The company code filter told where else a partner is extended.
11. The offer preview gave names of entries that are not extended.
12. Uploads did not warn about possible duplicate partners. They do now, before saving.
13. A tenant's withdrawn tax code was still proposed.
14. Wrong numbers in the address gave an internal error.
15. `changedSince` missed partners newly extended to a program's company code.

**Screens, Major**
1. The search for tenants and payment terms on offers and changes ignored the company code.
2. With one company code, entries not extended to it could not be found in lists.
3. "Not extended to any" together with a company code was always empty.
4. A new offer was a dead end when the company code chosen elsewhere allows no offers.
5. Changing the company code of a new offer removed entries without asking, and kept others that are not valid there.
6. The folded filter area did not name the company code, and "Clear filters" kept it.
7. "Account not extended" linked finance users to a page they cannot open.

**Screens and samples, Nit**
8. to 15. Sample users could get all company codes when code 3000 was someone's own; reasons for skipped samples; settings of the sample tenant in 3000; company codes with another chart in the extend dialog; "For company code" not marked as required; no reason for a missing Withdraw button; rows of the previous record; unclear texts.

Seen in pictures and corrected: a gap under the filter on Home, two filters with nearly the same name, a company code filter on the list of company codes.

## Checked and fine

Migration 0016, also run on a copy of the trial system's data (2 company codes, 5 partners); locks when deleting partners; posting simulation and run; letters, Home and reports; `openapi.json`; role page; saved views; duplicate warning in forms.

## Not checked

- Speed with many records, and deadlocks under heavy parallel use.
- Screen readers and focus order in a real browser.
- An account assignment saved at the same moment its account is withdrawn. Posting would stop with a clear message, and nothing wrong is posted.
- A second review of these corrections by fresh eyes.
