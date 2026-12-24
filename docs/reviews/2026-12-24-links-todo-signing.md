# Links, action items, signing and PDF: goldfish review, 2026-12-24
Read: docs/designs/2026-12-24-links-todo-signing.md and the working copy C:/Users/dreig/lease-management-build. Goldfish: two critics (server; screens and PDF). They read code and ran no tests. Both found the permit and export items (first line below).

## Corrected in the working copy
The six findings of the server review were read in the code and hold.
- **[Major]** Permit and export action items listed records the person can only read. actionItems.js now asks for the write right on each record.
- **[Nit]** assignStep locks the offer or contract before the request, like a decision, against deadlocks.
- **[Nit]** Whoever decided or gave away a step no longer keeps an unread entry for another step.
- **[Nit]** Someone who can decide several steps of a stage is told once.
- **[Nit]** After "Take back" the old approval is no longer shown as valid.
- **[Nit]** Migration 0020 gives an existing type SIGNED_OFFER a code with its id, which cannot be taken.

## Corrected in the working copy, from the review of the screens and the PDF
- **[Major] Confirmed:** Approvals.controller.js:11 uses the text approvalsWaiting, which is missing from i18n.properties. Put back "approvalsWaiting=Waiting for you".
- **[Nit] Confirmed:** list links promised by the design are missing: offer code in contracts; run and export in journals (resources.js). The design was corrected; the pages have these links.
- **[Nit] Confirmed:** "Open the full list" (workItems.js, onMoreWork) kept the company code filter; it is now reset. A status filter follows with docs/designs/2026-12-24-three-levels.md.
- **[Nit] Confirmed:** links are checked by links.test.js, not at start as the design says. The sentence was corrected.
- **[Nit] Confirmed:** very large amounts (from about 1,234,567,890.00 in all four columns) run past the margin of the PDF. The font gets smaller there.
- **[Nit] Confirmed by a test:** a heading that ends a document gets a page of its own in the PDF.
- **[Nit] Reported, not yet checked:** if saving fails after choosing the file, an empty PDF may remain (print.js). It is now removed; this path was not tried in a browser.

## Checked and fine
Activation cannot bypass approval; who may decide; the signed letter belongs to the current revision; notifications are written with their event; reports and related documents show only what the user may open; file names; shared installations; Dockerfile.

## Not checked
Migration 0020 on the trial data, the deadlock in practice, saved pages of the trial, the Docker image, sample data script.
