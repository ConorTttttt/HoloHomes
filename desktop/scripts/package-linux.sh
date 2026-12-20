#!/usr/bin/env bash
# Packages local Linux x86_64 desktop artefacts for HoloHomes:
#   1. Portable bundle directory + .tar.gz + .sha256
#   2. Installable .deb package + .sha256 (via fakeroot dpkg-deb)
#
# Guardrails:
#   - Refuses to package an experimental DNA unless --experimental-local is passed explicitly.
#   - NEVER bundles unyt.happ (FSL-1.1-ALv2); Unyt is fetched & SHA-256 verified on first run.
#   - NEVER bundles sourcemaps (.map), keys, passphrases, network.json, or personal paths.
#   - Does NOT publish any release or upload any binary.
set -euo pipefail
umask 022

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DESKTOP_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$DESKTOP_DIR/.." && pwd)"

EXPERIMENTAL_LOCAL=0
HAPP_DIR="$REPO_ROOT/dist"
OUT_DIR="$DESKTOP_DIR/dist-packages"
ELECTRON_ZIP="${ELECTRON_ZIP:-}"

while [ $# -gt 0 ]; do
  case "$1" in
    --experimental-local)
      EXPERIMENTAL_LOCAL=1
      shift
      ;;
    --happ-dir)
      HAPP_DIR="$(cd "${2:?--happ-dir requires a path}" && pwd)"
      shift 2
      ;;
    --out-dir)
      OUT_DIR="$(mkdir -p "${2:?--out-dir requires a path}" && cd "$2" && pwd)"
      shift 2
      ;;
    --electron-zip)
      ELECTRON_ZIP="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
      shift 2
      ;;
    *)
      echo "package-linux: unknown argument '$1'" >&2
      exit 1
      ;;
  esac
done

fail() { echo "package-linux: $*" >&2; exit 1; }

# 1. Experimental identity guardrail (mirrors scripts/package-alpha.sh)
ACTIVE_EXP_FILE="$REPO_ROOT/release/experimental/ACTIVE"
IS_EXPERIMENTAL=0
DNA_IDENTITY_SRC="$REPO_ROOT/release/dna-identity.json"
if [ -e "$ACTIVE_EXP_FILE" ] || [ -n "${HH_DNA_IDENTITY_FILE:-}" ]; then
  if [ "$EXPERIMENTAL_LOCAL" -ne 1 ]; then
    fail "an experimental DNA identity is active ($ACTIVE_EXP_FILE). Canonical desktop packaging refuses experimental builds; pass --experimental-local for an authorised local experimental test artefact."
  fi
  IS_EXPERIMENTAL=1
  REL_ID="$(head -n 1 "$ACTIVE_EXP_FILE" | tr -d '[:space:]')"
  DNA_IDENTITY_SRC="$REPO_ROOT/$REL_ID"
fi
[ -f "$DNA_IDENTITY_SRC" ] || fail "missing DNA identity file: $DNA_IDENTITY_SRC"

MEDIA_IDENTITY_SRC="$REPO_ROOT/release/experimental/shared-media-dna-identity.json"

BASE_VERSION="$(node -p "require('$DESKTOP_DIR/package.json').version")"
if [ "$IS_EXPERIMENTAL" -eq 1 ]; then
  PKG_VERSION="${BASE_VERSION}-experimental"
  DEB_VERSION="${BASE_VERSION//-/\~}+experimental"
else
  PKG_VERSION="$BASE_VERSION"
  DEB_VERSION="${BASE_VERSION//-/\~}"
fi

if [ "$IS_EXPERIMENTAL" -eq 1 ]; then
  MENU_NAME="HoloHomes (Experimental)"
  MENU_COMMENT="Experimental local test build. Test network only: HHT test credits have no monetary value."
else
  MENU_NAME="HoloHomes"
  MENU_COMMENT="Peer-to-peer accommodation marketplace powered by Holochain and Unyt"
fi

