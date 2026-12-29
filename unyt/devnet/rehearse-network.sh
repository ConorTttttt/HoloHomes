#!/usr/bin/env bash
# One-machine rehearsal of the multi-machine procedure (docs/NETWORK_TOPOLOGY.md) with the canonical
# artefacts: an operator and two participants as separate `network-node.ts` processes, each with its
# own conductor, data directory and connection file, on a new network; a paid escrow booking between
# them through their connection files only; a participant restart that must keep its agent key; and
# the refusals that keep a node off a network of another build.
#
#   bash unyt/devnet/rehearse-network.sh <new rehearsal directory>
#
# HH_DIST          canonical build directory (default ./dist: holo_airbnb.happ + holohomes-manifest.json)
# HH_WRONG_HAPP    optional: another build's hApp, which must be refused by join and by the operator
# HH_OLD_NETWORK   optional: an operator data directory from an earlier network; the operator must
#                  refuse it without changing it (checked by listing every file before and after)
# HH_OLD_PARTICIPANT  optional: a participant data directory from an earlier network; a COPY of it
#                  must be refused (the original is only read)
# HH_REHEARSAL_PORT   bootstrap/relay port on 127.0.0.1 (default 47399)
#
# Starts conductors: run it under a memory cap (docs/MULTI_CONDUCTOR_TESTING.md). It stops only the
# processes it started.
set -u
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
U="$REPO/unyt"
R="${1:?usage: rehearse-network.sh <new rehearsal directory>}"
if [ -e "$R" ] && [ -n "$(ls -A "$R" 2>/dev/null)" ]; then echo "$R exists and is not empty: give a new directory (nothing is deleted)"; exit 2; fi
mkdir -p "$R"; R="$(cd "$R" && pwd)"
DIST="$(cd "${HH_DIST:-$REPO/dist}" && pwd)"
HAPP="$DIST/holo_airbnb.happ"; MANIFEST="$DIST/holohomes-manifest.json"
PORT="${HH_REHEARSAL_PORT:-47399}"
cd "$U"
pids=()
cleanup() { for p in "${pids[@]}"; do kill -TERM "$p" 2>/dev/null; done; sleep 5; for p in "${pids[@]}"; do kill -KILL "$p" 2>/dev/null; done; }
trap cleanup EXIT
fail() { echo "REHEARSAL FAILED: $*"; exit 1; }
json() { node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const v=process.argv[2].split(".").reduce((o,k)=>o?.[k],j);console.log(typeof v==="object"?JSON.stringify(v):v)' "$1" "$2"; }

waitline() { # file regex timeout_s: waits for a log line (observable state), failing on timeout or exit
  local t=0
  until grep -qE "$2" "$1" 2>/dev/null; do
    sleep 1; t=$((t+1))
    if [ $t -ge "$3" ]; then echo "TIMEOUT waiting for /$2/ in $1"; tail -20 "$1"; exit 1; fi
  done
  echo "[$(date +%T)] $(grep -E "$2" "$1" | tail -1)"
}
refused() { # label log regex command...: the command must fail, printing regex
  local label="$1" log="$2" re="$3"; shift 3
  if "$@" >"$log" 2>&1; then fail "$label was not refused"; fi
  grep -qE "$re" "$log" || { tail -5 "$log"; fail "$label failed without the expected message /$re/"; }
  echo "refused as expected ($label): $(grep -oE "$re[^.]*" "$log" | head -1)"
}
snapshot() { find "$1" -type f -printf '%P %s %T@\n' | sort | sha256sum | cut -c1-16; }

t0=$(date +%s)
echo "rehearsal in $R with $HAPP"
node "$REPO/scripts/release.mjs" verify-artefacts --happ "$HAPP" --manifest "$MANIFEST" --identity || fail "the distributed artefacts are not canonical"

# Preflight before each node starts, as the supervised test does (docs/PHYSICAL_NETWORK_TEST.md).
node devnet/preflight.ts --role operator --happ "$HAPP" --manifest "$MANIFEST" --data "$R/op" --listen 127.0.0.1:$PORT > "$R/preflight-operator.log" 2>&1 \
  || { cat "$R/preflight-operator.log"; fail "operator preflight"; }
echo "operator preflight: $(tail -1 "$R/preflight-operator.log")"
node devnet/network-node.ts operator --listen 127.0.0.1:$PORT --public-url http://127.0.0.1:$PORT --data "$R/op" --happ "$HAPP" --manifest "$MANIFEST" > "$R/op.log" 2>&1 & OP=$!; pids+=($OP)
waitline "$R/op.log" 'network ready' 400
NET="$R/op/network.json"
[ "$(json "$NET" schema)" = 2 ] || fail "network.json schema"
[ "$(json "$NET" holohomes.happSha256)" = "$(json "$MANIFEST" happ.sha256)" ] || fail "network.json hApp checksum is not the manifest's"
[ "$(json "$NET" holohomes.dnaIdentity)" = "$(node "$REPO/scripts/dna-identity.mjs" --field dnaHash)" ] || fail "network.json DNA identity is not canonical"
[ "$(json "$NET" holohomes.verified)" = true ] || fail "network.json does not record a verified hApp"
[ "$(grep -c -iE 'secret|signingKey|privateKey|capSecret' "$NET")" = 0 ] || fail "network.json holds secret-looking fields"
echo "network.json: schema 2, hApp $(json "$NET" holohomes.happSha256 | cut -c1-16)…, DNA identity $(json "$NET" holohomes.dnaIdentity), cell DNA on this network $(json "$NET" holohomesDnaHash), seed $(json "$NET" networkSeed); no secrets"

node devnet/preflight.ts --role host --network "$NET" --happ "$HAPP" --data "$R/host" > "$R/preflight-host.log" 2>&1 \
  || { cat "$R/preflight-host.log"; fail "host preflight"; }
echo "host preflight: $(tail -1 "$R/preflight-host.log")"
node devnet/network-node.ts join --network "$NET" --name host --data "$R/host" --connection-file "$R/host/devnet.json" --happ "$HAPP" --example-listing > "$R/host.log" 2>&1 & pids+=($!)
waitline "$R/host.log" 'connection file for this machine' 600
node devnet/preflight.ts --role guest --network "$NET" --happ "$HAPP" --data "$R/guest" > "$R/preflight-guest.log" 2>&1 \
  || { cat "$R/preflight-guest.log"; fail "guest preflight"; }
echo "guest preflight: $(tail -1 "$R/preflight-guest.log")"
node devnet/network-node.ts join --network "$NET" --name guest --data "$R/guest" --connection-file "$R/guest/devnet.json" --happ "$HAPP" > "$R/guest.log" 2>&1 & GUEST=$!; pids+=($GUEST)
waitline "$R/guest.log" 'connection file for this machine' 600
echo "[$(date +%T)] network up in $(( $(date +%s) - t0 )) s"

node devnet/rehearsal-check.ts "$NET" "$R/host/devnet.json" "$R/guest/devnet.json" || { tail -5 "$R/op.log"; fail "booking check"; }

# Diagnostic reports from all three nodes while the paid booking exists: they must describe it, and
# must not contain keys, tokens, capability secrets or network addresses.
for who in host guest; do
  node devnet/diagnose.ts --name $who --data "$R/$who" --connection-file "$R/$who/devnet.json" --out "$R/diagnostics-$who.json" > "$R/diagnose-$who.log" 2>&1 || fail "diagnose $who"
done
node devnet/diagnose.ts --name operator --data "$R/op" --out "$R/diagnostics-operator.json" > "$R/diagnose-operator.log" 2>&1 || fail "diagnose operator"
if grep -lE 'privateKey|capSecret|signingKey|"token"|127\.0\.0\.1|'"$HOME" "$R"/diagnostics-*.json; then fail "a diagnostic report holds private data"; fi
[ "$(json "$R/diagnostics-guest.json" live.holohomes.bookings.0.status)" != undefined ] || fail "the guest's report lists no booking"
[ "$(json "$R/diagnostics-operator.json" live.holohomes.executorWork.0.status)" != undefined ] || fail "the operator's report lists no executor work"
echo "diagnostics: guest $(grep -E '^    guest' "$R/diagnose-guest.log" | head -1 | xargs); host $(grep -E '^    host' "$R/diagnose-host.log" | head -1 | xargs); operator $(grep -E 'executor:' "$R/diagnose-operator.log" | xargs); no private data in the reports"

# Restart the guest node: it must reuse its key and apps.
key1=$(grep -oE 'joined in [0-9]+ s as [A-Za-z0-9_-]+' "$R/guest.log" | awk '{print $NF}')
kill -TERM $GUEST; wait $GUEST 2>/dev/null
node devnet/network-node.ts join --network "$NET" --name guest --data "$R/guest" --connection-file "$R/guest/devnet.json" --happ "$HAPP" > "$R/guest2.log" 2>&1 & G2=$!; pids+=($G2)
waitline "$R/guest2.log" 'connection file for this machine' 600
key2=$(grep -oE 'joined in [0-9]+ s as [A-Za-z0-9_-]+' "$R/guest2.log" | awk '{print $NF}')
[ -n "$key1" ] && [ "$key1" = "$key2" ] && echo "guest restart reused its agent key: $key2" || fail "key changed: $key1 -> $key2"
kill -TERM $G2; wait $G2 2>/dev/null

# --- Refusals ---
# A network description from before canonical builds (no hApp identity).
node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1]));delete j.schema;delete j.holohomes;fs.writeFileSync(process.argv[2],JSON.stringify(j))' "$NET" "$R/old-format-network.json"
refused "network.json without hApp identity" "$R/refuse-old-format.log" 'created before canonical builds' \
  node devnet/network-node.ts join --network "$R/old-format-network.json" --name late --data "$R/late" --happ "$HAPP"
