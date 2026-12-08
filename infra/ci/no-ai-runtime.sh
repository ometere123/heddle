#!/usr/bin/env bash
# Owner rule (CLAUDE.md section 7): Heddle has NO AI/LLM dependency at runtime.
# Fails if any model-provider SDK, package or API endpoint appears in the dependency manifests, lockfiles or
# sources of web/, worker/, infra/, harness/, crates/ or programs/. Patterns are assembled from fragments so
# this file does not match itself (it is also excluded explicitly).
set -euo pipefail
cd "$(dirname "$0")/../.."
j() { local IFS='|'; echo "$*"; }
PATTERNS=$(j \
  "open""ai" "anth""ropic" "@ai""-sdk" "lang""chain" "llama""index" "generative""language" "@google/gener""ative-ai" \
  "vertex""ai" "bedrock""-runtime" "co""here-ai" "mistral""ai" "groq""-sdk" "api\.groq\.com" "hugging""face" \
  "ollama" "together""-ai" "api\.together\." "perplexity""\.ai" "deep""seek" "api\.x\.ai" "replicate""\.com" \
  "async""-openai" "rig""-core" "gen""ai\.googleapis" "claude""-agent-sdk" "gpt-[0-9]" "chat/completions" "v1/messages")
SELF="infra/ci/no-ai-runtime.sh"
fail=0
while IFS= read -r f; do
  [ "$f" = "$SELF" ] && continue
  [ -f "$f" ] || continue
  case "$f" in *.png|*.jpg|*.jpeg|*.webp|*.gif|*.ico|*.woff|*.woff2|*.so|*.gz|*.tgz) continue;; esac
  if grep -InEi -e "$PATTERNS" -- "$f" >/tmp/noai.$$ 2>/dev/null; then
    echo "::error file=$f::model-provider reference (no AI/LLM at runtime):"; head -5 /tmp/noai.$$; fail=1
  fi
done < <(git ls-files -co --exclude-standard -- web worker infra harness crates programs fixtures 2>/dev/null | grep -Ev '(^|/)(node_modules|target|\.next)/' | sort -u)
rm -f /tmp/noai.$$
if [ "$fail" -ne 0 ]; then echo "FAIL: AI/LLM provider reference found"; exit 1; fi
echo "OK: no AI/LLM provider SDK or endpoint referenced in web/ worker/ infra/ harness/ crates/ programs/ fixtures/"