# 2. Verify required built inputs
[ -f "$REPO_ROOT/ui/dist/index.html" ] || fail "ui/dist/index.html missing; run npm run build -w ui"
[ -f "$DESKTOP_DIR/dist/main.cjs" ] || fail "desktop/dist/main.cjs missing; run npm run build:main"
[ -f "$DESKTOP_DIR/dist/preload.cjs" ] || fail "desktop/dist/preload.cjs missing; run npm run build:main"
[ -f "$HAPP_DIR/holo_airbnb.happ" ] || fail "holo_airbnb.happ missing in $HAPP_DIR"
[ -f "$HAPP_DIR/holohomes-manifest.json" ] || fail "holohomes-manifest.json missing in $HAPP_DIR"

# Verify rentals hApp SHA-256 against manifest & expected identity
RENTALS_SHA="$(sha256sum < "$HAPP_DIR/holo_airbnb.happ" | cut -d' ' -f1)"
node -e '
  const fs = require("fs");
  const manifest = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const identity = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
  const actualSha = process.argv[3];
  if (manifest.happ?.sha256 !== actualSha) throw new Error(`holo_airbnb.happ sha256 mismatch: manifest ${manifest.happ?.sha256} vs actual ${actualSha}`);
  if (manifest.dna?.hash !== identity.dnaHash) throw new Error(`holo_airbnb.happ DNA hash mismatch: manifest ${manifest.dna?.hash} vs identity ${identity.dnaHash}`);
  console.log("ok      verified rentals bundle", identity.dnaHash, actualSha.slice(0, 12) + "...");
' "$HAPP_DIR/holohomes-manifest.json" "$DNA_IDENTITY_SRC" "$RENTALS_SHA"

HAS_MEDIA=0
if [ -f "$HAPP_DIR/holo_airbnb_media.happ" ] && [ -f "$HAPP_DIR/media-manifest.json" ] && [ -f "$MEDIA_IDENTITY_SRC" ]; then
  MEDIA_SHA="$(sha256sum < "$HAPP_DIR/holo_airbnb_media.happ" | cut -d' ' -f1)"
  node -e '
    const fs = require("fs");
    const manifest = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const identity = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
    const actualSha = process.argv[3];
    if (manifest.combinedHapp?.sha256 !== actualSha) throw new Error(`holo_airbnb_media.happ sha256 mismatch`);
    if (manifest.dna?.hash !== identity.dnaHash) throw new Error(`media DNA hash mismatch`);
    console.log("ok      verified combined media bundle", identity.dnaHash, actualSha.slice(0, 12) + "...");
  ' "$HAPP_DIR/media-manifest.json" "$MEDIA_IDENTITY_SRC" "$MEDIA_SHA"
  HAS_MEDIA=1
fi

# 3. Locate Holochain 0.7.1+ binary
HC_BIN="$(bash "$REPO_ROOT/scripts/resolve-holochain.sh")"
HC_VER="$("$HC_BIN" --version)"
echo "ok      using runtime $HC_BIN ($HC_VER)"

# 4. Locate Electron 45.2.3 zip
if [ -z "$ELECTRON_ZIP" ]; then
  CANDIDATE="$(find /mnt/holochain/electron-cache -name 'electron-v45.2.3-linux-x64.zip' -print -quit 2>/dev/null || true)"
  if [ -n "$CANDIDATE" ]; then
    ELECTRON_ZIP="$CANDIDATE"
  fi
fi
[ -f "$ELECTRON_ZIP" ] || fail "electron-v45.2.3-linux-x64.zip not found (set ELECTRON_ZIP)"
echo "ok      using Electron archive $ELECTRON_ZIP"

# 5. Stage under /mnt (desktop/.pack-stage)
STAGE="$DESKTOP_DIR/.pack-stage"
rm -rf "$STAGE"
mkdir -p "$STAGE/app" "$STAGE/deb" "$OUT_DIR"
trap 'rm -rf "$STAGE"' EXIT

APP_DIR="$STAGE/app"
if command -v unzip >/dev/null 2>&1; then
  unzip -q "$ELECTRON_ZIP" -d "$APP_DIR"
else
  python3 -c '
import zipfile, sys, os
with zipfile.ZipFile(sys.argv[1]) as z:
    for info in z.infolist():
        dest = z.extract(info, sys.argv[2])
        mode = info.external_attr >> 16
        if mode:
            os.chmod(dest, mode)
