/**
 * Real dynamic `import()` from CommonJS.
 *
 * TypeScript rewrites `await import('pkg')` to `require('pkg')` when compiling
 * to CommonJS, which throws ERR_REQUIRE_ESM for ESM-only packages (e.g.
 * `better-auth`). Constructing the import through `new Function` keeps it a
 * genuine runtime `import()` that Node's ESM loader handles.
 */
export const importEsm = new Function(
  'specifier',
  'return import(specifier)',
) as <T = any>(specifier: string) => Promise<T>;

/**
 * Vercel's Node File Trace only follows literal require()/import() specifiers.
 * The real loads pass a runtime string to `import()`, which the tracer cannot
 * see, so reference every ESM-only package literally here to keep it in the
 * serverless bundle. This function is never called at runtime.
 */
function traceEsmSpecifiers(): void {
  require.resolve('better-auth');
  require.resolve('better-auth/api');
  require.resolve('better-auth/node');
  require.resolve('better-auth/plugins');
  require.resolve('@better-auth/kysely-adapter');
  require.resolve('kysely');
}

// Referenced so the emitted function (and its literals) stay in the bundle.
void traceEsmSpecifiers;
