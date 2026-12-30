import ts from "painter-typescript";
import type { LanguageAdapter, SyntaxFacts } from "./adapter.js";

const SCRIPT_KIND: Record<string, ts.ScriptKind> = {
  ".js": ts.ScriptKind.JS,
  ".jsx": ts.ScriptKind.JSX,
  ".mjs": ts.ScriptKind.JS,
  ".cjs": ts.ScriptKind.JS,
  ".ts": ts.ScriptKind.TS,
  ".tsx": ts.ScriptKind.TSX,
  ".mts": ts.ScriptKind.TS,
  ".cts": ts.ScriptKind.TS,
};
const SUPPORTED = Object.keys(SCRIPT_KIND);

function parseDiagnostics(file: ts.SourceFile): readonly ts.Diagnostic[] {
  const runtime = file as ts.SourceFile & { parseDiagnostics?: unknown };
  if (!Array.isArray(runtime.parseDiagnostics))
    throw new Error("pinned syntax diagnostics unavailable");
  return runtime.parseDiagnostics as ts.Diagnostic[];
}
function shadowPositions(source: ts.SourceFile): Map<string, number[]> {
  const positions = new Map<string, number[]>();
  const visit = (node: ts.Node): void => {
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node)) &&
      node.name &&
      ts.isIdentifier(node.name)
    ) {
      const entries = positions.get(node.name.text) ?? [];
      entries.push(node.pos);
      positions.set(node.name.text, entries);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  for (const entries of positions.values()) entries.sort((a, b) => a - b);
  return positions;
}
function unshadowed(positions: Map<string, number[]>, name: string, before: number): boolean {
  const entries = positions.get(name);
  if (!entries) return true;
  let low = 0;
  let high = entries.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (entries[middle]! < before) return false;
    high = middle;
  }
  return true;
}

