#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION="$(python3 -c "import json; print('.'.join(map(str, json.load(open('Adaptation_BP/manifest.json'))['header']['version'])))")"
ARCHIVE="Adaptation_v${VERSION}.mcaddon"

rm -f Adaptation_v*.mcaddon
zip -q -r "$ARCHIVE" Adaptation_BP Adaptation_RP -x '*/.DS_Store' -x '*/__pycache__/*'
bash scripts/verify-pack.sh
echo "Built ${ARCHIVE}"
