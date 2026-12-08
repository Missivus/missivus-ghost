# Changelog

All notable changes to Missivus for Ghost. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/). Both packages
(`@missivus/graph-transport`, `@missivus/ghost`) version together.

## [Unreleased]

- ci: GitHub builds both npm packages and attaches them to the Release with their SHA-256.

## [0.1.2] — 2026-12-08

### Security

- **Microsoft's error details no longer reach visitors or staff.** Ghost repeats a mail error to
  whoever triggered the email, and Missivus gave it Microsoft's whole answer. An anonymous visitor
  asking for a sign-in link received the tenant ID and Microsoft's trace IDs in the response; staff
  saw them when an invite failed. The error text did not contain the client secret. Ghost is now told "The email could not be
  sent" and a short reference. The full detail is in the Missivus log under that reference, **and no
  longer in Ghost's log**.
- Redirects are never followed. A redirect from the token endpoint would have repeated the client
  secret to another host.
- Error texts are redacted before they are shortened. In the old order, part of a secret lying across
  the cut could have survived. Private keys and `Authorization: Basic`, `Digest` and `Negotiate`
  values are now redacted too.

### Added

- `missivus-ghost --test-email <address>` sends one test email and shows Microsoft's full answer, with
  secrets redacted. It never uses the fallback.
- `GraphError.toPublic()` and `GraphError.reference` for other users of the transport.

### Changed

- **Node 22, 24 or 26 is required.** Node 20 reached its end of life in April 2026. Missivus refuses to
  start on Node 21 or older and on odd-numbered releases. It warns, and keeps running, on an outdated
  patch, on a line whose support has ended since, and on a newer LTS line.
- Every email to Microsoft stops after 40 seconds, token request and retry included, and is reported
  like any other failure. Ghost waits 45. Before, a server that never answered could hold an email for
  minutes.
- Tested with Ghost 6.81.2.
- The repository moved to the Missivus GitHub organisation; links updated (the old address redirects). Both packages' `repository` fields now point there.
- ci: the release workflow now creates the Release with GitHub's own gh CLI instead of the third-party softprops/action-gh-release (supply-chain hardening).
- ci: lint, unit tests on Node 22, 24 and 26, `npm audit` and a negative gate against the official Ghost image run on every push, in Docker images pinned by digest.

### Fixed

- **The installed `missivus-ghost` command starts.** npm installs it as a symlink, and it then exited
  at once without a message. Only `node …/dist/cli.js` worked.
- The AADSTS code in Microsoft's `error_uri` is no longer masked, so administrators can look it up.
- Network failures name their cause, such as `ENOTFOUND`, instead of only "fetch failed".

## [0.1.1] — 2026-08-19

### Fixed

- docs: correct SMTP retirement timeline; stale version strings.

## [0.1.0] — 2026-08-18

First release. The fourth Missivus platform, after
[Matomo](https://github.com/Solvetus/missivus-matomo),
[WordPress](https://github.com/Missivus/missivus-wordpress) and
[Nextcloud](https://github.com/Missivus/missivus-nextcloud) — and the first JavaScript member of
the family: the Graph transport here is a TypeScript port of the family's PHP class (from
missivus-matomo v0.1.4, including the endpoint-URL redaction fix from its issue #1), reusable on
Node ≥ 20 and Cloudflare Workers.

### Added

- **`@missivus/graph-transport`** — dependency-free Graph mail transport: client-credentials
  tokens cached with the family's 300-second safety margin; client-secret and certificate auth
  (PS256 client assertions with `x5t#S256` via WebCrypto, RS256 escape hatch with `x5t`);
  `sendMail` with full fidelity (HTML+text, From name, Reply-To, To/Cc/Bcc, attachments,
  `saveToSentItems`); automatic draft → upload-session → send above the 3 MB ceiling, chunks of
  3,276,800 bytes, no bearer token on the pre-authenticated upload URL; a raw-MIME send path with
  forced-From header surgery; injectable `fetch`, token cache and clock; a Nodemailer adapter
  exported as `@missivus/graph-transport/nodemailer` with no nodemailer dependency of its own;
  Node-only certificate loading (encrypted/PKCS#1 PEMs) behind `@missivus/graph-transport/node`.
- **`@missivus/ghost`** — the `missivus-ghost` SMTP-to-Graph shim: Ghost 6 has no custom mail
  transport hook (PLAN.md §3, with evidence), so the shim rides Ghost's own supported SMTP
  config. Configuration comes from Ghost's `mail.options` (file or Docker `mail__options__*` env
  vars) with `MISSIVUS_*` overrides; a Graph failure is logged at error level and answered as
  `554 Missivus: <redacted Microsoft error>`, which Ghost writes into its own log — never
  silent. Optional SMTP fallback, off by default.

### Security

- The family's two-layer `Redactor` (secret literals + shape matching for tokens, JWTs, URL
  userinfo, secret-named parameters, `uploadUrl`) runs over every logged or returned string, in
  the transport and again at the shim edge; base-URL overrides are vetted and refused values are
  described, never echoed. Standing review in `docs/SECURITY.md`.

### Tests

- 84 `node:test` tests (65 transport, 19 shim) against a scripted Graph endpoint, all passing;
  PS256/RS256 assertions verified against `node:crypto` as an independent implementation; ESLint
  (typescript-eslint strict-type-checked) clean; TypeScript strict with shipped declarations.
- Workers compatibility: `wrangler dev` (workerd) serving a worker that imports the built
  transport and completes a mocked token + sendMail round trip.
- Real smoke on the official `ghost:6.58.0` Docker image, transport configured purely via env
  vars with placeholder credentials: member magic link, admin password reset, staff invite and
  the setup welcome email all routed through the shim, each failing loudly with the real
  Microsoft `AADSTS` error in Ghost's own log.

[0.1.0]: https://github.com/Missivus/missivus-ghost/releases/tag/v0.1.0
[0.1.2]: https://github.com/Missivus/missivus-ghost/releases/tag/v0.1.2