' "$ELECTRON_ZIP" "$APP_DIR"
fi

# Ensure chrome-sandbox and electron binary are executable
mv "$APP_DIR/electron" "$APP_DIR/holohomes-desktop-bin"
chmod 0755 "$APP_DIR/holohomes-desktop-bin"
[ -f "$APP_DIR/chrome-sandbox" ] && chmod 0755 "$APP_DIR/chrome-sandbox"

# Remove Electron default_app.asar if present
rm -f "$APP_DIR/resources/default_app.asar"

# Install Electron app entrypoint (no sourcemaps!)
mkdir -p "$APP_DIR/resources/app"
cp "$DESKTOP_DIR/dist/main.cjs" "$APP_DIR/resources/app/main.cjs"
cp "$DESKTOP_DIR/dist/preload.cjs" "$APP_DIR/resources/app/preload.cjs"
cat > "$APP_DIR/resources/app/package.json" <<EOF
{
  "name": "holohomes-desktop",
  "version": "$PKG_VERSION",
  "productName": "HoloHomes",
  "main": "main.cjs",
  "private": true
}
EOF

# Install HoloHomes resources (bundles, UI, Holochain runtime, icons, licences)
RES="$APP_DIR/resources/holohomes"
mkdir -p "$RES/ui/dist" "$RES/bundles" "$RES/bin" "$RES/icons" "$RES/LICENSES"
cp -a "$REPO_ROOT/ui/dist/." "$RES/ui/dist/"
cp "$HAPP_DIR/holo_airbnb.happ" "$HAPP_DIR/holohomes-manifest.json" "$RES/bundles/"
cp "$DNA_IDENTITY_SRC" "$RES/bundles/rentals-dna-identity.json"
if [ "$HAS_MEDIA" -eq 1 ]; then
  cp "$HAPP_DIR/holo_airbnb_media.happ" "$HAPP_DIR/media-manifest.json" "$RES/bundles/"
  cp "$MEDIA_IDENTITY_SRC" "$RES/bundles/media-dna-identity.json"
fi
install -m 0755 "$HC_BIN" "$RES/bin/holochain"

# Icons
cp "$DESKTOP_DIR/assets/icon.svg" "$RES/icons/icon.svg"
cp "$DESKTOP_DIR/assets/icons/"holohomes-*.png "$RES/icons/"

