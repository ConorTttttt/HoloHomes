#!/usr/bin/env bash
# Packages a supervised Alpha distribution from a canonical build (docs/RELEASE_PROCESS.md):
#
#   bash scripts/package-alpha.sh <canonical build dir, e.g. dist> <output dir>
#
# The build directory is what `npm run build:canonical` writes (or the CI artefact
# holohomes-canonical-<commit>): holo_airbnb.happ, rentals.dna, holohomes-manifest.json,
# build-info.json and SHA256SUMS. Nothing is rebuilt. The package holds the hApp, the DNA, the
# manifest, build information, the Unyt version and digests, and the tester and operator
# documents, with a SHA256SUMS over all of it.
#
# The Unyt hApp is not included: it is fetched from Unyt's own release and sha256-checked by
# `npm run fetch -w unyt` (licence: docs/ALPHA_OPERATOR_GUIDE.md). Holochain is not included.
# The package never holds keys, credentials, connection files, conductor data or personal paths;
# the script fails if it finds any.
#
# This prepares files for a supervised test. It publishes nothing, tags nothing and merges nothing.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD="${1:?usage: package-alpha.sh <canonical build dir> <output dir>}"
OUT="${2:?usage: package-alpha.sh <canonical build dir> <output dir>}"
BUILD="$(cd "$BUILD" && pwd)"
fail() { echo "package-alpha: $*" >&2; exit 1; }

for f in holo_airbnb.happ rentals.dna holohomes-manifest.json build-info.json SHA256SUMS; do
  [ -f "$BUILD/$f" ] || fail "$BUILD has no $f: run npm run build:canonical first"
done
(cd "$BUILD" && sha256sum --check --quiet SHA256SUMS) || fail "$BUILD/SHA256SUMS does not match its files"