export const javascriptAdapter: LanguageAdapter = {
  id: "javascript-typescript",
  version: "3",
  extensions: SUPPORTED,
  parse(path, text): SyntaxFacts {
    const extension = path.slice(path.lastIndexOf(".")).toLowerCase();
    const source = ts.createSourceFile(
      path,
      text,
      ts.ScriptTarget.Latest,
      true,
      SCRIPT_KIND[extension] ?? ts.ScriptKind.TS,
    );
    const diagnosticList = parseDiagnostics(source);
    const shadows = shadowPositions(source);
    const diagnostics = diagnosticList.map(
      (diagnostic) => `Syntax error at ${diagnostic.start ?? 0}`,
    );
    const imports: SyntaxFacts["imports"] = [];
    const declarations: SyntaxFacts["declarations"] = [];
    const calls: SyntaxFacts["calls"] = [];
    const locals: NonNullable<SyntaxFacts["locals"]> = [];
    const gaps: NonNullable<SyntaxFacts["gaps"]> = [];
    const exportedLocals = new Set<string>();
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        const spec = node.moduleSpecifier;
        if (spec && ts.isStringLiteral(spec)) {
          const bindings: SyntaxFacts["imports"][number]["bindings"] = [];
          let statementTypeOnly = false;
          if (ts.isImportDeclaration(node) && node.importClause) {
            statementTypeOnly = node.importClause.isTypeOnly;
            if (node.importClause.name)
              bindings.push({
                imported: "default",
                local: node.importClause.name.text,
                typeOnly: statementTypeOnly,
              });
            const named = node.importClause.namedBindings;
            if (named && ts.isNamespaceImport(named))
              bindings.push({ imported: "*", local: named.name.text, typeOnly: statementTypeOnly });
            if (named && ts.isNamedImports(named))
              for (const item of named.elements)
                bindings.push({
                  imported: item.propertyName?.text ?? item.name.text,
                  local: item.name.text,
                  typeOnly: statementTypeOnly || item.isTypeOnly,
                });
          } else if (ts.isExportDeclaration(node)) {
            if (node.isTypeOnly) statementTypeOnly = true;
            if (node.exportClause && ts.isNamedExports(node.exportClause))
              for (const item of node.exportClause.elements)
                bindings.push({
                  imported: item.propertyName?.text ?? item.name.text,
                  local: item.name.text,
                  typeOnly: statementTypeOnly,
                });
            if (node.exportClause && ts.isNamespaceExport(node.exportClause))
              bindings.push({
                imported: "*",
                local: node.exportClause.name.text,
                typeOnly: statementTypeOnly,
              });
            if (!spec && node.exportClause && ts.isNamedExports(node.exportClause))
              for (const item of node.exportClause.elements)
                exportedLocals.add(item.propertyName?.text ?? item.name.text);
          }
          imports.push({
            specifier: spec.text,
            start: node.getStart(source),
            end: node.end,
            typeOnly: statementTypeOnly,
            bindings,
            condition: "import",
            ...(ts.isExportDeclaration(node) ? { reExport: !!spec } : {}),
          });
        }
      } else if (
        ts.isImportEqualsDeclaration(node) &&
        ts.isExternalModuleReference(node.moduleReference) &&
        ts.isStringLiteral(node.moduleReference.expression)
      ) {
        imports.push({
          specifier: node.moduleReference.expression.text,
          start: node.getStart(source),
          end: node.end,
          typeOnly: false,
          bindings: [{ imported: "*", local: node.name.text, typeOnly: false }],
          condition: "require",
        });
      } else if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments[0] &&
        ts.isStringLiteral(node.arguments[0])
      ) {
        imports.push({
          specifier: node.arguments[0].text,
          start: node.getStart(source),
          end: node.end,
          typeOnly: false,
          bindings: [],
          condition: "import",
        });
      } else if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword
      ) {
        gaps.push({
          rule: "syntax:dynamic-import",
          reason: "computed-specifier",
          start: node.getStart(source),
          end: node.end,
        });
      } else if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "require" &&
        unshadowed(shadows, "require", node.pos) &&
        node.arguments[0] &&
        ts.isStringLiteral(node.arguments[0])
      ) {
        imports.push({
          specifier: node.arguments[0].text,
          start: node.getStart(source),
          end: node.end,
          typeOnly: false,
          bindings: [],
          condition: "require",
        });
      } else if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "require" &&
        unshadowed(shadows, "require", node.pos)
      ) {
        gaps.push({
          rule: "syntax:require",
          reason: "computed-specifier",
          start: node.getStart(source),
          end: node.end,
        });
      }
      let declaration: ts.Declaration | undefined;
      if (
        (ts.isFunctionDeclaration(node) ||
          ts.isClassDeclaration(node) ||
          ts.isInterfaceDeclaration(node) ||
          ts.isTypeAliasDeclaration(node) ||
          ts.isEnumDeclaration(node)) &&
        node.name
      )
        declaration = node;
      else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) declaration = node;
      const declarationName = declaration && (declaration as ts.NamedDeclaration).name;
      if (declaration && declarationName && ts.isIdentifier(declarationName)) {
        const name = declarationName.text;
        let exported =
          ts.canHaveModifiers(declaration) &&
          !!ts
            .getModifiers(declaration)
            ?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
        if (
          ts.isVariableDeclaration(declaration) &&
          ts.isVariableDeclarationList(declaration.parent) &&
          ts.isVariableStatement(declaration.parent.parent)
        )
          exported = !!ts
            .getModifiers(declaration.parent.parent)
            ?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
        declarations.push({
          name,
          start: declaration.getStart(source),
          end: declaration.end,
          exported,
          typeOnly:
            ts.isInterfaceDeclaration(declaration) || ts.isTypeAliasDeclaration(declaration),
          ...(ts.isFunctionLike(declaration) && declaration.type
            ? { returnType: declaration.type.getText(source) }
            : {}),
        });
        if (ts.isVariableDeclaration(declaration) && declaration.initializer) {
          const initializer = ts.isAwaitExpression(declaration.initializer)
            ? declaration.initializer.expression
            : declaration.initializer;
          const initializerCall =
            ts.isCallExpression(initializer) && ts.isIdentifier(initializer.expression)
              ? initializer.expression.text
              : undefined;
          const isConst =
            ts.isVariableDeclarationList(declaration.parent) &&
            !!(declaration.parent.flags & ts.NodeFlags.Const);
          locals.push({
            name,
            immutable: isConst,
            ...(initializerCall ? { initializerCall } : {}),
            ...(ts.isAwaitExpression(declaration.initializer) ? { awaited: true } : {}),
          });
        }
      }
      if (
        ts.isMethodDeclaration(node) &&
        (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))
      ) {
        let parent: ts.Node | undefined = node.parent;
        let objectExported = false;
        let classExported = false;
        while (parent && !ts.isSourceFile(parent)) {
          if (ts.isClassLike(parent))
            classExported = !!ts
              .getModifiers(parent)
              ?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
          const statement =
            ts.isVariableDeclaration(parent) &&
            ts.isVariableDeclarationList(parent.parent) &&
            ts.isVariableStatement(parent.parent.parent)
              ? parent.parent.parent
              : undefined;
          if (
            statement &&
            ts.isVariableDeclaration(parent) &&
            ts.isIdentifier(parent.name) &&
            ts
              .getModifiers(statement)
              ?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) &&
            parent.parent.flags & ts.NodeFlags.Const
          )
            objectExported = true;
          parent = parent.parent;
        }
        declarations.push({
          name: node.name.text,
          start: node.getStart(source),
          end: node.end,
          exported: objectExported || classExported,
          typeOnly: false,
          ...(node.parent && ts.isClassLike(node.parent) && node.parent.name
            ? { container: node.parent.name.text }
            : {}),
          ...(node.type ? { returnType: node.type.getText(source) } : {}),
        });
      }
      if (
        ts.isPropertyAssignment(node) &&
        (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
        node.initializer &&
        (ts.isFunctionExpression(node.initializer) || ts.isArrowFunction(node.initializer))
      ) {
        let parent: ts.Node | undefined = node.parent;
        let objectExported = false;
        while (parent && !ts.isSourceFile(parent)) {
          const statement =
            ts.isVariableDeclaration(parent) &&
            ts.isVariableDeclarationList(parent.parent) &&
            ts.isVariableStatement(parent.parent.parent)
              ? parent.parent.parent
              : undefined;
          if (
            statement &&
            ts.isVariableDeclaration(parent) &&
            ts.isIdentifier(parent.name) &&
            ts
              .getModifiers(statement)
              ?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) &&
            parent.parent.flags & ts.NodeFlags.Const
          )
            objectExported = true;
          parent = parent.parent;
        }
        declarations.push({
          name: node.name.text,
          start: node.getStart(source),
          end: node.end,
          exported: objectExported,
          typeOnly: false,
        });
      }
      if (ts.isCallExpression(node)) {
        const expression = node.expression;
        if (ts.isIdentifier(expression) && unshadowed(shadows, expression.text, node.pos))
          calls.push({ name: expression.text, start: node.getStart(source), end: node.end });
        else if (
          ts.isPropertyAccessExpression(expression) &&
          ts.isIdentifier(expression.expression) &&
          ts.isIdentifier(expression.name)
        )
          calls.push({
            name: expression.name.text,
            receiver: expression.expression.text,
            shadowed: !unshadowed(shadows, expression.expression.text, node.pos),
            start: node.getStart(source),
            end: node.end,
          });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    for (const declaration of declarations)
      if (exportedLocals.has(declaration.name)) declaration.exported = true;
    if (diagnostics.length) return { imports: [], declarations: [], calls: [], diagnostics };
    return { imports, declarations, calls, locals, gaps, diagnostics };
  },
};
