# Two products from one code: goldfish review, 24 December 2026
Read: release script, compose files, settings, guides, backup script. Goldfish: critic. 14 findings, all corrected. Run: certificates (cause seen with the real proxy, without network; the new setting only read by the proxy, not opened in a browser), start without the second file, restore on new installations for both products. The others were only read.

## Corrected
- **[Blocker] No page without internet for ordinary server names.** The proxy asked Let's Encrypt. Now `SITE_TLS` in `.env`, supplied as `tls internal`.
- **[Major]** Going back after an upgrade and restoring on a new server failed as written, for both products. Backups could be read by every login on the server. A public installation without its second file started as an empty private one.
- **[Nit]** Own certificates forgotten at upgrade, password reset and disk space in the guide, log limit of `setup`, README, releases under an old version number, half-finished packages.

## Checked and fine
Moving the trial and the sample installation: all data identical. 467 server tests pass. Sign-in on both.

## Not checked
ARM packages of 1.1.0, a real Linux server, a real upgrade from 1.0.0 with the packages, certificates in a browser, going back after an upgrade.
