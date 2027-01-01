# Reproducible builds

Any developer or CI runner who builds a given HomesDemo commit with the canonical toolchain gets the same files,
byte for byte: the same zome wasm, the same `rentals.dna`, the same `homesdemo.happ`. The username,
home directory and checkout location do not matter. So anyone can confirm that a distributed hApp was built from a given commit, and
peers built separately still land on the same network.

This page covers the canonical toolchain, what used to make builds differ, how the build removes those
differences, and the commands that check it. [RELEASE_PROCESS.md](RELEASE_PROCESS.md) covers distribution;
[DNA_VERSIONING.md](DNA_VERSIONING.md) covers when the DNA hash may change.

## The canonical toolchain

| Component | Version | Pinned by |
|---|---|---|
| rustc / cargo | **1.99.0** (`b940084d7` 2026-09-28), cargo 1.99.0 (`5f94df478`), LLVM 23.1.1 | `flake.nix` (rust-overlay input, locked in `flake.lock`); `rust-toolchain.toml` for rustup |
| Rust standard library | the official 1.99.0 `wasm32-unknown-unknown` rust-std (precompiled, its source paths already `/rustc/b940084d…`) | same |
| Wasm target | `wasm32-unknown-unknown` | `scripts/canonical-env.sh` |
| Linker | `rust-lld` shipped with rustc 1.99.0 (wasm-ld), with `--allow-undefined` | the compiler pin |
| Build profile | `[profile.release] opt-level = "z"`, everything else cargo's default (16 codegen units, no LTO, panic=abort for wasm) | `Cargo.toml` |
| Compiler flags | `--cfg getrandom_backend="custom" -C link-arg=--allow-undefined` plus the path remapping below | `scripts/canonical-env.sh` |
| Dependencies | `Cargo.lock`, enforced with `cargo build --locked`; hdi 0.8.1 / hdk 0.7.1, h3o 0.11.0 and geohash 0.13.2 pinned exactly | `Cargo.toml`, `Cargo.lock` |
| hc (packing) / conductor | holochain and hc **0.7.1** | `flake.nix` (holonix `main-0.7`, holochain `holochain-0.7.1`) |
| Wasm optimiser | none: the wasm is not post-processed (binaryen is in the shell but unused by the build) | `scripts/build-happ.sh` |
| Node (tooling only) | 24 in the Nix shell; does not touch the artefacts | `flake.nix` |

### Why rustc 1.99.0

Holonix provides rustc 1.95.0, and before this milestone `nix develop` built the zomes with it. The
development machine and every live suite (78 tests) used rustc 1.99.0. These are the measured differences, each a build of the same source
with the same flags:

| Comparison | Wasm sections that differ | Meaning |
|---|---|---|
| 1.95.0 vs 1.99.0 (both remapped) | type, function, table, global, export, elem, code, data, name, producers | different code generation: other function counts, exports and globals. Not a path effect; no remapping can make the two agree. |
| Old Alpha 1 reference (1.99.0, unremapped) vs canonical (1.99.0, remapped) | code, data, name | path strings only. The data section is 1,120 bytes shorter (`rentals_integrity`); the code section is the same length but string addresses moved; a few LLVM-internal `.llvm.<hash>` symbol suffixes changed. Types, imports, exports and the function list are identical. |

Rustc 1.99.0 was therefore kept: it is the toolchain with live-test evidence, Holochain 0.7.1 runs its wasm
(the whole regression suite below), and it is an ordinary stable release that rust-overlay and rustup
both distribute (the Nix and rustup compilers are the same binaries: identical commit hash and output).
Holonix keeps building holochain, hc and lair with its own 1.95.0; only the zome compiler is pinned
separately, through a second rust-overlay input, so the conductor binaries are unchanged.

## Sources of nondeterminism, and what the build does about each

