---
name: wetaca-usage
description: Use when the user asks about Wetaca meals or deliveries.
version: 0.3.0
author: Jorge Soler Padial (https://github.com/gorgueugr)
license: MIT
metadata:
  hermes:
    tags: [wetaca, cli, account-management]
---

# wetaca-cli — agent guide

Run the embedded, version-matched guide (source of truth, kept in sync with the installed binary):

```
wetaca skills get wetaca-usage
```

If `wetaca` is not installed: `npm install -g wetaca-cli` (requires Node >= 18).

## When to Use

- The user asks about their Wetaca account: weekly menu, subscription, deliveries, orders, vouchers, gift cards, wallet or addresses.
- The user wants to change next week's menu, skip a week, pause the subscription, cancel an order or apply a voucher.

## Contract

Every command returns JSON on stdout by default (`--format pretty` for humans); errors go to stderr as JSON with `--error-format json`; stable exit codes (0 ok · 1 unexpected · 2 usage/confirmation · 3 auth · 4 network · 5 not found · 6 API rejected · 7 contract drift).

## Golden rules

1. Reads are safe. Run them freely.
2. Mutations need a summary shown to the user; pass `--yes` only for an explicitly requested operation.
3. Use `--dry-run` on `suggestion edit`, `addresses save`, `deliveries set-option`, `orders cancel` before any real run.
4. Never touch payments — the CLI does not either.
5. `reason: "auth_required"` → the user must run `wetaca auth login` (cookie-based; no password involved).
6. If a command fails with exit 1/6/7, `wetaca report show` renders a redacted bug report (no session needed) and `wetaca report create --yes` files it on GitHub, deduped by fingerprint. Ask the user first; never paste account data into `--notes`.

## Report a bug

Every real failure is cached on disk already redacted (tokens, cookies, e-mails, phones, addresses
and the values of `--token/--street/--city/--zipcode/--code` are removed). `wetaca report` turns it
into an issue: title, repro command, environment, error JSON and the failing project frames.

- `wetaca report show` → body + pre-filled GitHub URL, no credentials needed.
- `wetaca report create --yes` → files it via `gh auth token`/`GITHUB_TOKEN`; returns
  `mode: "created"` with the issue, or `mode: "existing"` when the same fingerprint is already open.
- No GitHub credential → exit 3 with `suggested_commands` (`gh auth login`, `report show --open`).

Project source: https://github.com/gorgueugr/wetaca-cli
