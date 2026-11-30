#!/usr/bin/env bash
set -euo pipefail
directory=$(mktemp -d)
trap 'rm -f -- "$directory/gitleaks.tar.gz" "$directory/gitleaks"; rmdir -- "$directory"' EXIT
curl -fsSL --retry 3 https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz \
  -o "$directory/gitleaks.tar.gz"
printf '%s  %s\n' 551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb "$directory/gitleaks.tar.gz" | sha256sum --check --strict
tar -xzf "$directory/gitleaks.tar.gz" -C "$directory" gitleaks
if [[ "${BUILD_REASON:-}" == PullRequest ]]; then
  target=${SYSTEM_PULLREQUEST_TARGETBRANCH:?}
  [[ "$target" == refs/heads/main ]]
  git fetch --no-tags origin "$target"
  range="FETCH_HEAD..HEAD"
else
  range='--all --full-history'
fi
"$directory/gitleaks" git . --log-opts="$range" --config=.gitleaks.toml \
  --gitleaks-ignore-path=.gitleaksignore --ignore-gitleaks-allow --redact=100 --no-banner