[ ! -e "$R/late" ] || fail "a refused join created its data directory"

if [ -n "${HH_WRONG_HAPP:-}" ]; then
  refused "join with another build's hApp" "$R/refuse-wrong-happ.log" "HoloHomes hApp is not the network's" \
    node devnet/network-node.ts join --network "$NET" --name stranger --data "$R/stranger" --happ "$HH_WRONG_HAPP"
  [ ! -e "$R/stranger" ] || fail "a refused join created its data directory"
  refused "operator with an hApp that has no build manifest" "$R/refuse-unverified.log" 'has no matching build manifest' \
    node devnet/network-node.ts operator --listen 127.0.0.1:$((PORT+1)) --public-url http://127.0.0.1:$((PORT+1)) --data "$R/op-unverified" --happ "$HH_WRONG_HAPP"
fi

# A participant whose installed apps belong to another network (cell DNA differs): through npm,
# from another directory, with relative paths, which must resolve from where the command was typed.
node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1]));j.holohomesDnaHash="uhC0kAAAAnotTheNetworksDnaAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";fs.writeFileSync(process.argv[2],JSON.stringify(j))' "$NET" "$R/wrong-network.json"
refused "installed DNA differs from the network's" "$R/refuse-intruder.log" "installed apps do not match the network" \
  bash -c "cd '$R' && npm --prefix '$REPO' run net:join -w unyt -- --network wrong-network.json --name intruder --data intruder --connection-file intruder/devnet.json --happ '$HAPP'"
