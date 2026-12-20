#!/bin/sh
# Install the latest AUREL release on Linux x64 or macOS arm64/x64.
set -eu

REPO="${AUREL_REPO:-Nom-nom-hub/aurel-pi}"
INSTALL_DIR="${AUREL_INSTALL_DIR:-$HOME/.local/share/aurel}"
BIN_DIR="${AUREL_BIN_DIR:-$HOME/.local/bin}"

fail() {
  printf 'aurel: %s\n' "$*" >&2
  exit 1
}

os="$(uname -s)"
arch="$(uname -m)"
case "$os:$arch" in
  Linux:x86_64|Linux:amd64) platform="linux-x64" ;;
  Darwin:arm64) platform="macos-arm64" ;;
  Darwin:x86_64|Darwin:amd64) platform="macos-x64" ;;
  *) fail "unsupported platform: $os $arch (supported: Linux x64, macOS arm64, macOS x64)" ;;
esac

base_url="https://github.com/$REPO/releases/latest/download"
archive="aurel-$platform.tar.gz"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT INT TERM

download() {
  url="$1"
  dest="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$url" -o "$dest"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$dest" "$url"
  else
    fail "curl or wget is required"
  fi
}

download "$base_url/$archive" "$tmp/$archive"
if ! download "$base_url/SHA256SUMS.txt" "$tmp/SHA256SUMS" 2>/dev/null; then
  download "$base_url/SHA256SUMS" "$tmp/SHA256SUMS"
fi

expected="$(awk -v name="$archive" '$2 == name || $2 == "*" name { print $1; exit }' "$tmp/SHA256SUMS")"
[ -n "$expected" ] || fail "no checksum for $archive in SHA256SUMS"

if command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum "$tmp/$archive" | awk '{ print $1 }')"
elif command -v shasum >/dev/null 2>&1; then
  actual="$(shasum -a 256 "$tmp/$archive" | awk '{ print $1 }')"
else
  fail "sha256sum or shasum is required"
fi

[ "$actual" = "$expected" ] || fail "checksum mismatch for $archive (expected $expected, got $actual)"

mkdir -p "$tmp/extract"
tar -xzf "$tmp/$archive" -C "$tmp/extract"
src="$tmp/extract/aurel"
[ -f "$src/aurel" ] || fail "archive did not contain aurel/aurel"

mkdir -p "$INSTALL_DIR" "$BIN_DIR"
rm -rf "$INSTALL_DIR"
mkdir -p "$INSTALL_DIR"
cp -R "$src/." "$INSTALL_DIR/"
chmod +x "$INSTALL_DIR/aurel"
ln -sf "$INSTALL_DIR/aurel" "$BIN_DIR/aurel"

# Add the symlink directory to PATH for future shells when it is not there yet.
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *)
    path_line="export PATH=\"$BIN_DIR:\$PATH\""
    added=""
    for rc in "$HOME/.profile" "$HOME/.bashrc" "$HOME/.zshrc"; do
      if [ -f "$rc" ] && ! grep -F "$BIN_DIR" "$rc" >/dev/null 2>&1; then
        printf '\n# aurel\n%s\n' "$path_line" >> "$rc"
        added="$added $rc"
      fi
    done
    if [ -z "$added" ] && [ ! -f "$HOME/.profile" ]; then
      printf '%s\n' "$path_line" >> "$HOME/.profile"
      added=" $HOME/.profile"
    fi
    printf 'Added %s to PATH in%s. Open a new shell, or run:\n  export PATH="%s:$PATH"\n' "$BIN_DIR" "$added" "$BIN_DIR"
    ;;
esac

printf 'Installed %s\n' "$("$BIN_DIR/aurel" --version)"
