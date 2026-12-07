#!/usr/bin/env bash
# Heddle git identity & attribution policy verifier.
#
# Policy (see CLAUDE.md): every commit must have author AND committer
#   PAPITO <45469370+ometere123@users.noreply.github.com>
# and must carry no AI co-author trailers or automated attribution.
#
# Modes:
#   --effective            verify the identity git WOULD use now (config + GIT_* env overrides)
#   --message <file>       verify a commit message file (used by commit-msg hook)
#   --commit <rev>         verify one existing commit (author, committer, message)
#   --range <revspec>      verify every commit in a rev range (used by pre-push and CI)
set -euo pipefail

EXPECT_NAME="PAPITO"
EXPECT_EMAIL="45469370+ometere123@users.noreply.github.com"

fail() { echo "heddle-policy: $*" >&2; exit 1; }

check_pair() { # label name email
  [[ "$2" == "$EXPECT_NAME" && "$3" == "$EXPECT_EMAIL" ]] \
    || fail "$1 is '$2 <$3>', required '$EXPECT_NAME <$EXPECT_EMAIL>'"
}

check_ident_var() { # label GIT_VAR
  local ident name email
  ident="$(git var "$2")"          # "Name <email> epoch tz" with env overrides applied
  name="${ident%% <*}"
  email="${ident#*<}"; email="${email%%>*}"
  check_pair "$1" "$name" "$email"
}

# Forbidden attribution in commit messages / PR bodies.
FORBIDDEN_RE='^[[:space:]]*(co-authored-by|claude-session)[[:space:]]*:|generated with \[?claude|noreply@anthropic\.com|claude\.ai/code/session|🤖 generated'
check_message_text() { # label text
  if printf '%s\n' "$2" | grep -Eiq "$FORBIDDEN_RE"; then
    fail "$1 contains forbidden attribution (co-author trailer / automated Claude attribution)"
  fi
}

check_effective() {
  for v in GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL; do
    if [[ -n "${!v:-}" ]]; then
      case "$v" in
        GIT_AUTHOR_NAME|GIT_COMMITTER_NAME)   [[ "${!v}" == "$EXPECT_NAME"  ]] || fail "env override $v is not allowed value";;
        GIT_AUTHOR_EMAIL|GIT_COMMITTER_EMAIL) [[ "${!v}" == "$EXPECT_EMAIL" ]] || fail "env override $v is not allowed value";;
      esac
    fi
  done
  check_ident_var "effective author"    GIT_AUTHOR_IDENT
  check_ident_var "effective committer" GIT_COMMITTER_IDENT
}

check_commit() { # rev
  local rev="$1" an ae cn ce msg
  an="$(git log -1 --format=%an "$rev")"; ae="$(git log -1 --format=%ae "$rev")"
  cn="$(git log -1 --format=%cn "$rev")"; ce="$(git log -1 --format=%ce "$rev")"
  check_pair "commit $(git rev-parse --short "$rev") author" "$an" "$ae"
  check_pair "commit $(git rev-parse --short "$rev") committer" "$cn" "$ce"
  msg="$(git log -1 --format=%B "$rev")"
  check_message_text "commit $(git rev-parse --short "$rev") message" "$msg"
}

case "${1:-}" in
  --effective) check_effective ;;
  --message)   check_message_text "commit message" "$(cat "${2:?message file}")" ;;
  --commit)    check_commit "${2:?rev}" ;;
  --range)
    n=0
    while read -r sha; do check_commit "$sha"; n=$((n+1)); done < <(git rev-list "${2:?revspec}")
    echo "heddle-policy: $n commit(s) verified OK"
    ;;
  *) fail "usage: $0 --effective | --message <file> | --commit <rev> | --range <revspec>" ;;
esac
