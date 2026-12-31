// Test-only ESM loader: resolves "@/" to src/ and extensionless relative
// imports to their .ts files so node --experimental-strip-types can import
// the real TypeScript sources without a build step.
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

function withExt(p) {
  if (path.extname(p)) return p;
  if (fs.existsSync(p + ".ts")) return p + ".ts";
  return p;
}

export async function resolve(specifier, context, next) {
  if (specifier.startsWith("@/")) {
    return { url: pathToFileURL(withExt(path.join(ROOT, "src", specifier.slice(2)))).href, shortCircuit: true };
  }
  if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith("file://")) {
    const base = path.dirname(fileURLToPath(context.parentURL));
    return { url: pathToFileURL(withExt(path.join(base, specifier))).href, shortCircuit: true };
  }
  return next(specifier, context);
}

