# Install and run Lease Public Cloud

For the provider who serves many clients from one server (SaaS). Each client gets a database, a login and a folder of files of its own. This guide says what differs; everything else is in `INSTALL.md`: what the server needs, certificates, setting up a client, roles, upgrade and troubleshooting.

## Install

1. Copy the release folder to the server and load the images, as in steps 1 and 2 of `INSTALL.md`.
2. Copy `.env.example` to `.env` and set `DB_PASSWORD`, `DIRECTORY_PASSWORD`, `CLIENT_SECRET` (at least 32 letters and digits) and `SITE_ADDRESS`. Keep a copy of `.env` apart from the backups. Then start with `docker compose up -d`. Docker adds `compose.override.yml` by itself, which makes this a public cloud installation; without that file it refuses to start. Put changes of your own into a third file and name all three in `COMPOSE_FILE`.
3. Add the first person of Product Development. They add clients and other people on the system page, which opens when they sign in without a client code. The commands ask for the first password:

```
docker compose run --rm migrate node scripts/platform.js add developer@provider.example --name "Ana Cruz"
docker compose run --rm migrate node scripts/platform.js team developer@provider.example development
```

Product Development runs the system and opens every client. Product Support opens the clients assigned to it. A switch for each client keeps both out. New clients are made by the service `setup`; if one fails, `docker compose logs setup` says why.

The same from the command line:

```
docker compose run --rm migrate node scripts/client.js add acme --name "Acme Properties" --email admin@acme.example --zone Asia/Manila --color "#333a42" --logo acme.svg
docker compose run --rm migrate node scripts/platform.js add helper@provider.example --name "Ben Santos"
docker compose run --rm migrate node scripts/platform.js assign helper@provider.example acme
```

A logo is a file in the folder `branding`. Codes have small letters, digits and hyphens and never change. The client's people sign in with the code, or through `https://your-address/?client=acme`. System people leave the code empty.

| To | Command after `docker compose run --rm migrate node` |
|---|---|
| see all clients | `scripts/client.js list` |
| close or open a client | `scripts/client.js block acme`, `open acme` |
| see who may open which client | `scripts/platform.js list` |
| take a client away from someone | `scripts/platform.js unassign helper@provider.example acme` |
| change someone's team | `scripts/platform.js team helper@provider.example support` |
| block someone of the platform at once | `scripts/platform.js block helper@provider.example` |

## Look after it

**Upgrade** as in `INSTALL.md`. The service `migrate` updates one client after the other. If one fails, its name is in `docker compose logs migrate`; only its people see "being updated". Correct the cause, then run `docker compose run --rm migrate`.

**Back up:** every client has a folder in `backups/clients`; the list of clients is in `backups/directory`.

**Restore one client**, while the others work:

```
docker compose exec backup sh /scripts/backup.sh restore <file> acme
docker compose run --rm migrate
```

**Restore everything**, on a new server or to go back to the version before an upgrade. On a new server, install with the same `.env` up to step 2 without starting, and copy the folder `backups`. To go back, run `docker compose down` in the new folder, move `backups` back and work in the old folder. Then:

```
docker compose up -d --wait db
docker compose run --rm migrate
docker compose run --rm --no-deps backup sh /scripts/backup.sh restore <file> directory
docker compose run --rm migrate
docker compose run --rm --no-deps backup sh /scripts/backup.sh restore <file> acme
docker compose up -d
```

To go back, leave out both `migrate` lines: the logins are still there, and an older version must not touch newer data. On a new server the second one makes the logins of the clients; it reports them as not updated, because their data is still missing. Repeat the line with `acme` for every client before the last one.

**Reset the password** of a client's administrator: `docker compose run --rm -e ADMIN_EMAIL=... -e ADMIN_PASSWORD=... migrate node scripts/create-admin.js acme`.

Users and ERP accesses that system people made for a client stay when they leave or when access is turned off. With access off, the client's administrators see a list of them on their configuration page.