[ -d "$R/intruder/conductor" ] && [ ! -e "$U/intruder" ] || fail "relative --data was not resolved from the caller's directory"

if [ -n "${HH_OLD_PARTICIPANT:-}" ]; then
  before=$(snapshot "$HH_OLD_PARTICIPANT")
  cp -a "$HH_OLD_PARTICIPANT" "$R/old-participant-copy"
  rm -f "$R/old-participant-copy/devnet.json"
  # Lair's configuration names its store, socket and pid file by absolute path: point the copy's at
  # the copy, or its keystore would open the original's files.
  old_dir="$(cd "$HH_OLD_PARTICIPANT" && pwd)"
  for f in $(grep -rlF "$old_dir" "$R/old-participant-copy" --include='*.yaml' || true); do
    sed -i "s#$old_dir#$R/old-participant-copy#g" "$f"
  done
  if grep -rqF "$old_dir" "$R/old-participant-copy" --include='*.yaml'; then fail "the copy still refers to the original directory"; fi
  refused "a participant data directory of the earlier network (copy)" "$R/refuse-old-participant.log" "holds a conductor from before canonical builds" \
    node devnet/network-node.ts join --network "$NET" --name guest --data "$R/old-participant-copy" --connection-file "$R/old-participant-copy/devnet.json" --happ "$HAPP"
  [ "$(snapshot "$HH_OLD_PARTICIPANT")" = "$before" ] || fail "the original old participant data changed"
  echo "original old participant data unchanged ($before)"
fi

# A participant directory of this network, offered another network's description: refused by its
# marker before its conductor starts.
node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1]));j.networkSeed="another-seed";fs.writeFileSync(process.argv[2],JSON.stringify(j))' "$NET" "$R/other-seed-network.json"
before=$(snapshot "$R/guest")
refused "a participant directory with another network's description" "$R/refuse-other-network.log" "belongs to guest on another network or build" \
  node devnet/network-node.ts join --network "$R/other-seed-network.json" --name guest --data "$R/guest" --happ "$HAPP"
[ "$(snapshot "$R/guest")" = "$before" ] || fail "a refused join changed the participant's data"

# The operator: a restart with another seed is another network.
kill -TERM $OP; wait $OP 2>/dev/null
refused "operator restart with another --seed" "$R/refuse-seed.log" 'would be another network' \
  node devnet/network-node.ts operator --listen 127.0.0.1:$PORT --public-url http://127.0.0.1:$PORT --data "$R/op" --happ "$HAPP" --manifest "$MANIFEST" --seed some-other-seed

if [ -n "${HH_OLD_NETWORK:-}" ]; then
  before=$(snapshot "$HH_OLD_NETWORK")
  refused "operator on an earlier network's data" "$R/refuse-old-network.log" 'created before canonical builds|holds a network of another HoloHomes hApp' \
    node devnet/network-node.ts operator --listen 127.0.0.1:$PORT --public-url http://127.0.0.1:$PORT --data "$HH_OLD_NETWORK" --happ "$HAPP" --manifest "$MANIFEST"
  [ "$(snapshot "$HH_OLD_NETWORK")" = "$before" ] || fail "the old network data changed"
  echo "old network data unchanged ($before)"
fi
echo "REHEARSAL OK in $(( $(date +%s) - t0 )) s"
