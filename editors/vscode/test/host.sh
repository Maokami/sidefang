#!/usr/bin/env bash
set -euo pipefail
extension=$(cd "$(dirname "$0")/.." && pwd)
root=$(cd "$extension/../.." && pwd)
server=${SIDEFANG_TEST_SERVER:-$root/dist/server.js}
[[ -f $server && -f $extension/dist/test/host.js ]] || { echo 'Build Sidefang and its VS Code client first' >&2; exit 1; }
tmp=$(mktemp -d "${TMPDIR:-/tmp}/sidefang-vscode.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/data/User" "$tmp/extensions" "$tmp/project"
cp -R "$root"/engine/{BUILD.bazel,src,specs,proofs} "$tmp/project/"
touch "$tmp/project/.sidefang-test-copy"
node -e 'console.log(JSON.stringify({"sidefang.serverPath":process.argv[1],"telemetry.telemetryLevel":"off","security.workspace.trust.enabled":false,"workbench.startupEditor":"none","update.mode":"none"}))' "$server" > "$tmp/data/User/settings.json"
args=(
  "--user-data-dir=$tmp/data" "--extensions-dir=$tmp/extensions"
  "--extensionDevelopmentPath=$extension" "--extensionTestsPath=$extension/dist/test/host.js"
  --disable-extensions --disable-workspace-trust --disable-telemetry
  --skip-welcome --skip-release-notes --disable-updates "$tmp/project"
)
for key in DRIVER TOOLCHAIN WORKSPACE LINUX_BINARY; do
  unset "SIDEFANG_$key" "PROOFLINE_$key"
done
if [[ $(uname) == Darwin ]]; then
  open -n -g -j -W -a 'Visual Studio Code' --stdout "$tmp/log" --stderr "$tmp/errors" --args "${args[@]}"
  if [[ ! -f $tmp/project/.sidefang-host-pass ]]; then
    tail -50 "$tmp/log" "$tmp/errors" >&2
  fi
else
  code "${args[@]}"
fi
test -f "$tmp/project/.sidefang-host-pass"
echo 'VS Code host passed with a real server and an unsaved overlay.'
