#!/bin/sh
# First boot: set up a self-managed did-hosting-daemon at DID_HOST_PUBLIC_HOST, admit the VTA's DID (and nothing else), serve.
# The daemon mints its own keys; its DID names the public host, so a volume made for another host is refused.
# DEV ONLY: plaintext keys on the volume. Used by `npm run start:oidc-phone` (compose profile `didhost`).
set -eu

: "${DID_HOST_PUBLIC_HOST:?DID_HOST_PUBLIC_HOST is not set: start it with \`npm run start:oidc-phone\`.}"
: "${DID_HOST_ADMIN_DID:?DID_HOST_ADMIN_DID (the VTA DID) is not set: start it with \`npm run start:oidc-phone\`.}"
DIR=${DID_HOST_DIR:-/var/lib/did-host}
CONFIG=$DIR/config.toml
URL="https://$DID_HOST_PUBLIC_HOST"
MARKER=$DIR/.public-url

if [ -f "$MARKER" ] && [ "$(cat "$MARKER")" != "$URL" ]; then
  echo "refusing to start: this volume was set up for $(cat "$MARKER"), not $URL. Run: npm run down" >&2
  exit 1
fi
cd "$DIR"
if [ ! -f "$MARKER" ]; then
  cat > "$DIR/recipe.toml" <<TOML
[deployment]
service = "daemon"
vta_mode = "self-managed"

[output]
config_path = "$CONFIG"

[server]
host = "0.0.0.0"
port = 8534
log_level = "info"
log_format = "text"
data_dir = "$DIR/data"

[identity]
public_url = "$URL"

[daemon]
enable_control = true
enable_server  = true
enable_witness = false
enable_watcher = false

[secrets]
backend = "plaintext"
confirm_plaintext = true

[admin]
mode = "skip"

[reprovision]
force = false
TOML
  did-hosting-daemon setup --from "$DIR/recipe.toml"
  did-hosting-daemon add-acl --config "$CONFIG" --did "$DID_HOST_ADMIN_DID" --role owner --label "starter VTA"
  echo "$URL" > "$MARKER"
fi

exec did-hosting-daemon --config "$CONFIG"
