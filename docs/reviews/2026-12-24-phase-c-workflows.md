# Phase C, approval workflows: goldfish review, 24 December 2026

Read: the design (part 3), `CLAUDE.md`, the code of the workflows on the server and the screens. One reviewer who had seen neither the work nor its history. Confirmed 11, dropped 0. The reviewer read the code; each finding on the server was then repeated with a test that failed before the correction.

## Corrected

- **[Major] A step moved past a mandatory one was thrown away.** The screen said "Saved", but the draft kept the standard workflow. Mandatory steps now always count as the ones that stayed, and whether a plan is kept is decided by comparing the plans themselves (`rules/workflow.js`: `isStandard`, `isSamePlan`).
- **[Major] "Try it" lost the amount** when the draft had changes that were not saved, and the history disappeared after every save.
- **[Major] Giving a step to someone else could leave another step without anyone.** Whoever gives a step away cannot decide in this approval, and the new person may have been the only one for a later step. This is refused now, and the message names the step.
- **[Major] Names of people from other company codes** could be read with direct requests, by someone who manages the workflows of one company code. Only people who can decide there are accepted now.
- **[Major] Two drafts for the same use** were possible by changing what a draft is for. Checked again now.
- **[Nit]** "Change" is hidden while a plan is outdated; exchanging two people with the same name is kept; "Update" no longer names whoever pressed it as the one who changed the workflow; "added" means the same in the text and on the step; the list of roles follows what the workflow is for; the history names the contract type.

## Found by our own tests before the review

- The history showed the amounts of steps to people who may not see rents. Hidden now (`hideHistory`).

## Checked and fine

Which workflow applies; mandatory steps against direct requests; nobody approves what they submitted or whose workflow they changed; decisions at the same moment; limited roles; amounts in plans and in the inbox; new company codes; the use of the designer with the keyboard; texts.

## Not checked

The migration on real data; a screen reader; touch; the speed of the list of people with many users.
