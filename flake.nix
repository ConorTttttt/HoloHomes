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
  };

  outputs = inputs@{ flake-parts, ... }: flake-parts.lib.mkFlake { inherit inputs; } {
    systems = builtins.attrNames inputs.holonix.devShells;
    perSystem = { inputs', pkgs, ... }: {
      formatter = pkgs.nixpkgs-fmt;

      devShells.default = pkgs.mkShell {
        inputsFrom = [ inputs'.holonix.devShells.default ];

        packages = (with pkgs; [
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