# Licences & notices (explicitly document Unyt non-bundled retrieval)
[ -f "$APP_DIR/LICENSE" ] && cp "$APP_DIR/LICENSE" "$RES/LICENSES/ELECTRON-LICENSE.txt"
[ -f "$APP_DIR/LICENSES.chromium.html" ] && cp "$APP_DIR/LICENSES.chromium.html" "$RES/LICENSES/LICENSES.chromium.html"
cat > "$RES/LICENSES/HOLOCHAIN-CAL-1.0-NOTICE.txt" <<'EOF'
Holochain conductor (bin/holochain) is licensed under the Cryptographic Autonomy License 1.0 (CAL-1.0).
Source and license text: https://github.com/holochain/holochain
This local test package bundles an unmodified Holochain 0.7.1 executable. Confirm CAL-1.0 compliance
(including source-offer and user-data portability obligations) before any public distribution.
EOF
cat > "$RES/LICENSES/UNYT-FSL-NOTICE.txt" <<'EOF'
Unyt (unyt.happ, v1.0.0-dev.1) is NOT bundled in this package.
Unyt is licensed under FSL-1.1-ALv2 (https://github.com/unytco/unyt-app).
HoloHomes downloads the pinned release asset on first run and verifies its SHA-256 digest
(e8a283195718bbad94d746ab31cf9a67d452f593ebb67bd8697c36d9aaf72dcd) before allowing use.
EOF

# Package metadata read by runtime-resolver.ts
GIT_COMMIT="$(git -C "$REPO_ROOT" rev-parse --short=12 HEAD)"
BUILD_EPOCH="$(git -C "$REPO_ROOT" log -1 --format=%ct HEAD)"
BUILD_TIME="$(date -u -d "@$BUILD_EPOCH" +%Y-%m-%dT%H:%M:%SZ)"
node -e '
  const fs = require("fs");
  const id = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const meta = {
    schema: "holohomes-desktop-meta/1",
    name: "HoloHomes",
    version: process.argv[2],
    experimental: process.argv[3] === "1",
    commit: process.argv[4],
    builtAt: process.argv[5],
    holochainVersion: process.argv[6],
    rentalsDnaHash: id.dnaHash,
    rentalsDnaVersion: id.dnaVersion ?? "unknown",
    mediaIncluded: process.argv[7] === "1",
    unytBundled: false,
    unytTag: "v1.0.0-dev.1"
  };
  fs.writeFileSync(process.argv[8], JSON.stringify(meta, null, 2));
' "$DNA_IDENTITY_SRC" "$PKG_VERSION" "$IS_EXPERIMENTAL" "$GIT_COMMIT" "$BUILD_TIME" "$HC_VER" "$HAS_MEDIA" "$RES/app-meta.json"

# Launcher wrapper: uses SUID chrome-sandbox when installed root-owned with +s;
# otherwise falls back to --no-sandbox for unprivileged extracted portable folders
# on Ubuntu AppArmor systems without unprivileged user namespaces.
cat > "$APP_DIR/holohomes-desktop" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
SOURCE="${BASH_SOURCE[0]}"
while [ -h "$SOURCE" ]; do
  DIR="$(cd -P "$(dirname "$SOURCE")" && pwd)"
  SOURCE="$(readlink "$SOURCE")"
  [[ "$SOURCE" != /* ]] && SOURCE="$DIR/$SOURCE"
done
APP_DIR="$(cd -P "$(dirname "$SOURCE")" && pwd)"
SANDBOX="$APP_DIR/chrome-sandbox"
EXTRA_ARGS=()
if [ -f "$SANDBOX" ] && [ "$(stat -c '%u:%a' "$SANDBOX" 2>/dev/null || echo '')" != "0:4755" ]; then
  EXTRA_ARGS+=("--no-sandbox")
fi
exec "$APP_DIR/holohomes-desktop-bin" "${EXTRA_ARGS[@]}" "$@"
EOF
chmod 0755 "$APP_DIR/holohomes-desktop"

# 6. Mandatory hygiene audit
echo "audit   checking staged package contents..."
if find "$APP_DIR" \( -name 'unyt.happ' -o -name 'devnet.json' -o -name 'network.json' -o -name '*.sqlite*' -o -name 'lair*' -o -name '*.key' -o -name '*.pem' -o -name '*.map' \) | grep -q .; then
  find "$APP_DIR" \( -name 'unyt.happ' -o -name 'devnet.json' -o -name 'network.json' -o -name '*.sqlite*' -o -name 'lair*' -o -name '*.key' -o -name '*.pem' -o -name '*.map' \) >&2
  fail "hygiene audit failed: forbidden file present in staged package"
fi
# Personal or build-machine paths: any home directory, this builder's HOME and the checkout itself.
PATH_PATTERN="/home/[A-Za-z0-9._-]+/|/Users/[A-Za-z]|$(printf '%s' "$HOME" | sed 's/[.[\*^$()+?{|]/\\&/g')|$(printf '%s' "$REPO_ROOT" | sed 's/[.[\*^$()+?{|]/\\&/g')"
AUDIT_PATHS=("$APP_DIR/resources/app" "$APP_DIR/resources/holohomes/app-meta.json" "$APP_DIR/resources/holohomes/ui")
if grep -rIlE "$PATH_PATTERN" "${AUDIT_PATHS[@]}" 2>/dev/null | grep -q .; then
  grep -rIoE "$PATH_PATTERN" "${AUDIT_PATHS[@]}" | sort | uniq -c | head -20 >&2
  fail "hygiene audit failed: a personal or build-machine path was found in staged resources"
fi
echo "ok      hygiene audit passed (no unyt.happ, no sourcemaps, no secrets, no home or checkout paths)"

# 7. Output 1: Portable directory + .tar.gz + .sha256
PORTABLE_NAME="holohomes-desktop-${PKG_VERSION}-linux-x64"
PORTABLE_DIR="$OUT_DIR/$PORTABLE_NAME"
rm -rf "$PORTABLE_DIR"
cp -a "$APP_DIR" "$PORTABLE_DIR"
tar --sort=name --owner=0 --group=0 --numeric-owner --mtime="@$BUILD_EPOCH" -C "$OUT_DIR" -cf - "$PORTABLE_NAME" | gzip -n -6 > "$OUT_DIR/${PORTABLE_NAME}.tar.gz"
(cd "$OUT_DIR" && sha256sum "${PORTABLE_NAME}.tar.gz" > "${PORTABLE_NAME}.tar.gz.sha256")
echo "ok      portable tarball: $OUT_DIR/${PORTABLE_NAME}.tar.gz"

# 8. Output 2: Installable Debian package (.deb) + .sha256
DEB_ROOT="$STAGE/deb"
mkdir -p "$DEB_ROOT/opt/holohomes-desktop" \
         "$DEB_ROOT/usr/bin" \
         "$DEB_ROOT/usr/share/applications" \
         "$DEB_ROOT/usr/share/icons/hicolor/scalable/apps" \
         "$DEB_ROOT/DEBIAN"
cp -a "$APP_DIR/." "$DEB_ROOT/opt/holohomes-desktop/"
chmod 4755 "$DEB_ROOT/opt/holohomes-desktop/chrome-sandbox"
ln -s /opt/holohomes-desktop/holohomes-desktop "$DEB_ROOT/usr/bin/holohomes-desktop"

cat > "$DEB_ROOT/usr/share/applications/holohomes-desktop.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=$MENU_NAME
GenericName=Decentralised Accommodation Marketplace
Comment=$MENU_COMMENT
Exec=/usr/bin/holohomes-desktop %U
Icon=holohomes-desktop
Terminal=false
Categories=Network;Utility;
StartupWMClass=HoloHomes
EOF

cp "$DESKTOP_DIR/assets/icon.svg" "$DEB_ROOT/usr/share/icons/hicolor/scalable/apps/holohomes-desktop.svg"
for s in 16 32 48 128 256 512; do
  mkdir -p "$DEB_ROOT/usr/share/icons/hicolor/${s}x${s}/apps"
  cp "$DESKTOP_DIR/assets/icons/holohomes-${s}.png" "$DEB_ROOT/usr/share/icons/hicolor/${s}x${s}/apps/holohomes-desktop.png"
done

INSTALLED_KB="$(find "$DEB_ROOT/opt" "$DEB_ROOT/usr" -type f -printf '%s\n' | awk '{s+=$1} END {print int((s+1023)/1024)}')"
cat > "$DEB_ROOT/DEBIAN/control" <<EOF
Package: holohomes-desktop
Version: $DEB_VERSION
Section: net
Priority: optional
Architecture: amd64
Installed-Size: $INSTALLED_KB
Depends: libgtk-3-0t64 | libgtk-3-0, libnss3, libasound2t64 | libasound2, libsecret-1-0, libgbm1, libxss1
Recommends: gnome-keyring | kwalletd5 | kwallet6
Maintainer: HoloHomes Developers <dev@holohomes.local>
Description: HoloHomes peer-to-peer accommodation marketplace (local alpha)
 Desktop application bundling the HoloHomes production interface, Electron
 shell, Holochain 0.7.1 runtime, and verified HoloHomes hApp bundles.
 The Unyt wallet component (FSL-1.1-ALv2) is fetched and SHA-256 verified on
 first run. Test network only; HHT test credits have no monetary value.
EOF

DEB_FILE="$OUT_DIR/holohomes-desktop_${DEB_VERSION}_amd64.deb"
fakeroot dpkg-deb --root-owner-group -Zxz --build "$DEB_ROOT" "$DEB_FILE" >/dev/null
(cd "$OUT_DIR" && sha256sum "$(basename "$DEB_FILE")" > "$(basename "$DEB_FILE").sha256")
echo "ok      debian package:   $DEB_FILE"

ls -lh "$OUT_DIR"
