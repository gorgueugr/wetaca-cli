// AI-agent usage guide, embedded in the CLI (wetaca skills get wetaca-usage).
export const GUIDE = `# wetaca-cli — guide for AI agents

Manage the user's Wetaca account (weekly meal subscription) from the terminal.
Every command returns JSON on stdout by default; errors go to stderr.

## Before you start

1. Run \`wetaca doctor\` to check node, connectivity and session.
2. \`wetaca auth status\` tells you whether there is a valid session. If there isn't:
   - \`wetaca auth login --token T\` (or \`--token --clipboard\`, or paste it when prompted): copy the
     \`authorization: Bearer *** header of any request to api.wetaca.com in the user's DevTools
     (F12 → Network). The CLI validates it and then mints the session cookies exactly like the
     website does after a login (POST /session/start issues the auth-token + refresh-token pair),
     so the session auto-renews for ~120 days. This is the way to go if their account logs in
     with Google. No password involved.
   Never ask the user for their Google password and never automate their browser for the login.

## Output contract

- stdout: JSON (\`--format pretty\` for humans, \`jsonl\` for lists, one line each).
- \`--error-format json\`: error wrapper { error: { code, category, reason, retryable, message, suggested_commands } }.
- Stable exit codes: 0 ok · 1 unexpected · 2 usage/validation/confirmation denied · 3 auth ·
  4 network · 5 not found · 6 the API rejected the operation · 7 contract drift (schema changed).
- \`reason: "auth_required"\` → nothing to retry; the user must log in.
- \`reason: "contract_drift"\` → don't reinvent the query; file a report: \`wetaca report show\` → \`wetaca report create --yes\`.

## Reporting a bug (exit 1/6/7)

The CLI keeps the last real failure (redacted) on disk. \`wetaca report show\` turns it into a
GitHub issue: title, repro command, environment, error JSON and the failing project frames.
No Wetaca session is needed for this.

1. \`wetaca report show\` — inspect the body. It is already redacted: tokens, cookies, e-mail,
   phone numbers, street addresses and the values of \`--token/--street/--city/--zipcode/--code\`
   never reach the report.
2. \`wetaca report create --yes\` — opens the issue on github.com/gorgueugr/wetaca-cli using
   \`gh auth token\` or \`GITHUB_TOKEN\`. Identical failures are deduped by fingerprint
   (\`mode: "existing"\` + the open issue instead of a duplicate).
3. Without a credential: \`wetaca report show --open\` opens the pre-filled GitHub form;
   \`report_path\` in the JSON is the full markdown to paste.

Ask the user before filing an issue on their behalf. Never paste account data into \`--notes\`.

## Rules for operations with real effects

1. Nothing changes the account without confirmation: without a terminal, \`--yes\` is required. Pass \`--yes\` ONLY when
   the user asked for exactly that operation and saw the summary.
2. Use \`--dry-run\` on \`suggestion edit\` and \`orders cancel\` to show what would be sent, before asking for confirmation.
3. \`suggestion pause\` skips next week's delivery (the already-billed week is NOT touched).
   \`subscription pause --weeks N\` pauses the subscription for N weeks (temporary cancellation);
   \`subscription resume\` reactivates it.
4. \`orders cancel <id>\` cancels a confirmed order and refunds the amount. Ids: \`deliveries next\`
   (pending orders) and \`orders list\` (history).
5. Never manage payments: wetaca-cli does not touch cards or pending Redsys/PayPal payments.
   If \`nextPaymentPendingOrder\` is not null, tell the user and have them pay on wetaca.com.

## Commands

  wetaca auth login [--refresh-token COOKIE | --token T] | status | logout
  wetaca me                          summary: customer + subscription + wallet
  wetaca subscription show | pause [--weeks N] [--feedback S] | resume
  wetaca suggestion show             next week's menu per profile, prices, delivery window
  wetaca suggestion pause | resume   skip / reactivate next week
  wetaca suggestion edit --profile-suggestion ID --set "productId:qty,..." [--dry-run]
  wetaca deliveries next             suggestions and pending orders (ids for orders/cancel)
  wetaca orders list [--limit N] | show <id> | cancel <id> [--dry-run]
  wetaca menu list                    dishes of the week (ids for suggestion edit)
  wetaca dish show <slug>             details/ingredients of a dish
  wetaca deliveries options           delivery slots available for your zip code
  wetaca deliveries set-option <id> --dry-run   changes the slot (review and repeat with --yes)
  wetaca profiles list                your profiles and their menu
  wetaca profiles pause <id|name>     pauses a profile (dry-run first)
  wetaca addresses list
  wetaca addresses save --street C --number N [--floor F] --zipcode ZIP --city CITY --dry-run
     (review the plan; repeat with --yes; optional --notes --firstname --lastname --phone)
  wetaca addresses remove <id>        deletes an address not in use
  wetaca vouchers list
  wetaca vouchers current            voucher applied to next week (if any)
  wetaca vouchers apply <CODE>       apply a voucher to next week (--dry-run first, then --yes)
  wetaca vouchers skip               explicitly use no voucher next week (WARNING: the API
                                     implements this as skipVoucher=true, which ALSO pauses
                                     next week's delivery — same effect as suggestion pause.
                                     Revert with: wetaca suggestion resume)
  wetaca giftcards show | redeem <CODE>   gift card limits / redeem into wallet
  wetaca wallet
  wetaca config path | list | get <k> | set <k> <v>
  wetaca doctor
  wetaca report show | last | create [--yes]     last failure -> GitHub issue (redacted)
  wetaca skills get wetaca-usage     this guide

## Typical flows

- "What's on this week?": \`wetaca suggestion show --format pretty\`
- "I don't want rice this week": \`suggestion show\` → locate the dish and its \`productSuggestionId\`
  (\`profileSuggestionId\`) and \`productId\` → \`suggestion edit --profile-suggestion ID --set "..." --dry-run\`
  → show the plan → confirm → run with \`--yes\`.
- "Vacation for two weeks": \`subscription pause --weeks 2\` (summary → --yes) and then \`subscription resume\`.
- "Cancel tomorrow's order": \`deliveries next\` → \`orders cancel <id>\`.
`;
