#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
compiler=${CXX:-c++}
output=$(mktemp "${TMPDIR:-/tmp}/iot-safe-home-firmware-test.XXXXXX")
trap 'rm -f "$output"' EXIT

"$compiler" -std=c++11 -Wall -Wextra -Werror \
  "$root/firmware/test/safety_logic_test.cpp" \
  -o "$output"
"$output"
echo "Firmware safety logic tests passed."
