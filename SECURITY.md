# Security

## Reporting a vulnerability

Please report security problems privately, using GitHub's **Report a vulnerability** button on the
[Security tab](https://github.com/MrRobot-0101/homewick/security/advisories/new). Do not open a public issue.

Include what you found, how to reproduce it and the Homewick version (Settings → About, or the `VERSION`
file). Never include real household data, PINs, tokens or API keys.

You will get a reply within a week. Fixes are released as a new version and noted in the changelog.

## Supported versions

Only the latest release gets security fixes. Update with
`docker compose pull && docker compose up -d`.

To hear about a new version, use GitHub's **Watch → Custom → Releases**, or switch on
**Settings → About Homewick → Tell admins about new versions** (off unless you choose it). Both are in
[docs/INSTALL.md](docs/INSTALL.md#updating).

## Keeping an installation safe

- Use an `https://` address and give every adult a PIN. On a plain `http://` address, others on your network
  could read PINs and sign-ins (see [docs/SECURITY.md](docs/SECURITY.md#plain-http-addresses)).
- Keep invite and wall-display links to yourselves.
- Prefer a private network such as Tailscale to opening Homewick to the whole internet.
- Keep backups somewhere other than the server, and set a backup passphrase if the disk could be lost (see [docs/BACKUP.md](docs/BACKUP.md)).
