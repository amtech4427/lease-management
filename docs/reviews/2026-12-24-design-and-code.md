# Design against code: goldfish review, 24 December 2026

Read: `docs/DESIGN.md`, `CLAUDE.md` and the code. Goldfish: four auditors (money, process, posting and ERP, access). They found 1 Blocker, 19 Major and 37 Nits, some of them twice. The Blocker and all Majors were checked again at the cited places: confirmed 20, dropped 0. The Blocker was reproduced with the real calculation; the others were confirmed by reading. Nits were not checked again.

Full reports with every place in the code: `2026-12-24-details/`.

## Errors in the program: all fixed on 24 December 2026

The numbers are those of the detailed reports. Each fix has a test that failed before it.

1. A contract change can no longer alter months before its start date: such last days are refused.
2. Amounts are posted to the spaces in force on the first day of their period; advance rent leaves the account it was billed to.
3. The reversal of a journal that waits for the ERP's answer is held back.
4. Only a signed copy uploaded after the approval puts a contract change into force.
5. Posting compares every line with the simulation, not only the total.
6. Submission needs a different person for each approval step. Someone needed for a later step is told so.
7. A repeated answer of the ERP is accepted, also after the journal was sent again or reversed.
8. A later start date no longer keeps back the reversal of a journal the ERP has.
9. Without an ERP, Excel files have no ERP columns.
10. The API library describes `updatedAt`, and it may be sent back.
11. A draft change says at once which posted lines are in its way.
12. The role check no longer asks for "show setup" when a role changes buildings.
13. `access.test.js` uses a real document and export, and accepts only a refusal.

**Second review of the fixes, by two new goldfish:** 6 more Major gaps and 6 Nits; 11 fixed, 1 kept as it is.

- Fixed in contract changes: renewing a lease that ends within a billing period changed its last line; advance rent already used could move after a replaced version or with two rents billed on one day; after an early end that gave advance rent back, the contract could not be changed; a condition that is over could be taken for a running one like it.
- Fixed in posting and exports: a change of spaces now also counts posted lines whose amounts stay the same; an export whose rejected journal went out again cannot be cancelled; the export page says when only held-back reversals are left; examples in the API library are complete again.
- Kept: a journal the ERP rejected still goes out again when the start date is moved past it.
- Check after the fixes: about 16,000 random changes in chains of up to four versions, with no line before a change altered.

## Needs the owner's decision

14. **[Major] May an accepted offer still be withdrawn?** The design says its reservation stays; the program allows withdrawal and frees the space, and a test expects that. (process M1)
15. **[Major] Do new tax rates and payment terms apply to unchanged charges after a contract change?** Today they do, and they can still move between approval and signing. (money 4)
16. **[Major] Should the current term be changeable after a renewal was signed early?** Today it is not. (money 6)
17. **[Major] May an Excel upload overwrite what someone changed after the file was downloaded?** Today it does, without a warning. (access M1)

## Design document to correct

18. **[Major]** "Months of rent" is missing as a way to calculate deposits and advance rent. (money 7)
19. **[Major]** The interface reads and saves finance data and partners, not buildings or spaces; company codes are read only. (posting 5)
20. **[Nit]** Outdated lines: layouts never used (wizard, flexible columns, message popover), names of rule files, "fixed list" of document types, backup and reminders as jobs, status diagrams.

## Checked and fine

The worked example, proration, rounding, rent-free months, increases, deposit and advance rent; reservation and occupancy without overlaps; who may approve; posting each item once; balanced journals; no way found to another company code's records.

## Not checked

Running the app; restoring a backup; image builds; wording of the printed documents; `.env.example`; Philippine tax rules (an adviser's task).
