import * as vscode from "vscode";
import * as ts from "typescript";
import * as fs from "fs";
import * as path from "path";
import { Effect, pipe } from "effect";
import { spawn } from "child_process";

interface FunctionInfo {
  name: string;
  isExported: boolean;
  callsTo: Set<string>;
  line: number;
}

class FunctionCallAnalyzer {
  private sourceFile: ts.SourceFile;
  private functions: Map<string, FunctionInfo> = new Map();
  private currentFunction: string | null = null;

  constructor(filePath: string, content: string) {
    this.sourceFile = ts.createSourceFile(
      filePath,
      content,
      ts.ScriptTarget.Latest,
      true
    );
  }

  analyze(): Map<string, FunctionInfo> {
    this.visit(this.sourceFile);
    return this.functions;
  }

  private visit(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name) {
      this.processFunctionDeclaration(node, node.name.text);
    } else if (ts.isVariableDeclaration(node) && node.initializer) {
      if (ts.isArrowFunction(node.initializer) && ts.isIdentifier(node.name)) {
        this.processFunctionDeclaration(node.initializer, node.name.text);
      }
    } else if (ts.isMethodDeclaration(node) && ts.isIdentifier(node.name)) {
      this.processFunctionDeclaration(node, node.name.text);
    } else if (ts.isCallExpression(node)) {
      this.processFunctionCall(node);
    }

    ts.forEachChild(node, (child) => this.visit(child));
  }

  private processFunctionDeclaration(node: ts.Node, name: string) {
    const isExported = this.isExported(node);
    const line =
      this.sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1;

    this.functions.set(name, {
      name,
      isExported,
      callsTo: new Set(),
      line,
    });

    const previousFunction = this.currentFunction;
    this.currentFunction = name;

    ts.forEachChild(node, (child) => this.visit(child));

    this.currentFunction = previousFunction;
  }

  private processFunctionCall(node: ts.CallExpression) {
    if (!this.currentFunction) return;

    let functionName: string | null = null;

    if (ts.isIdentifier(node.expression)) {
      functionName = node.expression.text;
    } else if (ts.isPropertyAccessExpression(node.expression)) {
      functionName = node.expression.name.text;
    }

    if (functionName && this.currentFunction) {
      const functionInfo = this.functions.get(this.currentFunction);
      if (functionInfo) {
        functionInfo.callsTo.add(functionName);
      }
    }
  }

  private isExported(node: ts.Node): boolean {
    if (ts.canHaveModifiers(node)) {
      const modifiers = ts.getModifiers(node);
      if (modifiers) {
        return modifiers.some(
          (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword
        );
      }
    }

    let parent = node.parent;
    while (parent) {
      if (ts.isExportDeclaration(parent) || ts.isExportAssignment(parent)) {
        return true;
      }
      if (ts.isVariableStatement(parent)) {
        const modifiers = ts.getModifiers(parent);
        return (
          modifiers?.some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword) ??
          false
        );
      }
      parent = parent.parent;
    }

    return false;
  }
}

class PlantUMLGenerator {
  generateDiagram(functions: Map<string, FunctionInfo>): string {
    const lines: string[] = [
      "@startuml",
      "!define EXPORT_COLOR LightBlue",
      "!define INTERNAL_COLOR White",
      "",
      "skinparam node {",
      "  BackgroundColor INTERNAL_COLOR",
      "  BorderColor Black",
      "}",
      "",
    ];

    lines.push("// Function nodes");
    const exportedFunctions: string[] = [];
    const internalFunctions: string[] = [];

    for (const [name, info] of functions) {
      const nodeDeclaration = `node "${name}" as ${name}`;
      if (info.isExported) {
        lines.push(`${nodeDeclaration} <<EXPORT_COLOR>>`);
        exportedFunctions.push(name);
      } else {
        lines.push(nodeDeclaration);
        internalFunctions.push(name);
      }
    }

    lines.push("");
    lines.push("// Function call relationships");

    for (const [callerName, callerInfo] of functions) {
      for (const calleeName of callerInfo.callsTo) {
        if (functions.has(calleeName)) {
          if (callerName === calleeName) {
            lines.push(`${callerName} --> ${calleeName} : recursive call`);
          } else {
            lines.push(`${callerName} --> ${calleeName}`);
          }
        }
      }
    }

    lines.push("");
    lines.push("@enduml");

    return lines.join("\n");
  }
}

const getPlantUMLBinaryPath = (): Effect.Effect<string, Error> =>
  pipe(
    Effect.sync(() => {
      const config = vscode.workspace.getConfiguration("functionAnalyzer");
      const configPath = config.get<string>("plantumlBinaryPath");

      if (configPath && configPath.trim()) {
        return configPath.trim();
      }

      const envPath = process.env.PLANTUML_BINARY;
      if (envPath && envPath.trim()) {
        return envPath.trim();
      }

      return "plantuml";
    })
  );