# Everything below is read from the manifest and checked against the files and the repository.
read -r VERSION COMMIT MODIFIED DNA HAPP_SHA DNA_SHA CONDUCTOR BUILD_CONFIG < <(node -e '
  const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  console.log([m.application.version, m.source.commit, m.source.modified, m.dna.hash, m.happ.sha256, m.dna.sha256, m.supportedConductor.holochain, m.buildConfig.id].join(" "));
' "$BUILD/holohomes-manifest.json")
# Only the canonical Alpha 1 identity is ever packaged: never an experimental DNA (scripts/dna-identity.mjs).
if [ -n "${HH_DNA_IDENTITY_FILE:-}" ] || [ -e "$ROOT/release/experimental/ACTIVE" ]; then
  fail "an experimental DNA identity is declared (HH_DNA_IDENTITY_FILE or release/experimental/ACTIVE): experimental builds are never packaged"
fi
CANONICAL="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).dnaHash)' "$ROOT/release/dna-identity.json")"
[ "$DNA" = "$CANONICAL" ] || fail "the build's DNA $DNA is not the canonical $CANONICAL (release/dna-identity.json)"
[ "$(sha256sum < "$BUILD/holo_airbnb.happ" | cut -d' ' -f1)" = "$HAPP_SHA" ] || fail "holo_airbnb.happ is not the hApp the manifest describes"
[ "$(sha256sum < "$BUILD/rentals.dna" | cut -d' ' -f1)" = "$DNA_SHA" ] || fail "rentals.dna is not the DNA the manifest describes"
[ "$MODIFIED" = "false" ] || fail "the build was made from a modified checkout (source.modified=$MODIFIED)"
[ "$CONDUCTOR" = "0.7.1" ] || fail "the manifest says it supports Holochain $CONDUCTOR; Alpha 1 runs on 0.7.1 (rebuild with the canonical toolchain)"
[ "$VERSION" = "$(node -p 'require(process.argv[1]).version' "$ROOT/package.json")" ] || fail "manifest version $VERSION differs from package.json"

NAME="holohomes-$VERSION"
PKG="$OUT/$NAME"
[ ! -e "$PKG" ] || fail "$PKG exists: choose a new output directory (nothing is overwritten)"
mkdir -p "$PKG/artefacts" "$PKG/docs"

cp "$BUILD/holo_airbnb.happ" "$BUILD/rentals.dna" "$BUILD/holohomes-manifest.json" "$BUILD/build-info.json" "$PKG/artefacts/"
cp "$ROOT/release/dna-identity.json" "$PKG/artefacts/"
for d in ALPHA_TESTER_GUIDE ALPHA_OPERATOR_GUIDE PHYSICAL_NETWORK_TEST ALPHA_TEST_CHECKLIST TROUBLESHOOTING KNOWN_LIMITATIONS; do
  cp "$ROOT/docs/$d.md" "$PKG/docs/"
done
cp "$ROOT/docs/releases/v$VERSION.md" "$PKG/RELEASE_NOTES.md"

# Unyt: version and digests only (fetched by each machine from Unyt's release).
pin() { grep -E "^$1=" "$ROOT/unyt/devnet/fetch-unyt.sh" | cut -d'"' -f2; }
cat > "$PKG/artefacts/unyt-requirements.json" <<EOF
{
  "schema": "holohomes-unyt-requirements/1",
  "unyt": {
    "release": "https://github.com/unytco/unyt-sandbox/releases/tag/$(pin UNYT_TAG)",
    "tag": "$(pin UNYT_TAG)",
    "files": {
      "unyt.happ": "$(pin HAPP_SHA256)",
      "alliance.dna": "$(pin DNA_SHA256)"
    },
    "smartAgreementLibrary": { "repository": "$(pin LIBRARY_REPO)", "commit": "$(pin LIBRARY_COMMIT)" },
    "licences": { "unyt-app (unyt.happ)": "FSL-1.1-ALv2", "unyt-sandbox": "Apache-2.0", "smart_agreement_library": "MIT" },
    "retrieval": "npm run fetch -w unyt (downloads the release files and refuses any whose sha256 differs)",
    "bundled": false
  },
  "holochain": { "version": "$CONDUCTOR", "obtain": "nix develop (flake.nix pins holochain-$CONDUCTOR), or scripts/install-holochain-0.7.1.sh" },
  "node": { "version": ">=24" },
  "source": { "repository": "https://github.com/ConorTttttt/HoloHomes", "commit": "$COMMIT" }
}
EOF

cat > "$PKG/README.txt" <<EOF
HoloHomes $VERSION: supervised test distribution

FOR A SUPERVISED TEST NETWORK ONLY. HHT test credits have no monetary value. The escrow
executor is a trusted test service run by the operator.

Contents
  artefacts/holo_airbnb.happ        the HoloHomes hApp (sha256 $HAPP_SHA)
  artefacts/rentals.dna             its DNA (identity $DNA)
  artefacts/holohomes-manifest.json build manifest: source commit, toolchain, every zome's sha256
  artefacts/build-info.json         when and where it was built (not part of what is verified)
  artefacts/dna-identity.json       the canonical DNA identity this build must have
  artefacts/unyt-requirements.json  the Unyt release and digests every machine fetches
  docs/                             tester guide, operator guide, physical test, checklist,
                                    troubleshooting, known limitations
  RELEASE_NOTES.md                  draft release notes
  SHA256SUMS                        sha256 of every file above

Check it first:   sha256sum -c SHA256SUMS
Source commit:    $COMMIT  (https://github.com/ConorTttttt/HoloHomes)
Build config:     $BUILD_CONFIG
Runs on:          Holochain $CONDUCTOR, Node.js 24, Unyt $(pin UNYT_TAG)

Start with docs/ALPHA_OPERATOR_GUIDE.md (operator) or docs/ALPHA_TESTER_GUIDE.md (host, guest).
EOF

# Nothing private may be in the package: keys, credentials, connection files, conductor data,
# keystores, or paths from the machine that made it.
if find "$PKG" \( -name 'devnet.json' -o -name '*.sqlite*' -o -name 'lair*' -o -name '*.key' -o -name '*.pem' -o -name 'holohomes-node.json' -o -name 'network.json' -o -path '*/conductor/*' -o -path '*/ks/*' \) | grep -q .; then
  fail "refusing to package private files: $(find "$PKG" \( -name 'devnet.json' -o -name '*.sqlite*' -o -name 'network.json' \) | head -3)"
fi
if grep -rIlE 'privateKey|capSecret|signingKey|BEGIN [A-Z ]*PRIVATE KEY|passphrase' "$PKG" | grep -v '/docs/\|RELEASE_NOTES.md' | grep -q .; then
  fail "a packaged file names private key material"
fi
if grep -rIlE "$HOME|/home/[a-z]|/Users/[A-Za-z]" "$PKG" | grep -q .; then
  fail "a packaged file contains a personal path: $(grep -rIlE "$HOME|/home/[a-z]|/Users/[A-Za-z]" "$PKG" | head -3)"
fi

(cd "$PKG" && find . -type f ! -name SHA256SUMS -printf '%P\n' | LC_ALL=C sort | xargs sha256sum > SHA256SUMS)

# Same inputs, same tarball: fixed order, owner and times (the source commit's time).
EPOCH="$(git -C "$ROOT" log -1 --format=%ct "$COMMIT" 2>/dev/null || echo 0)"
tar --sort=name --owner=0 --group=0 --numeric-owner --mtime="@$EPOCH" --format=gnu -C "$OUT" -cf - "$NAME" | gzip -n -9 > "$OUT/$NAME.tar.gz"
(cd "$OUT" && sha256sum "$NAME.tar.gz" > "$NAME.tar.gz.sha256")

echo "packaged $NAME"
echo "  hApp       $HAPP_SHA"
echo "  DNA        $DNA"
echo "  commit     $COMMIT"
echo "  tarball    $OUT/$NAME.tar.gz ($(cut -d' ' -f1 < "$OUT/$NAME.tar.gz.sha256"))"
