# Client level, authorizations and workflows: goldfish review, 24 December 2026

Read: `docs/designs/2026-12-24-clients-extension-workflow.md`, `CLAUDE.md` and the code. Goldfish: Newcomer (document only), Critic, Builder. The Builder also looked for needless parts, so there was no separate Simplifier. Some findings came from two of them. The central claims about today's code were checked again by reading (offers, ERP interface, approvals, roles, sessions, sample data, migration order); none of those was wrong. Nothing was run, and the other findings were not checked one by one.

## Needs your decision

These rules follow from the review. They are in the design as recommended.

1. **Whoever changes the workflow of a draft cannot approve it.** Otherwise a leasing manager could remove an optional finance check from an officer's draft and approve it alone.
2. **"Extend new records" is a setting of each ERP access.** You want extension to be explicit, but an existing ERP expects a new account to be usable at once. The administrator decides it once for each access.
3. **Unused partners become visible to administrators only** after the upgrade, unless there is only one company code. Opening them to all would contradict "own company code only".
4. **The warning about a possible duplicate** tells a user that the client may already have such a partner, but nothing else.

## Corrected in the design

- **Leaks that the first version left open:** choices for offers returned any partner by its number; addresses and tax numbers did not follow their partner; reports looked at the kind of amount but not at the single lease; minimum amounts of workflow steps showed the rent; asking rents in the choices for offers. The test for hidden amounts now includes reports, previews and unpacked Excel files.
- **Workflows:** steps keep a key across versions, so replacing a workflow does not make every draft outdated; rules for steps at the same time; company codes without steps; meaning of the amount; choosing people without access to the user list; plans locked together with the offer.
- **Extension:** tables that say which roles get which permission, also on new installations; new company codes; withdrawing accounts in use; charts, rates and account assignments; two people at once; what users will notice after the upgrade.
- **Roles:** seeing asking rents is needed to write offers and spaces; approvers must see rents and deposits already in phase B.
- **SaaS:** both sessions of a platform administrator, immediate removal, no password for linked users, one database login per client, limit of connections, neutral page before sign-in.
- **Plan:** missing files, existing tests that must change, company code 3000 on existing sample installations.

## Not checked

- The corrected version was not reviewed again. Each phase gets a review of its changes.
- Most screen controllers and the screen suites were not read for this review.
- Phase D was read more briefly than the others.
