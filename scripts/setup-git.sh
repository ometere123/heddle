#!/usr/bin/env bash
# Idempotent: (re)apply Heddle's mandatory git identity + hooks. Run at the start of EVERY session.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
git config --local user.name  "PAPITO"
git config --local user.email "45469370+ometere123@users.noreply.github.com"
git config --local core.hooksPath .githooks
git config --local commit.gpgsign false
chmod +x .githooks/* scripts/*.sh
scripts/verify-identity.sh --effective
echo "heddle: git identity + hooks configured (core.hooksPath=.githooks)"
