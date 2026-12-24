# Company code window: review, 24 December 2026

Read: part 1 and steps 1 to 3 of `docs/designs/2026-12-24-three-levels.md`, the whole change, and the code around it. One reader who did not write it, from the code only. 11 findings (4 Major, 7 Nit), none dropped as wrong. No way was found to see records of a company code without a right.

## Corrected

- **[Major]** The link to all returned documents opened nothing (also before this change). It is hidden now: returned offers and contracts are in two lists.
- **[Major]** The filters of a list still offered entries of company codes that were not chosen.
- **[Major]** A saved report filtered by a tenant of another company code hid that tenant but still filtered by it.
- **[Major]** Pages could be used while the question was loading, so figures or a file could cover more than was chosen afterwards.
- **[Nit]** Two windows after pressing "Create" twice; "Simulate" before the company code was known; more than 500 ticks; names for screen readers; the choice is shown on phones while the filters are folded; downloading parts of a list filtered by "Not extended to any"; texts and documents about the old filter.

Found while building, by the tests: the window stayed open when moving between two lists.

## Checked

476 server tests and 236 screen checks in 27 suites pass, including 3 new suites. The windows were looked at on a desktop and a phone screen.

## Not checked

- Reloading the browser in the middle of a transaction, by a test. The address holds the company code, and opening such an address is tested.
- More than ten company codes on screen (the search field), and speed with hundreds of them.
- Inside the clients of the public cloud after the update to 1.2.0: only its system page was opened. On the trial, the windows were checked with a user of several company codes and a user of one.
