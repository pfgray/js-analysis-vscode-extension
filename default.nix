{ pkgs, vscode-utils, plantuml, nodejs_22, buildPnpmPackage }: rec {

  build = buildPnpmPackage {
    pname = "js-analysis";
    version = "0.0.0";
    src = ./.;

    pnpmSha256 = "sha256-TCMoqnAlJ3+u8X+o9Cqo4qYRiP6AIURZMW4F1DvVHL0="; # Replace with actual sha256 of pnpm-lock.yaml
  };

  vscode-extension = vscode-utils.buildVscodeExtension rec {
    pname = "js-analysis";
    src = builtins.path {
      path = build.out;
      name = "extension"; # This becomes the directory name
    };
    # sourceRoot = ".";
    vscodeExtPublisher = "pfgray";
    vscodeExtName = "js-analysis";
    vscodeExtUniqueId = "${vscodeExtPublisher}.${vscodeExtName}";
    version = "1.0.0";
    
    nativeBuildInputs = [ pkgs.nodePackages.pnpm plantuml ];

    buildInputs = [ plantuml ];

    # Make PlantUML available in extension runtime
    postInstall = ''
      mkdir -p $out/share/vscode/extensions/${vscodeExtUniqueId}/bin
      ln -s ${plantuml}/bin/plantuml $out/share/vscode/extensions/${vscodeExtUniqueId}/bin/plantuml
    '';
  };
}