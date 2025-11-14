{
  description = "Function Analyzer VSCode Extension";

  inputs = {
    flake-utils.url = "github:numtide/flake-utils";
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    buildPnpmPackage.url = "/Users/paul.gray/dev/buildPnpmPackage";
  };

  outputs = { self, nixpkgs, flake-utils, buildPnpmPackage, ... }:
    flake-utils.lib.eachDefaultSystem (system:
      let
        pkgs = nixpkgs.legacyPackages."${system}";
        functionAnalyzer = pkgs.callPackage ./default.nix {
          buildPnpmPackage = buildPnpmPackage.lib.${system}.buildPnpmPackage;
        };
        required_packages = with pkgs; [
          nodejs_22
          pnpm
          plantuml
        ];
      in {
        packages = {
          vscode-extension = functionAnalyzer.vscode-extension;
          build = functionAnalyzer.build;
          default = functionAnalyzer.vscode-extension;
        };
        
        devShell = pkgs.mkShell {
          packages = required_packages;
          
          shellHook = ''
            echo "Function Analyzer VSCode Extension Development Environment"
            echo "Available commands:"
            echo "  pnpm install     - Install dependencies"
            echo "  pnpm compile     - Compile TypeScript"
            echo "  pnpm watch       - Watch and compile TypeScript"
            echo "  pnpm package     - Package VSCode extension"
            echo "  plantuml <file>  - Generate UML diagrams"
          '';
        };

        apps = {
          build = flake-utils.lib.mkApp {
            drv = functionAnalyzer.build;
          };
        };
      }
    );
}