| Input | Found | Handling |
|---|---|---|
| Compiler version | 1.95.0 (Nix) and 1.99.0 (rustup) produced different wasm and DNA hashes | one pinned compiler in both environments; `build:canonical` refuses another (release and commit hash) |
| Absolute dependency paths | 46 to 57 `/home/<user>/.cargo/registry/src/…` strings per zome (panic and `#[track_caller]` locations) | `--remap-path-prefix=$CARGO_HOME=/cargo` (covers registry sources and git checkouts) |
| Standard-library source paths | 10 to 15 `/home/<user>/.rustup/toolchains/stable-…/lib/rustlib/src/rust/…` per zome: with the `rust-src` component installed, rustc points std locations at the local copy | `--remap-path-prefix=<sysroot>/lib/rustlib/src/rust=/rustc/<commit>`, the mapping the official std already uses, so builds with and without rust-src agree; the sysroot as a whole maps to `/rust-sysroot` |
| Checkout path | not embedded at present (cargo passes workspace members to rustc as relative paths) | mapped to `/homesdemo` anyway, for path dependencies and future build scripts |
| Cargo target directory | not embedded at present (no generated source is included in the wasm) | mapped to `/homesdemo-target`, so `OUT_DIR` code cannot leak it |
| Nix store paths | none in the wasm (Nix's rustc is the official binary; its std paths are `/rustc/…`) | sysroot mapping covers it |
| Environment variables | `RUSTFLAGS`, `CARGO_BUILD_RUSTFLAGS`, `CARGO_PROFILE_*`, target-specific rustflags or linker, `CARGO_INCREMENTAL` could change the output | cleared; flags are passed through `CARGO_ENCODED_RUSTFLAGS`, which takes precedence over every other source. Strict mode also clears `RUSTC`, `RUSTC_WRAPPER` and `RUSTC_WORKSPACE_WRAPPER` |
| Cargo configuration files | any `.cargo/config.toml` from the checkout up to `/`, or in `CARGO_HOME`, could set profile, target, linker or rustc options | strict mode refuses such a file; plain `build.rustflags` is harmless (overridden) |
| `Cargo.lock` | an out-of-date lock file would be rewritten silently | `--locked` |
| Feature unification | building selected packages can unify dependency features differently from a whole-workspace build | the build always builds the whole workspace, as before |
| Symbol hashes | crate hashes in symbol names derive from cargo's `-C metadata`; cargo 1.99 does not hash RUSTFLAGS into it | verified: crate hashes are equal between remapped and unremapped builds |
| Parallel code generation | 16 codegen units, any number of build jobs | deterministic in rustc; verified: builds with 2 and with 4 jobs are byte-identical |
| Build timestamps | none in the wasm; `.dna`/`.happ` are gzip with mtime 0 | nothing to do; repacking gives the same bytes |
| Packaging metadata | the DNA and hApp manifests inside the bundles hold bare file names (`rentals_integrity.wasm`, `rentals.dna`), not paths | nothing to do |
| `producers` custom section | names the compiler ("rustc 1.99.0 (b940084d7 2026-09-28)") | constant under the pin |

Debug information: the release profile emits no DWARF. The wasm keeps its `name` section, so backtraces
still name functions. Panic messages keep file and line, now under the virtual paths
(`/cargo/registry/src/index.crates.io-…/hdi-0.8.1/src/…`, `/rustc/b940084d…/library/…`,
`dnas/rentals/zomes/…`).

Cargo's own `trim-paths` profile option would do the same job, but it is still unstable in cargo 1.99.0
("feature `trim-paths` is required"), so the build uses rustc's stable `--remap-path-prefix`.

## Commands

All of these run in `nix develop` (they need `hc`). Run them from the repository root.

| Command | What it does |
|---|---|
| `npm run build:happ` | The everyday build: canonical flags and remapping, packs `workdir/homesdemo.happ`. Warns, without failing, on a different compiler. |
| `npm run build:canonical` | Strict: refuses a different compiler or a cargo configuration that changes code generation; builds, packs, writes `dist/` (below) and checks the DNA identity against `release/dna-identity.json`. |
| `npm run verify:dna [-- --dist dist]` | Compares the last build (or a `dist/`) with `release/dna-identity.json`. On a difference it says whether the cause is **build drift** (another compiler or build configuration) or an **integrity change** (a protocol change, which needs the procedure in DNA_VERSIONING.md). |
| `npm run verify:artefacts -- --happ <file> --manifest <file> [--identity]` | Checks supplied artefacts: the hApp's sha256, the DNA hash of the DNA unpacked from it, and every zome's wasm against the manifest; with `--identity`, also that the manifest's DNA is the canonical one. |
| `npm run verify:reproducible [-- <rev>]` | Exports the commit (default `HEAD`; committed source only) into two directories at different absolute paths, the second with a space in it, builds each with its own target and temporary directories, byte-compares everything and checks the DNA identity. `HH_REPRO_CARGO_HOME_B=<dir>` gives the second build a fresh `CARGO_HOME`. |
| `npm run build:zomes` | Wasm only, no `hc` (used by CI's plain-rustup job). |

Building the zomes links nothing heavy, but follow the memory rule for this machine: `CARGO_BUILD_JOBS=2`,
inside a memory-capped service (README).

### The distribution directory

`npm run build:canonical` writes `dist/` (git-ignored):

| File | Reproducible? | Content |
|---|---|---|
| `homesdemo.happ` | yes | the hApp |
| `rentals.dna` | yes | the DNA bundle inside it |
| `wasm/*.wasm` | yes | the four zomes |
| `homesdemo-manifest.json` | yes, for a given commit | application version, source commit, DNA hash, every zome's sha256 and size, DNA and hApp sha256, toolchain versions, supported conductor, build configuration id and its description. No paths, keys or times. Holds `source.modified: true` when the working tree had uncommitted changes. |
| `build-info.json` | **no** | build time and, in CI, the run id: variable release metadata, kept apart |
| `SHA256SUMS` | yes | checksums of the files above except `build-info.json` |

The build configuration id (now `hh-canonical-2-89849355865a`; `hh-canonical-1-b0b52d7c6854` before the HomesDemo rename) is a hash of everything about the build that
is not source or paths: the scheme version, compiler release and commit, target, flags, the remap
targets and the release profile.

## DNA identity vs package checksum

- The **DNA hash** (`uhC0k…`) is the DNA's identity: computed by Holochain from the integrity zomes' wasm
  and the DNA's integrity manifest (name, network seed, properties). Peers with the same DNA hash share a network.
  Coordinator zomes are not part of it.
- A **network's cell DNA hash** is the same DNA with that network's seed applied
  (`network.json` → `homesdemoDnaHash`). It differs per network by design.
- The **hApp sha256** covers everything in the package: coordinator wasm, manifests, compression.
  Two hApps can share a DNA hash while differing in coordinators: a coordinator-only update.

So a matching DNA hash alone does not show the hApp is the same file. The manifest records both, and
`verify:artefacts` checks the checksum, the unpacked DNA hash and every zome's wasm.

## Verification results (2026-12-17, source `b8f453e`)

| Build | Environment | Checkout | Result |
|---|---|---|---|
| A | the development worktree, `nix develop` (rust-overlay 1.99.0), the developer's user, own target dir on a scratch disk | a worktree in the developer's home directory | reference for the comparison |
| B | `git archive` export, `nix develop`, own target and temp dirs | `<scratch>/repro/bc/a/homesdemo` | identical to A |
| C | `git archive` export, `nix develop`, own target and temp dirs, **fresh `CARGO_HOME`** (every dependency downloaded again) | `<scratch>/repro/bc/b/second checkout/hh-repro` (a path with a space) | identical to A |
| D | Docker `rust:1.99.0-slim-trixie` (Debian, rustup in `/usr/local/rustup`), user **root**, `HOME=/root`, own `CARGO_HOME`, no Nix | `/build/elsewhere/src` | wasm identical to A; packed on the host: `.dna` and `.happ` identical |

All seven artefacts matched in every build:

| Artefact | sha256 |
|---|---|
| `rentals_integrity.wasm` | `1b75bc189680e5641d9cd063de6af86b9066a5a789e0c40df0a6a21b6e764d28` |
| `agent_linking_integrity.wasm` | `084e4508996e628af1b154ed5b6d1ff1e22589c91a54035f8cc539689d888bc1` |
| `rentals.wasm` (coordinator) | `f55436171a23315d35f2b0c4919c0ff96678b83dea9396d7a6dc3ce5c7a5d200` |
| `agent_linking.wasm` (coordinator) | `e9d6905e81f610b222a460b649e23eb077d2a030ae2fa40771dda3efa1756c4a` |
| `rentals.dna` | `4c5fe9eeddb08a7c490fe4584495063e6f09a5a169217b57cc43fa1e11dd6b1c` |
| `homesdemo.happ` | `66ca3d8cf44d57f4d4ae543aa3149b9350bfa3c089db400db1c325ea5e77c184` |
| DNA hash | `uhC0k18eo63w7zqkRpSijxb0LnP4RpjoHkssbhYhA3pvy0cAW8Ax4` |

Builds B and C also produced byte-identical manifests. After the documentation commit, `npm run verify:reproducible`
built `beec445` twice more, with 4 build jobs instead of 2 and from two further paths. It reproduced every artefact above
and matched `release/dna-identity.json` (50 s for both builds). Repacking the same wasm gives the same `.dna` and
`.happ`. Negative checks: a rustc 1.95.0 build is reported as build drift; an altered expected identity is
reported as an integrity change; a hApp from another build, and a hApp with one changed byte, are refused by
`verify:artefacts`.

**What this does not yet show.** All four builds ran on one physical machine (one kernel and CPU).
Build D was a different OS userland, user, home and compiler installation, but not separate hardware. The
`Reproducible build` workflow (two Nix builds on separate GitHub runners, `ubuntu-24.04` and
`ubuntu-22.04`, at different checkout paths, with fresh cargo homes, plus a plain-rustup build) is what
establishes cross-machine reproducibility. **It has not run yet**: nothing has been pushed.

## Supported development environments

| Environment | Builds the canonical DNA? |
|---|---|
| `nix develop` (Linux x86_64; the flake also lists aarch64-linux and macOS) | yes on x86_64-linux (verified). The other systems use the same compiler release; wasm output should not depend on the host, but that is unverified. |
| rustup with `rust-toolchain.toml` (installs 1.99.0, wasm32 target) | yes (verified: rustup's 1.99.0 on the host and in Debian) |
| any other rustc | no: `build:happ` warns, `build:canonical` refuses. The resulting DNA cannot join a canonical network. |
| Windows / WSL | not tested |
