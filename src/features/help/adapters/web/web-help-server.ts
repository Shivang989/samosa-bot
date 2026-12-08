import http from "http";
import { URL } from "url";
import { HelpDocRepo } from "../../help.doc-repo";
import { FaqRepo } from "../../help.faq-repo";

function escapeHtml(raw: string): string {
    return String(raw || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

export async function handleWebHelpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
): Promise<boolean> {
    const method = (req.method || "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") return false;
    const url = new URL(req.url || "/", "http://127.0.0.1");

    if (url.pathname === "/api/help/landing") {
        const [botDocs, userbotDocs, faqs] = await Promise.all([
            HelpDocRepo.listSectionDocs("bot", false).catch(() => []),
            HelpDocRepo.listSectionDocs("userbot", false).catch(() => []),
            FaqRepo.listAllOrdered().catch(() => [])
        ]);
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(
            method === "HEAD"
                ? undefined
                : JSON.stringify({
                      ok: true,
                      botCommands: botDocs.length,
                      userbotCommands: userbotDocs.length,
                      faqs: faqs.length
                  })
        );
        return true;
    }

    if (url.pathname === "/help" || url.pathname === "/help/") {
        const [botDocs, userbotDocs, faqs] = await Promise.all([
            HelpDocRepo.listSectionDocs("bot", false).catch(() => []),
            HelpDocRepo.listSectionDocs("userbot", false).catch(() => []),
            FaqRepo.listAllOrdered().catch(() => [])
        ]);
        const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Samosa Help Center</title></head>
<body>
<h1>Samosa Help Center</h1>
<h2>Bot Commands (${botDocs.length})</h2>
<ul>${botDocs.map((d) => `<li><strong>${escapeHtml(d.displayName)}</strong>: ${escapeHtml(d.explanation || "No Explanation")}</li>`).join("")}</ul>
<h2>Userbot Commands (${userbotDocs.length})</h2>
<ul>${userbotDocs.map((d) => `<li><strong>${escapeHtml(d.displayName)}</strong>: ${escapeHtml(d.explanation || "No Explanation")}</li>`).join("")}</ul>
<h2>FAQs (${faqs.length})</h2>
<ol>${faqs.map((f) => `<li><strong>${escapeHtml(f.questionText)}</strong><br/>A. ${escapeHtml(f.answerText || "Not Answered")}</li>`).join("")}</ol>
</body>
</html>`;
        res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy": "default-src 'self'"
        });
        res.end(method === "HEAD" ? undefined : html);
        return true;
    }

    return false;
}

