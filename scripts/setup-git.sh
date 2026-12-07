#!/usr/bin/env bash
# Idempotent: (re)apply Heddle's mandatory git identity + hooks. Run at the start of EVERY session.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
git config --local user.name  "PAPITO"
git config --local user.email "45469370+ometere123@users.noreply.github.com"
git config --local core.hooksPath .githooks
git config --local commit.gpgsign false
git config --local init.defaultBranch main
# Project rule: single branch `main`, never a branch named claude*.
if [[ "$(git rev-parse --abbrev-ref HEAD)" != "main" ]]; then
  git branch -m main 2>/dev/null || git checkout main
fi
chmod +x .githooks/* scripts/*.sh
scripts/verify-identity.sh --effective
echo "heddle: git identity + hooks configured (core.hooksPath=.githooks)"
