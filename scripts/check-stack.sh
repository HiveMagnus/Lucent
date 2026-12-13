#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
ember=${1:?Emberfold checkout required}
memory=${2:?HiveMem checkout required}
python3 test/adapter-failures.py
stage=$(mktemp -d)
trap 'rm -r -- "$stage"' EXIT
export LUCENT_ADAPTER="$stage/adapter"
node scripts/build-continuity-adapters.mjs "$ember" "$LUCENT_ADAPTER"
node scripts/check-continuity-adapters.mjs "$LUCENT_ADAPTER"
a=$(docker run -d -p 127.0.0.1::6333 -e QDRANT__TELEMETRY_DISABLED=true qdrant/qdrant@sha256:d277592721d2e3b73f9b797b53cf05e6a5bb2134f6d13fdbda4ca51782afbcac)
b=''
trap 'docker rm -fv "$a" ${b:+"$b"} >/dev/null; rm -r -- "$stage"' EXIT
b=$(docker run -d -p 127.0.0.1::6333 -e QDRANT__TELEMETRY_DISABLED=true qdrant/qdrant@sha256:d277592721d2e3b73f9b797b53cf05e6a5bb2134f6d13fdbda4ca51782afbcac)
port(){ docker port "$1" 6333 |cut -d: -f2; }
for container in "$a" "$b"; do
  curl -fsS --retry-connrefused --retry 6 --retry-all-errors http://127.0.0.1:$(port "$container")/readyz >/dev/null
done
node scripts/check-preference-stack.mjs "$ember" "$memory" "$(port "$a")" "$(port "$b")"
