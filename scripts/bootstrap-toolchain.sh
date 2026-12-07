#!/usr/bin/env bash
# Reinstall the Solana/Agave toolchain in a fresh cloud container (verified recipe, Dec 2026).
# Requires: github.com release downloads (allowed by the cloud proxy), crates.io, npm.
set -euo pipefail

AGAVE_VERSION="${AGAVE_VERSION:-4.4.2}"
TOOLCHAIN_DIR="${HEDDLE_TOOLCHAIN:-$HOME/toolchain}"

mkdir -p "$TOOLCHAIN_DIR/dl" "$TOOLCHAIN_DIR/agave"
if [[ ! -x "$TOOLCHAIN_DIR/agave/bin/solana" ]]; then
  url="https://github.com/anza-xyz/agave/releases/download/v${AGAVE_VERSION}/solana-release-x86_64-unknown-linux-gnu.tar.bz2"
  curl -fSL --retry 3 -o "$TOOLCHAIN_DIR/dl/agave-${AGAVE_VERSION}.tar.bz2" "$url"
  bzip2 -t "$TOOLCHAIN_DIR/dl/agave-${AGAVE_VERSION}.tar.bz2"
  tar xjf "$TOOLCHAIN_DIR/dl/agave-${AGAVE_VERSION}.tar.bz2" -C "$TOOLCHAIN_DIR/agave" --strip-components=1
fi

echo "export PATH=\"$TOOLCHAIN_DIR/agave/bin:\$PATH\"" > "$TOOLCHAIN_DIR/env.sh"
# shellcheck disable=SC1091
source "$TOOLCHAIN_DIR/env.sh"
solana --version
cargo-build-sbf --version
echo "source $TOOLCHAIN_DIR/env.sh   # add Agave to PATH in new shells"
