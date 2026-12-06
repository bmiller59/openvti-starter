#!/bin/sh
# Download the vta-agent-memory release binary for one CPU target, check it against a sha256, install it. Used by the
# Dockerfile. Fails (and installs nothing) when the sum does not match.
#
#   install-plugin.sh <target>      e.g. x86_64-unknown-linux-gnu or aarch64-unknown-linux-gnu
#
# Settings (environment): PLUGIN_REPO, PLUGIN_VERSION (default: plugin.pin's), PIN_FILE (default: plugin.pin next to
# this script), INSTALL_DIR (default /usr/local/bin), PLUGIN_BASE_URL (tests: a file:// folder instead of GitHub).
# The release named in plugin.pin is checked against the sum written in plugin.pin. Any other release is checked
# against the SHA256SUMS published next to its tarball (integrity only).
set -eu
target="${1:?usage: install-plugin.sh <target>}"
here="$(cd "$(dirname "$0")" && pwd)"
pin="${PIN_FILE:-$here/plugin.pin}"
get() { [ -f "$pin" ] && sed -n "s/^$1=//p" "$pin" | tail -n 1 || true; }
pinned_repo="$(get PLUGIN_REPO)"
pinned_version="$(get PLUGIN_VERSION)"
repo="${PLUGIN_REPO:-$pinned_repo}"
version="${PLUGIN_VERSION:-$pinned_version}"
asset="vta-agent-memory-${target}.tar.gz"
base="${PLUGIN_BASE_URL:-https://github.com/${repo}/releases/download/${version}}"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
curl -fsSL -o "$asset" "$base/$asset"
if [ "$repo" = "$pinned_repo" ] && [ "$version" = "$pinned_version" ]; then
  want="$(get "SHA256_${target}")"
  [ -n "$want" ] || { echo "install-plugin: plugin.pin has no sha256 for ${target}" >&2; exit 1; }
  echo "$want  $asset" > CHECK
else
  echo "install-plugin: ${version} is not the pinned release; checking against its own SHA256SUMS" >&2
  curl -fsSL -o SHA256SUMS "$base/SHA256SUMS"
  grep " ${asset}\$" SHA256SUMS > CHECK
  test "$(wc -l < CHECK)" -eq 1
fi
sha256sum -c CHECK
tar -xzf "$asset" vta-agent-memory
install -m 0755 vta-agent-memory "${INSTALL_DIR:-/usr/local/bin}/vta-agent-memory"
