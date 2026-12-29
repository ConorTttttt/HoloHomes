#!/usr/bin/env bash
# Builds the browser and phone version of HoloHomes as a static site in ui/dist.
# Run inside `nix develop`, after `npm install`.
set -euo pipefail

if [[ $# != 1 || ! "$1" =~ ^https?://[^/]+$ ]]; then
  echo "Usage: $0 GATEWAY_ORIGIN   (for example https://gateway.example.com, no trailing slash)" >&2
  exit 2
fi
gateway=$1
cd "$(dirname "$0")/.."

npm run build:happ
npm run build --workspace ui

happ=workdir/holo_airbnb.happ
dna_hash=$(hc dna hash dnas/rentals/workdir/rentals.dna)
happ_sha256=$(sha256sum "$happ" | cut -d' ' -f1)
[[ "$dna_hash" == uhC0k* ]] || { echo "Unexpected DNA hash: $dna_hash" >&2; exit 1; }

cp "$happ" ui/dist/holo_airbnb.happ
cat > ui/dist/deployment.json <<JSON
{
  "app_id": "holohomes",
  "happ_sha256": "$happ_sha256",
  "dna_hash": "$dna_hash",
  "gateway_origin": "$gateway"
}
JSON
echo "Built ui/dist for $gateway (DNA $dna_hash)"
