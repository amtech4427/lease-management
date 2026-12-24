# Phase D, several clients: goldfish review, 24 December 2026

Read: the design (part 4), `CLAUDE.md`, the code of the clients on the server, scripts, containers and screens. One reviewer who had seen neither the work nor its history. Confirmed 13, dropped 0, one accepted as a limit. The findings in the program were repeated with tests that failed before the correction; those in the containers were repeated and checked with real containers.

## Corrected

- **[Blocker] A client with the code `directory`** would have changed the login of the directory, and locked everyone out. Databases of clients are now called `lease_client_<code>`, an existing database or login is never touched, and that code is reserved.
- **[Blocker] Restoring `acme` could delete the database of a client `acme-restore`.** The temporary database has capital letters now, which no code can have.
- **[Major] Backups could not be restored on a new server**, because the logins of the clients were missing. `migrate` makes them, and the restore says so.
- **[Major] A restored older database was used without its update.** The application looks again every minute and after a lost connection.
- **[Major] People could not leave a client that was being updated.** The sign-in page and the list of clients open now, and signing out always works.
- **[Major] Two tabs could mix two clients.** Each page names its client with every request, and one that shows another client asks to be loaded again. Printed pages too.
- **[Nit]** People of the platform no longer count as someone who can approve; a new password does not open a blocked account; jobs leave clients alone that are behind; the length of `CLIENT_SECRET` is stated and checked at the start; INSTALL.md has the section the compose file names.

## Accepted, as limits

- Signing in to a client that is being updated answers "being updated". That tells a stranger that the code exists, but a wrong "password is incorrect" would mislead its people.
- What a platform administrator made inside a client (an ordinary user, an ERP token) stays after they are removed. The history of the client shows it.

## Found by our own tests

- Two messages on top of each other when another client was open. Failures named the query instead of the cause.

## Checked and fine

With real containers: a new shared installation, two clients, a platform administrator, backup, a damaged backup, restoring one client while the others work, restoring everything on a new server, one client whose update fails (503) while the others work, the private installation from the same image. With tests: every address with the marks of another client, cookies and tokens of another client, database logins, files, blocking, last administrator.

Upgrade: migrations 0016 to 0019 ran on a temporary copy of the trial data, and its open approvals kept their steps.

## Not checked

More than 50 clients at the same moment; response times as a sign that a client exists; a second review after these corrections.
