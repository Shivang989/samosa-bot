const fs = require("fs");
const p = "src/cli/smoke-test.ts";
const lines = fs.readFileSync(p, "utf8").split("\n");

const passedIdx = lines.findIndex((l) => l.includes("const passedChecks = checks.filter"));
if (passedIdx === -1) throw new Error("Could not find passedChecks in " + p);

// Remove the extra top-level `}` immediately preceding `const passedChecks`
let removed = false;
for (let i = passedIdx - 1; i >= Math.max(0, passedIdx - 5); i--) {
  if (lines[i].trim() === "}") {
    lines.splice(i, 1);
    removed = true;
    break;
  }
}
if (!removed) throw new Error("Could not find extra closing brace before passedChecks");

// Restore the closing `}` for `if (require.main === module) {` at EOF
const fixed = lines.join("\n").trimEnd() + "\n}\n";
const opens = (fixed.match(/\{/g) || []).length;
const closes = (fixed.match(/\}/g) || []).length;
if (opens !== closes) {
  throw new Error(`Brace count mismatch in ${p}: opens=${opens}, closes=${closes}`);
}

fs.writeFileSync(p, fixed, "utf8");
console.log(`FIXED: ${p} (balanced braces: ${opens}/${closes})`);
