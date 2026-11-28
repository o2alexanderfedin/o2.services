#!/usr/bin/env bash
# Build coturn (`turnserver`) from pinned, checksummed source into a git-ignored local prefix.
#
#   bash scripts/build-coturn.sh            # into <repo>/.cache/coturn
#   bash scripts/build-coturn.sh <prefix>   # into another prefix, which must lie under <repo>/.cache/
#
# The e2e TURN specs (`turn-end-to-end`, `turn-fallback`) need a loopback coturn. The harness,
# `startCoturn` in `packages/node/src/e2e-browser-launch.ts`, looks for
# `<repo>/.cache/coturn/bin/turnserver` before PATH, so after this script no PATH edit is needed.
# A host with `turnserver` already on PATH keeps working without it.
#
# What it does, and what it does not:
# - Downloads three source tarballs, pinned by version AND by SHA-256 (below). Each digest is
#   checked BEFORE the tarball is extracted, and a mismatch stops the script with the file named.
#   The digest is the check, not the URL. Never change a digest to match a download.
# - Builds OpenSSL and libevent as static libraries and coturn against them, all into the prefix.
#   The `turnserver` it produces links only system libraries (`otool -L` read on macOS).
# - Uses no sudo and no Homebrew. It installs only into the prefix, keeps its temporary files
#   under `<repo>/.cache/coturn-build/src/tmp` (TMPDIR, and coturn's configure edited off its
#   hard-coded /var/tmp), and refuses a prefix outside `<repo>/.cache/` (`.cache/` is in
#   `.gitignore`).
# - Leaves only the prefix and the checked tarballs (`.cache/coturn-build/dl`); the extracted
#   source tree is removed when the script exits.
# - Re-running it is cheap: if `<prefix>/bin/turnserver --version` already prints 4.19.2, it
#   exits 0 without building.
#
# Proven on macOS x86_64 (2026-11-26, Apple clang 21, macOS 26.2). Linux is unmeasured.
#
# pkg-config: REQUIRED, measured on this host on 2026-11-26. With no `pkg-config` (or `pkgconf`)
# on PATH, OpenSSL and libevent built, and coturn's configure stopped with
# `ERROR: pkg-config not found` (EXIT=1). So the script checks for it up front and refuses by name
# before it downloads anything. It is the one host tool here that macOS does not ship; on this host
# it is a user-local build (`~/.local/bin/pkg-config`, 0.29.2).

set -euo pipefail

COTURN_VERSION='4.19.2'
COTURN_URL="https://github.com/coturn/coturn/archive/refs/tags/${COTURN_VERSION}.tar.gz"
COTURN_FILE="coturn-${COTURN_VERSION}.tar.gz"
# Upstream publishes no checksum for the tag tarball. 47.1 G3(a) checked this tree against
# `git archive` of tag 4.19.2.
COTURN_SHA256='2c80e4dffd0eb410951ba469f5cf8bd9b4a0658afc72d816f5c519c0c988d75c'

OPENSSL_VERSION='4.1.0'
OPENSSL_URL="https://github.com/openssl/openssl/releases/download/openssl-${OPENSSL_VERSION}/openssl-${OPENSSL_VERSION}.tar.gz"
OPENSSL_FILE="openssl-${OPENSSL_VERSION}.tar.gz"
# Agrees with the release's own `.sha256` file.
OPENSSL_SHA256='50c17baf54cb008f6ce42d50deb4b28050a1aad711636cabd4b241c7e90cc2fd'

LIBEVENT_VERSION='2.1.13-stable'
LIBEVENT_URL="https://github.com/libevent/libevent/releases/download/release-${LIBEVENT_VERSION}/libevent-${LIBEVENT_VERSION}.tar.gz"
LIBEVENT_FILE="libevent-${LIBEVENT_VERSION}.tar.gz"
LIBEVENT_SHA256='f7e9383b8c0baa81b687e5b5eecc01beefaf1b19b64151d95ed61647fe7a315c'

