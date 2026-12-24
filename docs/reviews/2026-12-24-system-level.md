# System level: goldfish review, 24 December 2026
Read: Part 2 of `docs/designs/2026-12-24-three-levels.md` and the finished code in the working copy. Goldfish: one critic, by reading only. Confirmed 7, dropped 0. No Blocker, and no way found between teams or clients.

## Needs your decision
Nothing.

## Corrected, each with a test unless noted
- **[Major]** An interrupted "add client" could call the database of a finished client a leftover to be removed. A client that has its entry now ends the request as done.
- **[Major]** System people could change their own name inside a client, and so the name in its history, and undo a block by the client's administrator. Both are refused.
- **[Major]** When a database could not be made, its login stayed and blocked every retry. It is removed.
- **[Nit]** Users who got a role from system people were missing from the list shown when access is off.
- **[Nit]** A failed query could write a password hash to the log. Values are no longer logged.
- **[Nit]** Changing a password could overwrite a new one given at the same moment. No test: it needs two requests at one instant.
- **[Nit]** One role test used a wrong address and proved nothing.
- Command-line actions are now in the history too. No test of their own.

## Checked and fine
Sessions, CSRF and teams on every system address; the shared access condition; the restricted role; removal of password hashes from requests; copying of the old history. On the running installation: 19 checks of sign-in, company codes and separation of the two clients, and blocking and reopening a client through the service `setup`.

## Not checked
Adding a client on the page of the Docker installation (tested in the test installation only); restoring a backup of a shared installation with these tables; phone width of the system page; a second look at the corrections by fresh eyes.
