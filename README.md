# Lease Management

Lease contract and site management for real estate companies, modelled on SAP RE-FX but lighter.
OpenUI5 (SAP Fiori) front end, Node.js API, PostgreSQL. Everything runs in Docker.

Design, data model and build phases: [docs/DESIGN.md](docs/DESIGN.md).

## Install for a client

The same program is offered as two products:

| Product | For | Guide |
|---|---|---|
| **Lease Private Cloud** | one client on a server of its own | [docs/INSTALL.md](docs/INSTALL.md) |
| **Lease Public Cloud** (SaaS) | many clients on the provider's server, with a system level for Product Development and Product Support | [docs/INSTALL-PUBLIC-CLOUD.md](docs/INSTALL-PUBLIC-CLOUD.md), with the one above |

What differs is `compose.saas.yml`, the settings in `editions/` and the guide. Never copy the code for one of them: a change is made once and reaches both.

`npm run release` makes the folders to hand over, `.release/lease-private-cloud-<version>/` and `.release/lease-public-cloud-<version>/`, with the images for Intel/AMD and ARM, settings, scripts and guides.
Raise the version first, in `compose.yml`, `compose.saas.yml`, the three `package.json` files and `ui/webapp/manifest.json`.

**Trial data:** `docker compose run --rm -e SAMPLE_PASSWORD=... migrate node scripts/seed-ph.js` adds Philippine
samples (buildings, offers, running leases, a renewal, permits) and these users: `data@example.test` (edits company 1000), `leasing@example.test` (makes offers for company 1000),
`manager@example.test` (approves in both), `finance@example.test` (second approval from 10 million in company 1000) and
`viewer@example.test` (reads company 2000). It also adds 25 users to try out access, `<who>.<where>@example.test`: who is `data`, `leasing`, `manager`, `finance` or `viewer`;
where is `1000`, `2000` or `3000` (that company code only), `multi` (1000 and 2000) or `all`. All get the password given in the command. Run it again after an upgrade to add what an earlier version lacked. It does nothing
once other company codes exist. The accounts, tax rates and terms are examples:
have an accountant and tax adviser confirm the real setup. **The templates for contracts, amendments, renewals and early terminations are sample wording: have a lawyer
review them before a client signs anything made from them.** Edit it under Configuration (the gear) → Document templates.

**Roles** are designed under Configuration → Roles: activities, and the company codes, buildings, spaces, contract and permit types they apply to (`*` for all). See `docs/INSTALL.md`.

**Approvals:** every company code starts with one step, a leasing manager. Add steps or minimum amounts on the company code's page.
Nobody can approve an offer they ever submitted, or decide two steps of one offer, so each step needs someone else who holds the role.

## Connect an ERP

The application works without one. To connect an ERP, switch it on under Configuration → ERP access; before that, exports and ERP codes are hidden.

1. Assign accounts on the chart of accounts (Configuration → Account assignment). A posting run lists what is missing.
2. Enter the ERP's codes on company codes, GL accounts, tax codes, cost and profit centers, and customer numbers on
   business partners, or switch on "ERP uses our codes" for the company code. Lists can be filled by Excel upload.
3. By file: Transactional data → Exports, download CSV or Excel, load it, then record the result.
   By program: Configuration → ERP access → Access tokens, add a program with the role "ERP interface" for the company codes it serves, and create its token.
   The API library on that page describes every call; the same as a file: `/api/v1/openapi.json`.

Official tax invoices, receipts and withholding certificates stay in the ERP.

## Develop

Copy `.env.example` to `.env` and choose a `DB_PASSWORD`. Then:

    npm install
    docker compose up -d --build

Open http://localhost:3020. For the tests alone, `docker compose up -d db` is enough. Changes in `ui/webapp` show after a browser reload; changes in `server/src`
need `docker compose restart app` if they are not picked up. Changes to `ui/theme` need a rebuild.

- `npm test`: server tests on the development PostgreSQL. Each test file makes and drops its own database.
- `npm run test:ui`: screen tests in the installed Chrome or Edge, on temporary databases. Run `npm run build:ui` once first.
  Add suite names to run only those: `npm run test:ui -- approval phone`.
- `server/test/walkthrough.test.js` takes one lease from an empty building to the ERP. It can also check a real installation; see its first lines.
- `npm run lint:ui`: UI5 rules.
- `npm run db:generate -w server`: new migration after a schema change. Migrations are never edited once released.
