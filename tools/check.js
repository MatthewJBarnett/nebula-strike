// Syntax-check ES modules with macOS JavaScriptCore.  Usage: bash tools/check.sh src/*.js
let failed = 0;
for (const f of arguments) {
  try { checkModuleSyntax(readFile(f)); print('OK   ' + f); }
  catch (e) { failed++; print('FAIL ' + f + ': ' + e); }
}
if (failed) throw new Error(failed + ' file(s) failed syntax check');
