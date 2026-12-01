# wetaca-cli

Manage your **Wetaca** from the terminal: subscription, weekly menu, deliveries and orders. Designed for people **and for AI agents**.

```
wetaca suggestion show --format pretty
```

```
id: 68f21a...
skip: false
validUntil: Thu 30 Oct 23:59
week: { week: 45, year: 2026 }
pricingEur: { toPay: €42.30, shipping: €0.00 }
profiles: 2 (Profile 1, Profile 2)
```

- **Everything you do on the web**: view next week's menu per profile, swap tuppers, skip a week, pause the subscription, view past deliveries, cancel an order, vouchers and wallet.
- **Built for scripts and AI agents**: JSON by default, stable exit codes, JSON error wrapper, `--dry-run`, and an embedded usage guide (`wetaca skills get wetaca-usage`).
- A single dependency-free Node package. Requires Node ≥ 18.

## Install

```
npm install -g wetaca-cli    # from npm
wetaca doctor
```

Or from this repo: `npm install -g .`

## For AI agents

Point your agent at this repo and it will find `AGENTS.md` (Claude Code, Codex, Cursor, OpenCode, Jules, Hermes all read it automatically). The canonical contract for agents is embedded in the binary:

```
wetaca skills get wetaca-usage
```

A portable skill file is also available at [`skill/SKILL.md`](skill/SKILL.md) for platforms with skill directories (Hermes: `hermes skills install https://raw.githubusercontent.com/gorgueugr/wetaca-cli/master/skill/SKILL.md`).

## Report a bug (agents included)

Every real failure is cached locally with secrets and personal data stripped, so an agent can turn
"it broke" into a usable issue without ever seeing the user's credentials:

```
wetaca report show            # title + body + pre-filled GitHub URL (no credentials needed)
wetaca report last            # the stored failure, raw
wetaca report create --yes    # files the issue via `gh auth token` / GITHUB_TOKEN
```

- Redaction happens before anything is written: session JWTs, cookies, `authorization` headers,
  GitHub/npm tokens, e-mail addresses, phone numbers, street addresses, and the values of
  `--token --refresh-token --street --city --zipcode --code` never reach the report.
- **Deduped by fingerprint**: the same failure always hashes to the same `wf-…` id, so a second run
  returns the open issue (`mode: "existing"`) instead of a duplicate. `--force` files anyway.
- No GitHub credential? `wetaca report show --open` opens the pre-filled form, and `report_path`
  in the JSON holds the full markdown.
- `--doctor` attaches `wetaca doctor`, `--notes "…"` adds context, `--error-file F` reports an error
  captured elsewhere (`wetaca … --error-format json 2> err.json`).
- `report` needs no Wetaca session.

## Get started

```
wetaca auth login --token <TOKEN>         # session token from DevTools (F12 -> Network -> api.wetaca.com -> "authorization: Bearer ..."); the CLI mints the session cookies and the session auto-renews (~120 days)
wetaca auth login               # opens the browser and prompts for the token (hidden)
wetaca me --format pretty
```

The refresh-token is stored in `%USERPROFILE%\.config\wetaca-cli\credentials.json` (or `$XDG_CONFIG_HOME/wetaca-cli`), with restrictive permissions (your user only); the remaining settings live in `config.json`. In CI: `WETACA_TOKEN` or `WETACA_REFRESH_TOKEN`.

## Quickstart

```
# what's on this week?
wetaca suggestion show --format pretty

# skip next week (asks for confirmation)
wetaca suggestion pause

# swap the menu's tuppers (dry-run first, then --yes)
wetaca suggestion edit --profile-suggestion ID --set "productId:2,productIdB:1" --dry-run
wetaca suggestion edit --profile-suggestion ID --set "productId:2,productIdB:1" --yes

# pause for holidays
wetaca subscription pause --weeks 2 --yes
wetaca subscription resume

# orders
wetaca deliveries next
wetaca orders cancel 12345 --dry-run
wetaca orders cancel 12345 --yes

# for AI agents
wetaca skills get wetaca-usage
```

## Documentation

| doc | |
|---|---|
| [Specification](docs/cli-spec.md) | every command, flag, exit code and GraphQL operation |
| [Extracted operations](docs/api-operations/) | the ~190 GraphQL documents from Wetaca's website |
| [Agent guide](docs/agent-guide.md) | `wetaca skills get wetaca-usage` |
| [Agent skill](skill/SKILL.md) | portable SKILL.md for skill hubs (Hermes, Claude Code, OpenCode...) |
| [Spanish guide](docs/GUIA.md) | day-to-day recipes in Spanish |

## Good to know

- **Not affiliated with Wetaca.** Independent project, not related to Wetaca. It uses the `api.wetaca.com` GraphQL API (the same one as the website and the app). Wetaca may change it; if it does, the CLI exits with code 7 (`contract_drift`).
- **Your session stays local.** The refresh-token is stored only on your disk (separate file, restrictive permissions) and only travels to Wetaca.
- **Nothing without confirmation.** Operations with real effects (`suggestion pause/edit`, `subscription pause`, `orders cancel`) show a summary and ask for confirmation; without a terminal they require `--yes`.
- **Does not touch payments.** Cards and pending payments are managed on wetaca.com.
- Be kind: this CLI makes few requests, one per command.

## Credits & inspiration

This project is based on the design and experience of other CLIs of the same kind:

- [booksy-cli](https://github.com/GodGMN/booksy-cli) — Booksy management from the terminal; the origin of the contract wetaca-cli follows (JSON by default, stable exit codes, `--dry-run`, an AI-agent guide, cookie-based session with a separate credentials file).
- [wallapop-cli](https://github.com/Microck/wallapop-cli) — Wallapop management from the terminal; the reference for long-lived cookie login and importing browser cookie exports (`--cookies`).

Built with [Hermes Agent](https://github.com/NousResearch/hermes-agent) (Nous Research).

## License

MIT.
