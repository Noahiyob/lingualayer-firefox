#!/usr/bin/env bash
set -euo pipefail

npm install
npm run check
npm run lint
npm test
npm run build

echo
echo "Start a temporary Firefox profile with:"
echo "  npm run dev"
