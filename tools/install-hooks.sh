#!/usr/bin/env bash
# Run the privacy scan before every push from this folder.
set -euo pipefail
cd "$(dirname "$0")/.."
printf '#!/bin/sh\nexec "$(git rev-parse --show-toplevel)/tools/privacy-scan.sh" "$(git rev-parse --abbrev-ref --symbolic-full-name @{u} 2>/dev/null || echo origin/main)"\n' > .git/hooks/pre-push
chmod +x .git/hooks/pre-push
echo 'Privacy scan installed as the pre-push hook.'
