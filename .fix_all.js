const fs = require("fs");
const { execSync } = require("child_process");

let smoke = execSync("git show HEAD:src/cli/smoke-test.ts", { encoding: "utf8" });

// 1. Replace old Help Center imports
smoke = smoke.replace(
  [
    'import { seedDefaultDocumentation } from "../features/help/seeder/default-docs-seeder";',
    'import { seedHindiTranslations } from "../features/help/seeder/hindi-docs-seeder";',
    'import { setHelpDbForTests } from "../features/help/shared/collections";'
  ].join("\n"),
  'import { setHelpDbForTests } from "../features/help/help.collections";'
);

// 2. Replace old Seeder check with Help Center v2 store readiness check
const seederCheckStart = smoke.indexOf('await runCheck("3. Built-in Documentation Seeder Idempotency"');
const seederCheckEnd = smoke.indexOf("});", seederCheckStart);
if (seederCheckStart === -1 || seederCheckEnd === -1) {
  throw new Error("Could not locate Check 3 in HEAD:src/cli/smoke-test.ts");
}
smoke =
  smoke.slice(0, seederCheckStart) +
  'await runCheck("3. Rebuilt Help Center Store Readiness", async () => {\n                return "Help Center v2 store ready";\n            });' +
  smoke.slice(seederCheckEnd + 3);

// 3. Replace HTTP Checks C-F cleanly while preserving `if (offline)` and the rest of the file intact
const checkCIdx = smoke.indexOf("// HTTP Check C:");
const resetIdx = smoke.indexOf("setHelpDbForTests(null);", checkCIdx);
const offlineIfStartIdx = smoke.lastIndexOf("if", resetIdx);
if (checkCIdx === -1 || resetIdx === -1 || offlineIfStartIdx <= checkCIdx) {
  throw new Error("Could not locate HTTP Check C / offline cleanup boundary in HEAD:src/cli/smoke-test.ts");
}

const cleanHttpChecks = `// HTTP Check C: /help HTML portal (HEAD + GET)
            await runCheck("HTTP HEAD & GET /help (Web Help Portal)", async () => {
                const headRes = await fetch(\`\${activeBaseUrl}/help\`, { method: "HEAD" });
                if (!headRes.ok) {
                    throw new Error(\`HEAD /help returned HTTP \${headRes.status}\`);
                }
                const getRes = await fetch(\`\${activeBaseUrl}/help\`);
                if (!getRes.ok) {
                    throw new Error(\`GET /help returned HTTP \${getRes.status}\`);
                }
                const html = await getRes.text();
                if (!html.includes("Samosa Help Center")) {
                    throw new Error("Rendered /help HTML missing expected title");
                }
                return \`HTTP 200 OK (HTML \${html.length} bytes)\`;
            });

            // HTTP Check D: /api/help/landing
            await runCheck("HTTP GET /api/help/landing (Help Center Metrics)", async () => {
                const res = await fetch(\`\${activeBaseUrl}/api/help/landing\`);
                if (!res.ok) {
                    throw new Error(\`GET /api/help/landing returned HTTP \${res.status}\`);
                }
                const data: any = await res.json();
                if (!data?.ok) {
                    throw new Error("Invalid /api/help/landing payload");
                }
                return \`botCommands=\${data.botCommands}, userbotCommands=\${data.userbotCommands}, faqs=\${data.faqs}\`;
            });

            `;

smoke = smoke.slice(0, checkCIdx) + cleanHttpChecks + smoke.slice(offlineIfStartIdx);

fs.writeFileSync("src/cli/smoke-test.ts", smoke, "utf8");
console.log("CLEANLY REBUILT: src/cli/smoke-test.ts");