die() {
  echo "build-coturn: $*" >&2
  exit 1
}

REPO="$(cd -P "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CACHE="${REPO}/.cache"

# --- the prefix, refused unless it lies under <repo>/.cache/ -----------------------------------
PREFIX_ARG="${1:-${CACHE}/coturn}"
case "$PREFIX_ARG" in
  /*) PREFIX="$PREFIX_ARG" ;;
  *) PREFIX="$(pwd)/${PREFIX_ARG}" ;;
esac
PREFIX="${PREFIX%/}"
# Checked by text before anything is created, so a refused prefix writes nothing.
case "/${PREFIX}/" in
  */../* | */./*) die "refusing prefix '${PREFIX_ARG}': it contains a '.' or '..' component" ;;
esac
case "$PREFIX" in
  "${CACHE}"/?*) ;;
  *) die "refusing prefix '${PREFIX_ARG}': it must lie under ${CACHE}/" ;;
esac

turnserver_version() {
  "$1/bin/turnserver" --version 2>/dev/null | head -n 1 || true
}

if [ -x "${PREFIX}/bin/turnserver" ] && turnserver_version "$PREFIX" | grep -q "$COTURN_VERSION"; then
  echo "build-coturn: ${PREFIX}/bin/turnserver is already coturn ${COTURN_VERSION}; nothing to build"
  turnserver_version "$PREFIX"
  exit 0
fi

# coturn's configure finds OpenSSL and libevent only through pkg-config (measured, see header).
if ! command -v pkg-config >/dev/null 2>&1; then
  die "pkg-config is not on PATH, and coturn's configure stops without it ('ERROR: pkg-config not found'). Install pkg-config (or pkgconf, which provides a pkg-config command) and run this script again."
fi

mkdir -p "$PREFIX"
# Checked again after creation, with symlinks resolved, so a link under .cache/ cannot lead out.
REAL_CACHE="$(cd -P "$CACHE" && pwd)"
REAL_PREFIX="$(cd -P "$PREFIX" && pwd)"
case "$REAL_PREFIX" in
  "${REAL_CACHE}"/?*) ;;
  *) die "refusing prefix '${PREFIX_ARG}': it resolves to ${REAL_PREFIX}, outside ${REAL_CACHE}/" ;;
esac

BUILD="${CACHE}/coturn-build"
DL="${BUILD}/dl"
SRC="${BUILD}/src"
mkdir -p "$DL"

if command -v shasum >/dev/null 2>&1; then
  sha256_of() { shasum -a 256 "$1" | cut -d ' ' -f 1; }
elif command -v sha256sum >/dev/null 2>&1; then
  sha256_of() { sha256sum "$1" | cut -d ' ' -f 1; }
else
  die "neither shasum nor sha256sum is on PATH, so no tarball can be checked"
fi

if command -v getconf >/dev/null 2>&1 && getconf _NPROCESSORS_ONLN >/dev/null 2>&1; then
  JOBS="$(getconf _NPROCESSORS_ONLN)"
else
  JOBS="$(sysctl -n hw.ncpu 2>/dev/null || echo 4)"
fi

# fetch <url> <file> <sha256>: download (once) and check the digest before anything reads it.
fetch() {
  local url="$1" file="$2" want="$3" got
  if [ ! -f "${DL}/${file}" ]; then
    echo "build-coturn: downloading ${url}"
    curl -fL --retry 3 -o "${DL}/${file}.part" "$url"
    mv "${DL}/${file}.part" "${DL}/${file}"
  fi
  got="$(sha256_of "${DL}/${file}")"
  if [ "$got" != "$want" ]; then
    # The file is removed so a re-run downloads again rather than trusting it.
    rm -f "${DL}/${file}"
    die "SHA-256 mismatch for ${file}: expected ${want}, got ${got}. Not extracted. The pinned digest is the check; do not change it to match a download."
  fi
  echo "build-coturn: ${file} sha256 ${got} (pinned)"
}

fetch "$OPENSSL_URL" "$OPENSSL_FILE" "$OPENSSL_SHA256"
fetch "$LIBEVENT_URL" "$LIBEVENT_FILE" "$LIBEVENT_SHA256"
fetch "$COTURN_URL" "$COTURN_FILE" "$COTURN_SHA256"

# The extracted sources are removed on exit, built or not. They carry upstream CI config
# (coturn's `.github/workflows/*.yml`), and `disclosure-gate.node.test.ts` walks the working
# tree by content rather than by `git ls-files`, so a left source tree reddens it and refuses the
# next commit. Measured 2026-11-26 (47.2-02). The checked tarballs in `dl/` are kept.
cleanup_sources() { rm -rf "$SRC"; }
trap cleanup_sources EXIT
rm -rf "$SRC"
mkdir -p "$SRC"
tar -xzf "${DL}/${OPENSSL_FILE}" -C "$SRC"
tar -xzf "${DL}/${LIBEVENT_FILE}" -C "$SRC"
tar -xzf "${DL}/${COTURN_FILE}" -C "$SRC"

# Temporary files stay under .cache/ too. The compilers and OpenSSL's build honour TMPDIR, and the
# directory goes with the sources on exit.
export TMPDIR="${SRC}/tmp"
mkdir -p "$TMPDIR"

# coturn's configure ignores TMPDIR: it picks /var/tmp (else /tmp) by hand for its probe programs
# (`Use TMP dir /var/tmp`, read in the 2026-11-26 build log). Its fallback is ".", the source tree,
# under .cache/. Both tests are turned off in the extracted copy, after the checksum, and the script
# stops if the text it edits is not there exactly once each.
COTURN_CONFIGURE="${SRC}/coturn-${COTURN_VERSION}/configure"
for probe in 'if [ -d /var/tmp ] ; then' 'elif [ -d /tmp ] ; then'; do
  [ "$(grep -cxF "$probe" "$COTURN_CONFIGURE")" = 1 ] ||
    die "coturn's configure no longer holds the line '${probe}' exactly once; its temp directory cannot be kept under .cache/"
done
sed -i.orig -e 's|^if \[ -d /var/tmp \] ; then$|if false ; then|' \
  -e 's|^elif \[ -d /tmp \] ; then$|elif false ; then|' "$COTURN_CONFIGURE"

export PKG_CONFIG_PATH="${PREFIX}/lib/pkgconfig"
export CPPFLAGS="-I${PREFIX}/include"
export LDFLAGS="-L${PREFIX}/lib"

echo "build-coturn: OpenSSL ${OPENSSL_VERSION}"
(
  cd "${SRC}/openssl-${OPENSSL_VERSION}"
  ./Configure --prefix="$PREFIX" --openssldir="${PREFIX}/ssl" --libdir=lib no-shared no-tests
  make -j"$JOBS"
  make install_sw
)

echo "build-coturn: libevent ${LIBEVENT_VERSION}"
(
  cd "${SRC}/libevent-${LIBEVENT_VERSION}"
  ./configure --prefix="$PREFIX" --disable-shared --disable-samples
  make -j"$JOBS"
  make install
)

echo "build-coturn: coturn ${COTURN_VERSION}"
(
  cd "${SRC}/coturn-${COTURN_VERSION}"
  ./configure --prefix="$PREFIX"
  make -j"$JOBS"
  make install
)

VERSION_LINE="$(turnserver_version "$PREFIX")"
case "$VERSION_LINE" in
  *"$COTURN_VERSION"*) ;;
  *) die "built ${PREFIX}/bin/turnserver, but --version printed '${VERSION_LINE}', not ${COTURN_VERSION}" ;;
esac
echo "build-coturn: built ${PREFIX}/bin/turnserver"
echo "$VERSION_LINE"
