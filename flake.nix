{
  description = "HoloHomes - peer-to-peer rental booking hApp";

  inputs = {
    # Pin the versioned branch, not `main`: holonix `main` tracks the 0.8 dev line.
    holonix.url = "github:holochain/holonix?ref=main-0.7";
    # The zomes use hdk 0.7.1 / hdi 0.8.1 and the pinned Unyt hApp (unyt-sandbox v1.0.0-dev.1) is
    # built with hdk 0.7.1: a 0.7.0 conductor cannot install either ("missing field `access`").
    # Pin the conductor, hc and lair that holonix provides to the 0.7.1 release.
    holonix.inputs.holochain.url = "github:holochain/holochain?ref=holochain-0.7.1";

    nixpkgs.follows = "holonix/nixpkgs";
    flake-parts.follows = "holonix/flake-parts";

    # The canonical zome compiler (docs/REPRODUCIBLE_BUILDS.md). Holonix pins rustc 1.95.0 for
    # building holochain itself; HoloHomes' wasm is built with rustc 1.99.0, the compiler every live
    # suite has run against. A separate input, so the conductor, hc and lair builds are unchanged.
    rust-overlay.url = "github:oxalica/rust-overlay";
    rust-overlay.inputs.nixpkgs.follows = "holonix/nixpkgs";
  };

  outputs = inputs@{ flake-parts, ... }: flake-parts.lib.mkFlake { inherit inputs; } {
    systems = builtins.attrNames inputs.holonix.devShells;
    perSystem = { inputs', pkgs, system, ... }:
      let
        rustPkgs = import inputs.nixpkgs { inherit system; overlays = [ (import inputs.rust-overlay) ]; };
        # Keep in step with rust-toolchain.toml and release/dna-identity.json.
        canonicalRust = rustPkgs.rust-bin.stable."1.99.0".minimal.override {
          extensions = [ "clippy" "rustfmt" ];
          targets = [ "wasm32-unknown-unknown" ];
        };
      in
      {
      formatter = pkgs.nixpkgs-fmt;

      devShells.default = pkgs.mkShell {
        inputsFrom = [ inputs'.holonix.devShells.default ];

        # `packages` come before the holonix inputs on PATH, so this rustc/cargo shadow holonix's 1.95.0.
        packages = [ canonicalRust ] ++ (with pkgs; [
          nodejs_24
          binaryen
          # One of the holochain crate's build dependencies needs perl on PATH (Sweettest).
          perl
        ]);

        shellHook = ''
          export PS1='\[\033[1;34m\][holonix:\w]\$\[\033[0m\] '
        '';
      };
    };
  };
}
