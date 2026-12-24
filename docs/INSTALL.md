# Install and run Lease Private Cloud

For the person who looks after the client's server. One installation serves one client organization with all its company codes. For many clients on one server there is Lease Public Cloud, with a guide of its own that builds on this one.

## What the server needs

- Docker with Compose, running **Linux containers**. Linux is the simplest choice. On Windows Server, check first that it can run Linux containers.
- An Intel/AMD or ARM processor of 64 bits.
- As a starting point 2 processor cores, 4 GB of memory and 20 GB of disk. Uploaded documents and backups decide how much disk is needed later.
- Two free ports, usually 80 and 443, and a name that points to the server, for example `leases.client.example`.

The server needs **no internet access**. The browser of each user needs only this server.

## Install

1. Copy the release folder to the server, for example to `/opt/lease-private-cloud`, and open a terminal in it. On Linux, check that it arrived complete:

       sha256sum -c SHA256SUMS

2. Load the images: `images-amd64.tar` for Intel/AMD, `images-arm64.tar` for ARM.

       docker load -i images-amd64.tar

3. Copy `.env.example` to `.env` and fill it in. Nobody but the administrators of the server should be able to read this file (on Linux: `chmod 600 .env`).

   | Setting | Meaning |
   |---|---|
   | `COMPOSE_PROJECT_NAME` | Docker keeps the data under this name. Never change it after the first start. Several installations on one server need different names and ports. |
   | `DB_PASSWORD` | A long random password, letters and digits only. **Choose it before the first start.** Changing it later needs a change in the database too. |
   | `SITE_ADDRESS` | The name people type in the browser. See "Certificates" below. |
   | `SITE_TLS` | Where the certificate comes from. See "Certificates" below. |
   | `TIME_ZONE` | Decides what "today" is, for example `Asia/Manila`. |
   | `BRAND_NAME`, `BRAND_COLOR`, `BRAND_LOGO` | The client's name, color and logo. Put the logo into the folder `branding`. |
   | `BACKUP_DAYS` | How long daily database copies are kept. |

4. Start. The first start takes a minute, because it prepares the database.

       docker compose up -d
       docker compose ps

   `db`, `app`, `jobs`, `backup` and `proxy` should be running and `app` healthy. `migrate` runs once and stops; that is normal.

5. Create the administrator. The password needs at least 12 characters. Running this again with the same email resets the password.

       docker compose run --rm -e ADMIN_EMAIL=name@client.example -e ADMIN_PASSWORD=... migrate node scripts/create-admin.js

   The password stays in the history of the terminal, so change it in the application after signing in.

6. Open the address in a browser and sign in.

### Certificates

Set `SITE_TLS` in `.env`, then `docker compose up -d`.

- **`tls internal`**, as supplied: the server signs the certificate itself, for any name and without internet. Browsers warn about it until the client's IT trusts it. Save it with the command below and distribute it to the users' computers:

       docker compose cp proxy:/data/caddy/pki/authorities/local/root.crt lease-root.crt

- **`tls /certs/cert.pem /certs/key.pem`**, the client's own certificate: put `cert.pem` and `key.pem` into the folder `docker/certs`. After replacing them: `docker compose up -d --force-recreate proxy`.
- **Empty:** a public name that the internet reaches on ports 80 and 443 gets a trusted certificate by itself, and renews it. This is the one choice that needs the internet.

## Set up the client

Sign in as administrator. The order matters, because later steps choose from earlier ones. The gear at the top right opens the Configuration page. Lists with many entries can be filled by Excel upload.

1. **Master data → Charts of accounts, GL accounts, Tax codes, Payment terms.**
2. **Gear → Enterprise structure → Company codes.** Accounts, tax codes, payment terms and types belong to the client and work only in the company codes they are **extended** to. A new company code asks what it starts with: nothing, everything, or the same as another one. Extend more later from a record, or from a list with **Extend to…**. Then under **Master data** their **cost centers** and **profit centers**.
3. **Gear → Property:** space types, measurement types (mark one as leasable area) and permit types.
4. **Gear → Leasing:** document templates and document types, then condition types and contract types. The template editor suggests the fields that can be used and shows the result beside the text.
5. **Gear → Finance → Account assignment:** the accounts that postings use.
6. **Gear → Users, roles and interfaces:** first the **roles**, if the standard ones below do not fit, then the **users** with their roles, each for one company code or for all the role allows.
7. On each **company code**: the approval steps. A new one starts with a single step, a leasing manager.
8. **Master data → Buildings and Spaces**, with measurements and asking rents, and **Business partners**.
9. **Only if there is an ERP**, now or later: **Gear → Users, roles and interfaces → ERP access**, switch on **Work with an ERP** and, if earlier journals are already in its books, enter the date to send journals from. Then enter its codes on accounts, tax codes and partners, and add an access token for each program. The API library on the same page lists every call. Without an ERP the application does everything except exports.

**Before real use:** have an accountant and a tax adviser confirm accounts and tax rates, and a lawyer the document templates. The supplied wording is only a sample.

**To try it out first**, use a separate installation with sample data. It does nothing once company codes exist:

    docker compose run --rm -e SAMPLE_PASSWORD=... migrate node scripts/seed-ph.js

### Who may do what

| Role | Reads | Changes |
|---|---|---|
| Administrator | everything | everything; the only one who keeps and extends the records of the client |
| Master data officer | everything but users | buildings, spaces, permits, partners (also deletes them) |
| Leasing officer | everything but users | partners, offers, contracts |
| Leasing manager | everything but users | offers, contracts, shared reports; approves where a step names this role |
| Finance | everything but users | cost and profit centers, partners, postings, exports, shared reports |
| Viewer | everything but users | nothing |
| ERP interface | company, finance and partner data, postings | the same; for programs, not people |

