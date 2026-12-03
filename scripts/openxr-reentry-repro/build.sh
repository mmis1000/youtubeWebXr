#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build/include/openxr
for header in openxr.h openxr_platform.h openxr_platform_defines.h; do
  if [[ ! -f "build/include/openxr/$header" ]]; then
    curl -fLsS "https://raw.githubusercontent.com/KhronosGroup/OpenXR-SDK/release-1.1.65/include/openxr/$header" -o "build/include/openxr/$header"
  fi
done
loader=${OPENXR_LOADER:-/opt/steamvr/bin/linuxarm64/libopenxr_loader.so}
"${CXX:-c++}" -std=c++17 -O0 -g -Wall -Wextra -Wno-missing-field-initializers \
  -I build/include main.cpp "$loader" -Wl,-rpath,"$(dirname "$loader")" \
  -lvulkan -pthread -o build/openxr-reentry
