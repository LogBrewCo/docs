#!/usr/bin/env bash
# Runs pinned native Rust checks for Python (ruff, ty) and TOML (tombi).
# Every downloaded archive is verified against its pinned SHA256 digest before extraction.
set -euo pipefail

readonly ruff_version="0.17.7"
readonly ty_version="1.4.0"
readonly tombi_version="1.12.0"

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cache="${XDG_CACHE_HOME:-$HOME/.cache}/logbrew-native-linters"
work="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/native-linters.XXXXXX")"
trap 'rm -rf "$work"' EXIT
mkdir -p "$cache"

download_and_verify() {
  local name="$1" url="$2" archive_name="$3" digest="$4"
  local archive="$cache/$archive_name"
  if [[ ! -f "$archive" ]]; then
    curl --proto '=https' --tlsv1.2 -fsSL --retry 3 -o "$archive.partial" "$url"
    mv "$archive.partial" "$archive"
  fi
  if ! printf '%s  %s\n' "$digest" "$archive" | shasum -a 256 -c - >/dev/null 2>&1; then
    rm -f "$archive"
    printf 'native-linters: %s archive digest mismatch\n' "$name" >&2
    exit 2
  fi
  printf '%s\n' "$archive"
}

install_ruff() {
  local target digest archive
  case "$(uname -s)-$(uname -m)" in
    Linux-x86_64) target="x86_64-unknown-linux-gnu" digest="1dedddb9cf7cf14b1e15192a5b8fc916a0fcab9517ada3a1a861f9cbcdd3a3cf" ;;
    Linux-aarch64 | Linux-arm64) target="aarch64-unknown-linux-gnu" digest="e89128ab7eee13d3d641b40098146ad7d4171f70bbb11a358838dc019a9dede3" ;;
    Darwin-arm64) target="aarch64-apple-darwin" digest="85eeaf4bebec0a151e030f923096612a2a4eb6b55c676a8842f407ad2fac5ccf" ;;
    Darwin-x86_64) target="x86_64-apple-darwin" digest="bc02f80afc48d0ff3d07c1eab066901f5119283eda815a315ac0c6cfbfb604a3" ;;
    *) printf 'native-linters: unsupported platform for ruff\n' >&2; exit 2 ;;
  esac
  archive="$(download_and_verify ruff \
    "https://github.com/astral-sh/ruff/releases/download/${ruff_version}/ruff-${target}.tar.gz" \
    "ruff-${ruff_version}-${target}.tar.gz" \
    "$digest")"
  tar -xzf "$archive" -C "$work" --strip-components=1 "ruff-${target}/ruff"
  printf '%s\n' "$work/ruff"
}

install_ty() {
  local target digest archive
  case "$(uname -s)-$(uname -m)" in
    Linux-x86_64) target="x86_64-unknown-linux-gnu" digest="73f8cb4e670ea6467568dc3d2314b8180794b32fe8cfa61e983465df8598dc15" ;;
    Linux-aarch64 | Linux-arm64) target="aarch64-unknown-linux-gnu" digest="b2185a4dff24defd8e21841d9767ccf6692649afcaaa5cc363c363cf7912de17" ;;
    Darwin-arm64) target="aarch64-apple-darwin" digest="da95ca55f223889a881a1626369d627649fb89295bef5e9116ee866011f7e316" ;;
    Darwin-x86_64) target="x86_64-apple-darwin" digest="39d5c84b3e09f443fa3af7b2a5440d53169c40e13252fdbfd8fe8920031aad6b" ;;
    *) printf 'native-linters: unsupported platform for ty\n' >&2; exit 2 ;;
  esac
  archive="$(download_and_verify ty \
    "https://github.com/astral-sh/ty/releases/download/${ty_version}/ty-${target}.tar.gz" \
    "ty-${ty_version}-${target}.tar.gz" \
    "$digest")"
  tar -xzf "$archive" -C "$work" --strip-components=1 "ty-${target}/ty"
  printf '%s\n' "$work/ty"
}

install_tombi() {
  local target digest archive
  case "$(uname -s)-$(uname -m)" in
    Linux-x86_64) target="x86_64-unknown-linux-musl" digest="54dc0e8041b5e0cf4e8ad51687789a88c251cc478f299899bf0d2a2a7dc9b474" ;;
    Linux-aarch64 | Linux-arm64) target="aarch64-unknown-linux-musl" digest="cddbe3a4cf0ca32e1ad92041d5db28f27feb4403c784aca53e25bae5245179b3" ;;
    Darwin-arm64) target="aarch64-apple-darwin" digest="84b81a11b2ad176496d8e244aab65cc92643ca873d500d8e6a83052250e0c15a" ;;
    Darwin-x86_64) target="x86_64-apple-darwin" digest="52c17958abb5a445fd9d06544d4c0c617e927c753cd010b7feb55609003d6a17" ;;
    *) printf 'native-linters: unsupported platform for tombi\n' >&2; exit 2 ;;
  esac
  archive="$(download_and_verify tombi \
    "https://github.com/tombi-toml/tombi/releases/download/v${tombi_version}/tombi-cli-${tombi_version}-${target}.tar.gz" \
    "tombi-cli-${tombi_version}-${target}.tar.gz" \
    "$digest")"
  tar -xzf "$archive" -C "$work" --strip-components=1 "tombi-cli-${tombi_version}-${target}/tombi"
  printf '%s\n' "$work/tombi"
}

ruff_bin="$(install_ruff)"
ty_bin="$(install_ty)"
tombi_bin="$(install_tombi)"

cd "$root"
"$ruff_bin" check scripts
"$ty_bin" check --error-on-warning scripts
"$tombi_bin" lint quality/tool-matrix.toml ruff.toml scripts/public-guard.toml