Everyone works within the company codes of their roles: they see only accounts, types and partners that are extended to these. Creating, changing and deleting partners are separate activities. A new partner belongs to the company code chosen when creating it; an administrator extends it to others.

Everyone who can see data can build and share reports of their own from it, also a viewer.

**Roles of your own:** Gear → Users, roles and interfaces → Roles → Create, or open a role and choose Copy. A role has two parts:

- **Activities:** what people may see and change, by area.
- **Authorization objects:** which records that applies to: company codes, buildings, spaces, contract types and permit types. Choose entries, or enter `*` for all. A record must match every object. Someone with several roles may do what any one of them allows; one role's activities never apply to another role's records.

**Check** says whether the parts work together, for example a building outside the chosen company codes, or changing offers without seeing tenants. Saving always checks too: errors must be corrected, warnings confirmed. An offer or contract shows only if the role covers its contract type and **all** its spaces. Roles that post, or that approve, need `*` for buildings, spaces and contract types. Changes to a role apply at once to everyone who has it.

The Administrator role cannot be changed. The other standard roles can be changed but not deleted, and an upgrade keeps your changes.

"Everything" always means the company codes the role was given for. The pages of company codes and roles are for administrators only; others see just the names. Data shared by all company codes, such as tax codes, can be changed only by someone whose role covers all of them. Nobody can approve an offer or contract change they submitted, or decide two steps of the same one.

## Back up

Only root may read the copies on a Linux server, so copy them as root. While it runs, the installation saves the database and the uploaded documents to the folder `backups` every day.
**Copy that folder to another machine every day.** A backup on the same disk is lost with the disk. Keep `.env` in a safe place too.

- `backups/lease-<time>.dump`: the database at that time (time in UTC).
- `backups/files`: the uploaded documents of all these copies. Keep them together.

Back up now, and see whether the last ones worked:

    docker compose exec backup sh /scripts/backup.sh once
    docker compose logs backup --tail 20

## Restore

This replaces the current data. The current database is removed only after the backup was read completely.

    docker compose stop app jobs backup
    docker compose run --rm --no-deps backup sh /scripts/backup.sh restore lease-<time>.dump
    docker compose up -d

**On a new server:** install as above up to step 3 and copy the saved `backups` folder into the installation. Start only the database, restore, then start the rest. Users and passwords come with the backup.

    docker compose up -d --wait db
    docker compose run --rm --no-deps backup sh /scripts/backup.sh restore lease-<time>.dump
    docker compose up -d

Practise this once before going live, and then every few months, on a second installation. A backup nobody has restored is only a hope.

## Upgrade

1. Back up now, and check that it says "Saved".
2. Copy the new release folder to the server **beside** the old one, and load its images.
3. Copy `.env` and the folders `branding` and `docker/certs` from the old folder to the new one, and move the folder `backups`. If `.env` has no line `SITE_TLS`, take it from `.env.example`. Repeat your own changes to `compose.yml` or the `Caddyfile`, if there are any.
4. In the old folder: `docker compose down` (never with `-v`, which deletes the data).
5. In the new folder: `docker compose up -d`. The database is brought up to date by itself.
6. Sign in and look at a contract and its payment schedule.

**From a version without extension to company codes** (before 24 December 2026): accounts, tax codes, payment terms and types are extended to every company code there is, so nothing stops working. What changes:

- Only roles with "Shared records of all company codes" keep them now; at first that is the Administrator. Finance and other roles keep cost and profit centers.
- With several company codes, partners without an offer, contract or settings in any of them show only to administrators, who extend them.
- `docker compose logs migrate` and the ERP access page name programs that can no longer change accounts, because people have the same role. Give such a program a role of its own.
- Partners can be deleted only by the Administrator until another role gets that activity.

The data stays, because Docker keeps it under the project's name (`COMPOSE_PROJECT_NAME` in `.env`), not in the folder. The first version had no such line and used `lease-management`: add `COMPOSE_PROJECT_NAME=lease-management` when you upgrade from it.

**To go back:** `docker compose down` in the new folder and move `backups` back. In the old folder start only the database, restore the backup from step 1, then start the rest. What was entered after it is lost.

    docker compose up -d --wait db
    docker compose run --rm --no-deps backup sh /scripts/backup.sh restore lease-<time>.dump
    docker compose up -d

An older version must not run on a database that a newer one has brought up to date.

## When something is wrong

| What you see | What to do |
|---|---|
| The page does not open | `docker compose ps`. If something is not running: `docker compose logs <name> --tail 50`. |
| `migrate` failed | `docker compose logs migrate`. The app does not start until this works. The usual reason is a `DB_PASSWORD` changed after the first start. |
| "port is already allocated" | Another program uses port 80 or 443. Set `HTTP_PORT` and `HTTPS_PORT`. |
| "No such image" | The images were not loaded, or those for the other processor. |
| The browser warns about the certificate | See "Certificates". |
| "Too many attempts" when signing in | Wait 15 minutes, or reset the password (step 5 above). |
| The disk is full | `backups` and old images. `docker image ls lease-management` lists the versions; `docker image rm lease-management:<old version>` removes one you will not go back to. |

`https://<address>/healthz` answers `{"ok":true}` while the application and its database work. Point the client's monitoring at it.
In Git Bash on Windows, put `MSYS_NO_PATHCONV=1` before commands containing `/scripts`.
