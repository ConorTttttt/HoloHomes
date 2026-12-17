# Experimental DNA identities

`ACTIVE` names the identity file this branch's builds are checked against (`scripts/dna-identity.mjs`). It exists only
on feature branches that build an **experimental** DNA. Remove `ACTIVE` before such a branch could become a release
line: `release/dna-identity.json` stays the canonical Alpha 1 identity, and `scripts/package-alpha.sh` refuses to
package while `ACTIVE` exists.

| File | DNA | Branch |
|---|---|---|
| `private-locations-dna-identity.json` | `uhC0kUoqXkQdsKHOn8sh2oidvbLsnozMkD8MoD_ib-2z5OneQ80Be` | `feat/private-property-locations` ([docs/LOCATION_MIGRATION.md](../../docs/LOCATION_MIGRATION.md)) |
