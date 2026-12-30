#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p dist
cp ../../LICENSE LICENSE
cp ../../docs/brand/sidefang.png dist/sidefang.png
npm exec --yes --package=@vscode/vsce@4.1.1 -- vsce package --out dist/sidefang.vsix
