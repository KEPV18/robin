#!/usr/bin/env bash
# Look for personal data in what is about to be pushed to the public repository.
#   tools/privacy-scan.sh [base]   lines added since base (default: origin/main)
# Installed as the git pre-push hook by tools/install-hooks.sh. Placeholders used by the tests are allowed.
set -euo pipefail
cd "$(dirname "$0")/.."
base="${1:-origin/main}"
patterns=(
  '(gh[pousr]_|github_pat_)[A-Za-z0-9_]{20,}'             # GitHub tokens
  'sk-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{30,}|ya29\.'   # API keys
  '-----BEGIN [A-Z ]*PRIVATE KEY'
  '(\+|00)?20 ?1[0-25][0-9 ]{8,10}|\b01[0-25][0-9]{8}\b'  # Egyptian mobile numbers
  '[A-Za-z0-9._%+-]+@(gmail|yahoo|hotmail|outlook|icloud)\.com'
  '\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b'  # task and job IDs
  'docs\.google\.com/spreadsheets/d/[A-Za-z0-9_-]{20,}'
  '/home/[a-z][a-z0-9_-]*/'
)
# Test placeholders: EXAMPLE000… sheets, 0100000000N, 2010123..., 1111-2222 style IDs.
allowed='/home/yourname/|spreadsheets/d/EXAMPLE0+|0100000000[0-9]|20100000000[0-9]|201012345678|01012345678|\+20 101 234 5678|\+20 10 00000820|11111111-2222-4333-8444-555555555555|66666666-7777-4888-9999-aaaaaaaaaaaa'
added="$(git diff "$base"...HEAD -U0 -- . ':(exclude)tools/privacy-scan.sh' | grep -E '^\+[^+]' || true)"
found=0
for pattern in "${patterns[@]}"; do
  hits="$(printf '%s\n' "$added" | grep -oE -- "$pattern" | grep -vE -- "$allowed" | sort -u || true)"
  if [[ -n "$hits" ]]; then found=1; printf 'Possible personal data (%s):\n%s\n' "$pattern" "$(printf '%s\n' "$hits" | sed 's/^/  /')"; fi
done
if (( found )); then echo 'Push stopped. Replace these with placeholders, or push with --no-verify if they are safe.' >&2; exit 1; fi
echo 'Privacy scan: nothing personal found.'
