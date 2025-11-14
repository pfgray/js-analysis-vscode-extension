#!/usr/bin/env ts-node

import * as ts from 'typescript';
import * as fs from 'fs';
import * as path from 'path';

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

  constructor(filePath: string) {
    const fileContent = fs.readFileSync(filePath, 'utf-8');
    this.sourceFile = ts.createSourceFile(
      filePath,
      fileContent,
      ts.ScriptTarget.Latest,
      true
    );
  }

  analyze(): Map<string, FunctionInfo> {
    this.visit(this.sourceFile);
    return this.functions;
  }

  private visit(node: ts.Node) {
    // Handle function declarations
    if (ts.isFunctionDeclaration(node) && node.name) {
      this.processFunctionDeclaration(node, node.name.text);
    }
    // Handle arrow functions assigned to const/let/var
    else if (ts.isVariableDeclaration(node) && node.initializer) {
      if (ts.isArrowFunction(node.initializer) && ts.isIdentifier(node.name)) {
        this.processFunctionDeclaration(node.initializer, node.name.text);
      }
    }
    // Handle method declarations in classes/interfaces
    else if (ts.isMethodDeclaration(node) && ts.isIdentifier(node.name)) {
      this.processFunctionDeclaration(node, node.name.text);
    }
    // Handle function calls
    else if (ts.isCallExpression(node)) {
      this.processFunctionCall(node);
    }

    // Continue traversing
    ts.forEachChild(node, child => this.visit(child));
  }

  private processFunctionDeclaration(node: ts.Node, name: string) {
    const isExported = this.isExported(node);
    const line = this.sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    
    this.functions.set(name, {
      name,
      isExported,
      callsTo: new Set(),
      line
    });

    // Set current function context for call detection
    const previousFunction = this.currentFunction;
    this.currentFunction = name;
    
    // Visit children to find function calls within this function
    ts.forEachChild(node, child => this.visit(child));
    
    // Restore previous context
    this.currentFunction = previousFunction;
  }

  private processFunctionCall(node: ts.CallExpression) {
    if (!this.currentFunction) return;

    let functionName: string | null = null;

    // Direct function call: functionName()
    if (ts.isIdentifier(node.expression)) {
      functionName = node.expression.text;
    }
    // Property access: object.method()
    else if (ts.isPropertyAccessExpression(node.expression)) {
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
    // Check if node has export modifier
    if (ts.canHaveModifiers(node)) {
      const modifiers = ts.getModifiers(node);
      if (modifiers) {
        return modifiers.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword);
      }
    }

    // Check if node is part of an export statement
    let parent = node.parent;
    while (parent) {
      if (ts.isExportDeclaration(parent) || ts.isExportAssignment(parent)) {
        return true;
      }
      if (ts.isVariableStatement(parent)) {
        const modifiers = ts.getModifiers(parent);
        return modifiers?.some(mod => mod.kind === ts.SyntaxKind.ExportKeyword) ?? false;
      }
      parent = parent.parent;
    }

    return false;
  }
}

class PlantUMLGenerator {
  generateDiagram(functions: Map<string, FunctionInfo>): string {
    const lines: string[] = [
      '@startuml',
      '!define EXPORT_COLOR LightBlue',
      '!define INTERNAL_COLOR White',
      '',
      'skinparam node {',
      '  BackgroundColor INTERNAL_COLOR',
      '  BorderColor Black',
      '}',
      ''
    ];

    // Declare nodes
    lines.push('// Function nodes');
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

    lines.push('');
    lines.push('// Function call relationships');

    // Generate relationships
    for (const [callerName, callerInfo] of functions) {
      for (const calleeName of callerInfo.callsTo) {
        // Only show relationships to functions that exist in this file
        if (functions.has(calleeName)) {
          if (callerName === calleeName) {
            lines.push(`${callerName} --> ${calleeName} : recursive call`);
          } else {
            lines.push(`${callerName} --> ${calleeName}`);
          }
        }
      }
    }

    lines.push('');
    lines.push('@enduml');

    return lines.join('\n');
  }
}

function main() {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.error('Usage: ts-node function-diagram-generator.ts <typescript-file-path>');
    process.exit(1);
  }

  const filePath = args[0];
  
  if (!fs.existsSync(filePath)) {
    console.error(`File not found: ${filePath}`);
    process.exit(1);
  }

  if (!filePath.endsWith('.ts') && !filePath.endsWith('.tsx')) {
    console.error('File must be a TypeScript file (.ts or .tsx)');
    process.exit(1);
  }

  try {
    console.log(`Analyzing ${filePath}...`);
    const analyzer = new FunctionCallAnalyzer(filePath);
    const functions = analyzer.analyze();

    console.log(`Found ${functions.size} functions:`);
    for (const [name, info] of functions) {
      const exportStatus = info.isExported ? '(exported)' : '(internal)';
      const calls = Array.from(info.callsTo).join(', ') || 'none';
      console.log(`  ${name} ${exportStatus} - calls: ${calls}`);
    }

    const generator = new PlantUMLGenerator();
    const diagram = generator.generateDiagram(functions);

    const outputPath = filePath.replace(/\.tsx?$/, '.plantuml');
    fs.writeFileSync(outputPath, diagram);
    
    console.log(`\nPlantUML diagram written to: ${outputPath}`);
    console.log('\nDiagram content:');
    console.log('================');
    console.log(diagram);
    
  } catch (error) {
    console.error('Error analyzing file:', error);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

export { FunctionCallAnalyzer, PlantUMLGenerator };