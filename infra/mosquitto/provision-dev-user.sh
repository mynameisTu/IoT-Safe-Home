#!/bin/bash
set -eu

if [ "$#" -ne 1 ]; then
  echo "Usage: $0 <backend_ingest|device-id>" >&2
  exit 2
fi

user=$1
case "$user" in
  backend_ingest|[A-Za-z0-9_-]*)
    ;;
  *)
    echo "Invalid MQTT username" >&2
    exit 2
    ;;
esac
if [ "$user" != backend_ingest ] && ! printf '%s' "$user" | grep -Eq '^[A-Za-z0-9_-]{1,64}$'; then
  echo "Invalid device ID" >&2
  exit 2
fi

secret_dir=.secrets/mosquitto
passwords="$secret_dir/passwords"
mkdir -p "$secret_dir"
chmod 700 "$secret_dir"
touch "$passwords"
chmod 600 "$passwords"

if [ -s "$passwords" ]; then
  docker run --rm -it \
    -v "$PWD/$passwords:/passwords" \
    --entrypoint mosquitto_passwd \
    eclipse-mosquitto:2 \
    /passwords "$user"
else
  docker run --rm -it \
    -v "$PWD/$passwords:/passwords" \
    --entrypoint mosquitto_passwd \
    eclipse-mosquitto:2 \
    -c /passwords "$user"
fi

client_password="$secret_dir/$user-password"
if [ "$user" = backend_ingest ]; then
  client_password="$secret_dir/backend-password"
fi
read -rsp "Re-enter the $user password for the private client secret file: " password
printf '\n'
if [ -z "$password" ]; then
  echo "Password cannot be empty" >&2
  exit 1
fi
read -rsp "Confirm $user password: " confirmation
printf '\n'
if [ "$password" != "$confirmation" ]; then
  unset password confirmation
  echo "Passwords did not match; rerun the provisioning script for this user." >&2
  exit 1
fi
printf '%s' "$password" > "$client_password"
chmod 600 "$client_password"
unset password confirmation
echo "Private client password file created with mode 600."
