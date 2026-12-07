#!/usr/bin/env bash
# Heddle secret scanner. Fails if tracked/staged content looks like key material or credentials.
#   scripts/secret-scan.sh --staged   scan staged additions (pre-commit)
#   scripts/secret-scan.sh --tree     scan every tracked file (CI)
set -euo pipefail

mode="${1:---staged}"

# name|ERE
PATTERNS=(
  'solana-keypair-json|\[( ?[0-9]{1,3} ?,){63} ?[0-9]{1,3} ?\]'
  'pem-private-key|-----BEGIN [A-Z ]*PRIVATE KEY-----'
  'url-api-key|[?&](api[-_]?key|api_key|apikey|access_token)=[A-Za-z0-9_-]{16,}'
  'named-provider-key|(HELIUS|ORBITFLARE|JUPITER|VERCEL|CLOUDFLARE)[A-Z_]*(KEY|TOKEN|SECRET)[[:space:]]*[=:][[:space:]]*["'"'"']?[A-Za-z0-9_-]{20,}'
  'github-token|gh[pousr]_[A-Za-z0-9]{30,}'
  'base58-secret-near-label|(secret|private)[_ -]?(key)?["'"'"']?[[:space:]]*[=:][[:space:]]*["'"'"'][1-9A-HJ-NP-Za-km-z]{64,90}["'"'"']'
)

# Paths that legitimately hold placeholders.
is_allowed_path() {
  case "$1" in
    .env.example|scripts/secret-scan.sh|docs/SECURITY.md) return 0 ;;
    *) return 1 ;;
  esac
}

found=0
scan_blob() { # path, content-on-stdin
  local path="$1" content; content="$(cat)"
  is_allowed_path "$path" && return 0
  for entry in "${PATTERNS[@]}"; do
    local name="${entry%%|*}" re="${entry#*|}"
    if printf '%s' "$content" | grep -Eq -- "$re"; then
      echo "secret-scan: possible '$name' in $path" >&2
      found=1
    fi
  done
}

if [[ "$mode" == "--staged" ]]; then
  while IFS= read -r -d '' f; do
    # process substitution (not a pipe) so `found` is set in THIS shell, not a subshell
    scan_blob "$f" < <(git show ":$f" 2>/dev/null) || true
  done < <(git diff --cached --name-only --diff-filter=ACMR -z)
elif [[ "$mode" == "--tree" ]]; then
  while IFS= read -r -d '' f; do
    [[ -f "$f" ]] || continue
    case "$f" in *.lock|*.png|*.jpg|*.jpeg|*.webp|*.woff2|*.so|*.wasm|pnpm-lock.yaml) continue;; esac
    scan_blob "$f" < "$f" || true
  done < <(git ls-files -z)
else
  echo "usage: $0 --staged | --tree" >&2; exit 2
fi

if [[ "$found" -ne 0 ]]; then
  echo "secret-scan: FAILED - remove the material (keys belong outside the repo, in ~/.heddle-keys or env vars)." >&2
  exit 1
fi
echo "secret-scan: clean ($mode)"
