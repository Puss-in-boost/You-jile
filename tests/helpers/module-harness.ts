import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";

/** Execute the real TypeScript module with explicitly supplied dependency doubles. */
export function loadMockedModule<T>(
  sourceFile: string,
  imports: Record<string, unknown>,
  globals: Record<string, unknown> = {},
): T {
  const filename = resolve(sourceFile);
  const { outputText } = ts.transpileModule(readFileSync(filename, "utf8"), {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      jsx: ts.JsxEmit.ReactJSX,
    },
  });
  const loadedModule = { exports: {} };
  runInNewContext(outputText, {
    module: loadedModule,
    exports: loadedModule.exports,
    require(id: string) {
      if (!Object.hasOwn(imports, id)) {
        throw new Error(`Unexpected dependency in isolated module test: ${id}`);
      }
      return imports[id];
    },
    Error,
    console,
    crypto: globalThis.crypto,
    ...globals,
  }, { filename });
  return loadedModule.exports as T;
}
