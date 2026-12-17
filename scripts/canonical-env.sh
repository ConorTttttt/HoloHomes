# Sourced by the hApp build scripts. Sets up the canonical zome build (docs/REPRODUCIBLE_BUILDS.md):
#
#  - the compiler flags every HoloHomes wasm build uses, passed through CARGO_ENCODED_RUSTFLAGS so
#    they replace any RUSTFLAGS, CARGO_BUILD_RUSTFLAGS or `build.rustflags` from the environment;
#  - --remap-path-prefix for every machine-specific directory rustc can embed in the wasm (panic and
#    track_caller locations): the checkout, CARGO_HOME (registry sources and git checkouts), the
#    toolchain sysroot (rust-src), and the cargo target directory (build-script output). Each is
#    rewritten to a fixed virtual path, so the bytes do not depend on user name, home directory or
#    checkout location. File and line information is kept, under the virtual paths.
#
# Usage: ROOT=<checkout> source scripts/canonical-env.sh; then `hh_canonical_flags <target-dir>`.
# Set HH_CANONICAL_STRICT=1 to refuse a toolchain or cargo configuration that differs from the canonical one.

# The canonical compiler. Keep in step with rust-toolchain.toml, flake.nix and release/dna-identity.json.
HH_RUSTC_RELEASE="1.99.0"
HH_RUSTC_COMMIT="b940084d7eb6a299eb4bfeb8e34901bc051e7ac4"
HH_WASM_TARGET="wasm32-unknown-unknown"
# Bump when the flags or remapping scheme below change: it is part of the build configuration id.
HH_BUILD_SCHEME="hh-canonical-1"
# Compiler flags other than path remapping (these were the flags before canonical builds too).
HH_BASE_RUSTFLAGS=('--cfg' 'getrandom_backend="custom"' '-C' 'link-arg=--allow-undefined')

hh_fail() { echo "canonical build: $*" >&2; exit 1; }

# Environment variables that would change what cargo or rustc produce. Cleared for every build.
hh_clear_build_env() {
  unset RUSTFLAGS CARGO_BUILD_RUSTFLAGS CARGO_ENCODED_RUSTFLAGS RUSTDOCFLAGS \
    CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_LINKER \
    CARGO_BUILD_TARGET CARGO_INCREMENTAL CARGO_BUILD_INCREMENTAL
  local v
  # (env, not compgen: the Nix shell's non-interactive bash has no compgen.)
  for v in $(env | sed -n 's/^\(CARGO_PROFILE_[A-Za-z0-9_]*\)=.*/\1/p'); do unset "$v"; done
  if [ "${HH_CANONICAL_STRICT:-0}" = 1 ]; then
    unset RUSTC_WRAPPER RUSTC_WORKSPACE_WRAPPER CARGO_BUILD_RUSTC_WRAPPER CARGO_BUILD_RUSTC_WORKSPACE_WRAPPER
    # A RUSTC pointing at another compiler would bypass the toolchain check below.
    unset RUSTC CARGO_BUILD_RUSTC
  fi
}

# Checks rustc and cargo against the canonical release. Strict mode refuses; otherwise it warns.
hh_check_toolchain() {
  local vv release commit
  vv="$(rustc -vV)" || hh_fail "rustc not found"
  release="$(sed -n 's/^release: //p' <<<"$vv")"
  commit="$(sed -n 's/^commit-hash: //p' <<<"$vv")"
  if [ "$release" != "$HH_RUSTC_RELEASE" ] || [ "$commit" != "$HH_RUSTC_COMMIT" ]; then
    local msg="rustc $release ($commit) is not the canonical $HH_RUSTC_RELEASE ($HH_RUSTC_COMMIT): the wasm, and so the DNA hash, will differ from the canonical build. Use \`nix develop\` or rustup with rust-toolchain.toml."
    if [ "${HH_CANONICAL_STRICT:-0}" = 1 ]; then hh_fail "$msg"; fi
    echo "WARNING: $msg" >&2
  fi
  # The target's standard library must be installed (not only supported by rustc).
  [ -d "$(rustc --print sysroot)/lib/rustlib/$HH_WASM_TARGET/lib" ] || hh_fail "the $HH_WASM_TARGET standard library is not installed for this rustc"
}

# Cargo configuration files that apply to this checkout (cargo reads every .cargo/config[.toml] from the
# working directory up to /, then CARGO_HOME's). Profile, target or rustc settings there would change
# the build; strict mode refuses them. `build.rustflags` alone is harmless (overridden above).
hh_check_cargo_config() {
  local dir="$ROOT" found=() f
  while :; do
    for f in "$dir/.cargo/config.toml" "$dir/.cargo/config"; do [ -f "$f" ] && found+=("$f"); done
    [ "$dir" = / ] && break
    dir="$(dirname "$dir")"
  done
  for f in "${CARGO_HOME:-$HOME/.cargo}/config.toml" "${CARGO_HOME:-$HOME/.cargo}/config"; do [ -f "$f" ] && found+=("$f"); done
  for f in "${found[@]}"; do
    if grep -Eq '^\s*\[(profile|target)|^\s*(rustc|rustc-wrapper|rustc-workspace-wrapper|linker)\s*=|^\s*profile\.' "$f"; then
      local msg="cargo configuration $f sets profile, target, linker or rustc options that can change the wasm"
      if [ "${HH_CANONICAL_STRICT:-0}" = 1 ]; then hh_fail "$msg"; fi
      echo "WARNING: $msg" >&2
    fi
  done
}

# Prints CARGO_ENCODED_RUSTFLAGS for a build whose cargo target directory is $1.
# Later --remap-path-prefix flags win when several match, so the most specific directories come last.
hh_canonical_flags() {
  local target_dir="$1" cargo_home sysroot flags=()
  cargo_home="$(realpath -m "${CARGO_HOME:-$HOME/.cargo}")"
  sysroot="$(realpath -m "$(rustc --print sysroot)")"
  flags+=("${HH_BASE_RUSTFLAGS[@]}")
  flags+=("--remap-path-prefix=$(realpath -m "$ROOT")=/holohomes")
  flags+=("--remap-path-prefix=$cargo_home=/cargo")
  # rust-src (when installed) is where rustc finds std sources; official std is built with this mapping.
  flags+=("--remap-path-prefix=$sysroot=/rust-sysroot")
  flags+=("--remap-path-prefix=$sysroot/lib/rustlib/src/rust=/rustc/$HH_RUSTC_COMMIT")
  flags+=("--remap-path-prefix=$(realpath -m "$target_dir")=/holohomes-target")
  local IFS=$'\x1f'
  printf '%s' "${flags[*]}"
}

# The non-path parts of the configuration, for the build configuration id (no machine paths).
hh_config_description() {
  printf 'scheme=%s\nrustc=%s\ntarget=%s\nflags=%s\nremap=/holohomes,/cargo,/rust-sysroot,/rustc/%s,/holohomes-target\n' \
    "$HH_BUILD_SCHEME" "$HH_RUSTC_RELEASE+$HH_RUSTC_COMMIT" "$HH_WASM_TARGET" "${HH_BASE_RUSTFLAGS[*]}" "$HH_RUSTC_COMMIT"
  # The release profile from Cargo.toml.
  awk '/^\[profile\.release\]/{p=1;print;next} /^\[/{p=0} p&&NF' "$ROOT/Cargo.toml"
}