const generatePlantUMLImage = (
  plantUMLCode: string,
  outputPath: string
): Effect.Effect<string, Error> =>
  pipe(
    getPlantUMLBinaryPath(),
    Effect.flatMap((binaryPath) =>
      Effect.async<string, Error>((resume) => {
        const args = ["-tsvg", "-pipe", "-o", path.dirname(outputPath)];
        const child = spawn(binaryPath, args, {
          stdio: ["pipe", "pipe", "pipe"],
        });

        let stdout = "";
        let stderr = "";

        child.stdout?.on("data", (data: any) => {
          stdout += data.toString();
        });

        child.stderr?.on("data", (data: any) => {
          stderr += data.toString();
        });

        child.on("close", (code: any) => {
          if (code === 0) {
            resume(Effect.succeed(outputPath));
          } else {
            resume(
              Effect.fail(
                new Error(
                  `PlantUML process failed with code ${code}: ${stderr}`
                )
              )
            );
          }
        });

        child.on("error", (error: any) => {
          resume(
            Effect.fail(
              new Error(`Failed to spawn PlantUML process: ${error.message}`)
            )
          );
        });

        child.stdin?.write(plantUMLCode);
        child.stdin?.end();
      })
    )
  );

async function analyzeCurrentFile() {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showErrorMessage("No active editor found");
    return;
  }

  const document = editor.document;
  const fileName = document.fileName;

  if (!fileName.match(/\.(ts|tsx|js|jsx)$/)) {
    vscode.window.showErrorMessage(
      "Please open a TypeScript or JavaScript file"
    );
    return;
  }

  try {
    vscode.window.showInformationMessage(`Analyzing ${fileName}...`);

    const content = document.getText();
    const analyzer = new FunctionCallAnalyzer(fileName, content);
    const functions = analyzer.analyze();

    if (functions.size === 0) {
      vscode.window.showWarningMessage(
        "No functions found in the current file"
      );
      return;
    }

    const generator = new PlantUMLGenerator();
    const plantUMLCode = generator.generateDiagram(functions);

    const baseFileName = path.basename(fileName, path.extname(fileName));
    const outputPath = path.join(
      path.dirname(fileName),
      `${baseFileName}-diagram.svg`
    );

    const result = await Effect.runPromise(
      generatePlantUMLImage(plantUMLCode, outputPath)
    );

    const panel = vscode.window.createWebviewPanel(
      "functionDiagram",
      `Function Diagram - ${document.fileName.split("/").pop()}`,
      vscode.ViewColumn.Beside,
      {
        enableScripts: true,
        localResourceRoots: [vscode.Uri.file(path.dirname(fileName))],
      }
    );

    const imageUri = panel.webview.asWebviewUri(vscode.Uri.file(outputPath));
    panel.webview.html = getWebviewContent(
      imageUri.toString(),
      plantUMLCode,
      functions.size
    );

    vscode.window.showInformationMessage(`Diagram generated: ${outputPath}`);
  } catch (error) {
    vscode.window.showErrorMessage(`Error analyzing file: ${error}`);
  }
}

function getWebviewContent(
  imageUrl: string,
  plantUMLCode: string,
  functionCount: number
): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Function Diagram</title>
    <style>
        body {
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            margin: 20px;
            background-color: var(--vscode-editor-background);
            color: var(--vscode-editor-foreground);
        }
        .header {
            margin-bottom: 20px;
            padding-bottom: 10px;
            border-bottom: 1px solid var(--vscode-panel-border);
        }
        .info {
            font-size: 14px;
            color: var(--vscode-descriptionForeground);
            margin-bottom: 10px;
        }
        .diagram-container {
            text-align: center;
            margin: 20px 0;
        }
        .diagram-img {
            max-width: 100%;
            height: auto;
            border: 1px solid var(--vscode-panel-border);
            border-radius: 4px;
        }
        .code-section {
            margin-top: 30px;
        }
        .code-header {
            font-weight: bold;
            margin-bottom: 10px;
            color: var(--vscode-editor-foreground);
        }
        .plantuml-code {
            background-color: var(--vscode-textCodeBlock-background);
            border: 1px solid var(--vscode-panel-border);
            border-radius: 4px;
            padding: 15px;
            font-family: 'Courier New', monospace;
            font-size: 12px;
            white-space: pre-wrap;
            overflow-x: auto;
        }
        .error {
            color: var(--vscode-errorForeground);
            background-color: var(--vscode-inputValidation-errorBackground);
            border: 1px solid var(--vscode-inputValidation-errorBorder);
            border-radius: 4px;
            padding: 10px;
            margin: 10px 0;
        }
    </style>
</head>
<body>
    <div class="header">
        <h2>Function Call Diagram</h2>
        <div class="info">Found ${functionCount} functions in this file</div>
        <div class="info">Blue nodes represent exported functions, white nodes are internal functions</div>
    </div>
    
    <div class="diagram-container">
        <img src="${imageUrl}" alt="Function Call Diagram" class="diagram-img" 
             onerror="this.style.display='none'; document.getElementById('error').style.display='block';" />
        
        <div id="error" class="error" style="display: none;">
            <strong>Error loading diagram image</strong><br>
            The PlantUML service might be unavailable. Please check the PlantUML code below and use it with your preferred PlantUML renderer.
        </div>
    </div>

    <div class="code-section">
        <div class="code-header">Generated PlantUML Code:</div>
        <div class="plantuml-code">${plantUMLCode}</div>
    </div>
</body>
</html>`;
}

export function activate(context: vscode.ExtensionContext) {
  const disposable = vscode.commands.registerCommand(
    "functionAnalyzer.analyzeFile",
    analyzeCurrentFile
  );
  context.subscriptions.push(disposable);
}

export function deactivate() {}
