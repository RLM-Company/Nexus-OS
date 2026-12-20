#!/usr/bin/env bash
# Only on ephemeral GitHub Ubuntu runners. Chromium's system dependencies
# come from Ubuntu. A third-party feed returning 403 must not block apt update.
set -euo pipefail

if [[ "${RUNNER_ENVIRONMENT:-}" == github-hosted && -s /etc/apt/sources.list.d/ubuntu.sources ]]; then
  cfg=$(sudo mktemp /etc/apt/apt.conf.d/99kosmoraXXXXXX)
  trap 'sudo rm -f -- "$cfg"' EXIT
  printf '%s\n' 'Dir::Etc::sourcelist "sources.list.d/ubuntu.sources";' \
    'Dir::Etc::sourceparts "-";' | sudo tee "$cfg" >/dev/null
fi

pnpm --filter @cosmora/web exec playwright install --with-deps chromium
