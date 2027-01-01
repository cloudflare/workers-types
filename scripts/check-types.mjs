import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  SyntaxKind,
  isExportDeclaration,
  isModuleBlock,
  isModuleDeclaration,
  isNamedExports,
  isStringLiteral,
  isVariableStatement,
} from "tsrs/ast";
import { createFileSystemWithLib } from "tsrs/fs";
import { API, formatDiagnostics } from "tsrs/sync";

const declareKinds = new Set([
  SyntaxKind.ClassDeclaration,
  SyntaxKind.EnumDeclaration,
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.ModuleDeclaration,
  SyntaxKind.VariableStatement,
]);

function applyEdits(source, edits) {
  let result = "";
  let offset = 0;
  for (const { start, end, text } of edits.sort((a, b) => a.start - b.start)) {
    // Blank removed tokens and declarations to preserve diagnostic line numbers.
    result +=
      source.slice(offset, start) + (text ?? source.slice(start, end).replaceAll(/[^\r\n]/g, " "));
    offset = end;
  }
  return result + source.slice(offset);
}

function replace(node, text) {
  return { start: node.getStart(), end: node.end, text };
}

function moduleMembers(statement) {
  const body = isModuleDeclaration(statement) && statement.body;
  return body && isModuleBlock(body) ? body.statements : undefined;
}

function modifier(statement, kind) {
  return statement.modifiers?.find((modifier) => modifier.kind === kind);
}

function makeAmbient(sourceFile, source) {
  const edits = [];
  // Match types/src/transforms/ambient.ts in workerd.
  for (const statement of sourceFile.statements) {
    const members = moduleMembers(statement);
    if (members && isStringLiteral(statement.name)) {
      for (const member of members) {
        const declared = modifier(member, SyntaxKind.DeclareKeyword);
        if (declared && declareKinds.has(member.kind)) {
          edits.push(replace(declared));
        }
      }
      continue;
    }

    const needsDeclare =
      declareKinds.has(statement.kind) && !modifier(statement, SyntaxKind.DeclareKeyword);
    const exported = modifier(statement, SyntaxKind.ExportKeyword);
    if (exported) {
      edits.push(replace(exported, needsDeclare ? "declare" : undefined));
    } else if (needsDeclare) {
      const start = statement.getStart();
      edits.push({ start, end: start, text: "declare " });
    }
  }
  return applyEdits(source, edits);
}

function* namedDeclarations(statements, scope = "") {
  for (const statement of statements) {
    const members = moduleMembers(statement);
    if (members) {
      yield* namedDeclarations(members, `${scope}\0${statement.name.text}`);
      continue;
    }
    let names = [statement.name?.text];
    if (isVariableStatement(statement)) {
      names = statement.declarationList.declarations.map((declaration) => declaration.name.text);
    } else if (
      isExportDeclaration(statement) &&
      statement.exportClause &&
      isNamedExports(statement.exportClause)
    ) {
      names = statement.exportClause.elements.map((specifier) => specifier.name.text);
    }
    const keys = names.filter(Boolean).map((name) => `${scope}\0${statement.kind}\0${name}`);
    if (keys.length) {
      yield { statement, keys };
    }
  }
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" });
}

using api = new API();
const sources = readdirSync("definitions", { withFileTypes: true })
  .values()
  .filter((file) => file.isFile() && file.name.endsWith(".d.ts"))
  .map((file) => resolve("definitions", file.name))
  .toArray()
  .sort()
  .map((file) => [file, readFileSync(file, "utf8")]);
const base = process.argv[2] ?? "HEAD";
const baseFiles = git("ls-tree", "-rz", "--name-only", base, "--", "definitions/")
  .split("\0")
  .filter((name) => dirname(name) === "definitions" && name.endsWith(".d.ts"));

// The base tree also claims declarations deleted by the PR. For the seed PR,
// the new declaration tree replaces the product declarations in the release.
const baseSources = baseFiles.length
  ? baseFiles.map((file) => git("show", `${base}:${file}`))
  : sources.map(([, source]) => source);
using baseSource = api.createSourceFile("base.d.ts", baseSources.join("\n"));
const productKeys = new Set(
  Array.from(namedDeclarations(baseSource.sourceFile.statements), ({ keys }) => keys).flat(),
);
const declarations = sources.map(([file, source]) => {
  using parsed = api.createSourceFile(file, source);
  return [file, makeAmbient(parsed.sourceFile, source)];
});
const published = dirname(
  fileURLToPath(import.meta.resolve("@cloudflare/workers-types/package.json")),
);

for (const [mode, entry] of [
  ["stable", "index.d.ts"],
  ["experimental", "experimental/index.d.ts"],
]) {
  const runtime = join(published, entry);
  const source = readFileSync(runtime, "utf8");
  using parsed = api.createSourceFile(runtime, source);
  const removals = namedDeclarations(parsed.sourceFile.statements)
    .filter(({ keys }) => keys.every((key) => productKeys.has(key)))
    .map(({ statement }) => replace(statement))
    .toArray();
  const inputs = [[runtime, applyEdits(source, removals)], ...declarations];
  using snapshot = api.createSnapshot({
    fileSystem: createFileSystemWithLib(inputs),
    createPrograms: [
      {
        rootFiles: inputs.map(([file]) => file),
        compilerOptions: { noEmit: true, strict: true, lib: ["lib.esnext.d.ts"], types: [] },
      },
    ],
  });
  const [program] = snapshot.operation.createdPrograms;
  const diagnostics = [
    ...program.getProgramDiagnostics(),
    ...program.getGlobalDiagnostics(),
    ...program.getSyntacticDiagnostics(),
    ...program.getSemanticDiagnostics(),
  ];
  if (diagnostics.length) {
    console.error(`Declarations fail with the published ${mode} Workers types.`);
    console.error(formatDiagnostics(diagnostics, api));
    process.exitCode = 1;
  } else {
    console.log(`Declarations pass with the published ${mode} Workers types.`);
  }
}
