import http from "http";
import { URL } from "url";
import { SearchService } from "../../search/search-service";
import { HelpCenterEngine } from "../../shared/help-engine";
import { TranslationService } from "../../translations/translation-service";
import { TutorialService } from "../../tutorials/tutorial-service";

function escapeHtml(raw: string): string {
    return String(raw || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function safeJsonForScript(obj: unknown): string {
    return JSON.stringify(obj)
        .replace(/</g, "\\u003c")
        .replace(/>/g, "\\u003e")
        .replace(/&/g, "\\u0026");
}

function sendJson(
    res: http.ServerResponse,
    statusCode: number,
    payload: unknown,
    headOnly = false
): void {
    res.writeHead(statusCode, {
        "Content-Type": "application/json; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store"
    });
    res.end(headOnly ? undefined : JSON.stringify(payload));
}

function sendHtml(
    res: http.ServerResponse,
    statusCode: number,
    html: string,
    headOnly = false
): void {
    res.writeHead(statusCode, {
        "Content-Type": "text/html; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "SAMEORIGIN",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; media-src 'self' https:; connect-src 'self'"
    });
    res.end(headOnly ? undefined : html);
}

async function readJsonBody(req: http.IncomingMessage, maxBytes = 16 * 1024): Promise<Record<string, any>> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let total = 0;
        req.on("data", (chunk: Buffer) => {
            total += chunk.length;
            if (total > maxBytes) {
                reject(new Error("Request payload too large."));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => {
            try {
                const raw = Buffer.concat(chunks).toString("utf8").trim();
                resolve(raw ? JSON.parse(raw) : {});
            } catch {
                reject(new Error("Invalid JSON body."));
            }
        });
        req.on("error", reject);
    });
}

function getClientIp(req: http.IncomingMessage): string {
    const forwarded = req.headers["x-forwarded-for"];
    if (typeof forwarded === "string" && forwarded.trim()) {
        return `web:${forwarded.split(",")[0].trim()}`;
    }
    return `web:${req.socket?.remoteAddress || "anon"}`;
}

async function resolveRequestLanguage(
    url: URL,
    req: http.IncomingMessage
): Promise<string> {
    const queryLang = url.searchParams.get("lang");
    if (queryLang && queryLang.trim()) {
        return TranslationService.resolveBestSupportedLanguage(queryLang);
    }
    const acceptLang =
        typeof req.headers["accept-language"] === "string"
            ? req.headers["accept-language"]
            : "";
    return TranslationService.resolveBestSupportedLanguage(acceptLang);
}

export async function renderWebHelpCenterHtml(languageCode: string): Promise<string> {
    const [landing, categories, commandsRes, tutorials, faqs] = await Promise.all([
        HelpCenterEngine.getLandingData({
            platform: "web",
            languageCode,
            actorRole: "USER"
        }),
        HelpCenterEngine.listCategories({
            platform: "web",
            languageCode,
            actorRole: "USER"
        }),
        HelpCenterEngine.listCommands({
            platform: "web",
            languageCode,
            actorRole: "USER",
            page: 0,
            pageSize: 100
        }),
        HelpCenterEngine.listTutorials({
            platform: "web",
            languageCode,
            actorRole: "USER"
        }),
        HelpCenterEngine.listFaqs({
            platform: "web",
            languageCode,
            actorRole: "USER"
        })
    ]);

    const initialPayload = {
        languageCode: landing.languageCode,
        availableLanguages: landing.availableLanguages,
        landing,
        categories,
        commands: commandsRes.items,
        tutorials,
        faqs
    };

    const langOptionsHtml = landing.availableLanguages
        .map(
            (l) =>
                `<option value="${escapeHtml(l.code)}"${l.code === landing.languageCode ? " selected" : ""}>${escapeHtml(l.nativeName)} (${escapeHtml(l.code.toUpperCase())})</option>`
        )
        .join("");

    const categoryPillsHtml = [
        `<button class="pill active" data-cat="">All (${commandsRes.total})</button>`,
        ...categories.map(
            (c) =>
                `<button class="pill" data-cat="${escapeHtml(c.categoryId)}">${escapeHtml(c.icon)} ${escapeHtml(c.name)} (${c.commandCount})</button>`
        )
    ].join("");

    const commandCardsHtml =
        commandsRes.items.length === 0
            ? `<div class="empty">No published commands available yet.</div>`
            : commandsRes.items
                  .map(
                      (c) => `
                <article class="card cmd-card" data-key="${escapeHtml(c.commandKey)}" data-cat="${escapeHtml(c.categoryId)}">
                    <div class="card-top">
                        <h3>${escapeHtml(c.commandName)}</h3>
                        <span class="badge">${escapeHtml(c.availablePlatformsLabel)}</span>
                    </div>
                    <code class="syntax">${escapeHtml(c.syntax)}</code>
                    <p>${escapeHtml(c.shortDescription)}</p>
                    <div class="card-footer">
                        <span class="perm">Permission: ${escapeHtml(c.requiredPermissions)}</span>
                        <button class="btn-link" onclick="openCommand('${escapeHtml(c.commandKey)}')">Details →</button>
                    </div>
                </article>`
                  )
                  .join("");

    const tutorialCardsHtml =
        tutorials.length === 0
            ? `<div class="empty">No published tutorials available yet.</div>`
            : tutorials
                  .map(
                      (t) => `
                <article class="card">
                    <div class="card-top">
                        <h3>${t.kind === "VIDEO_WRITTEN" ? "🎥" : "🎓"} ${escapeHtml(t.title)}</h3>
                        <span class="badge">${t.stepCount} steps</span>
                    </div>
                    <p>${escapeHtml(t.summary)}</p>
                    <div class="card-footer">
                        <span class="perm">${escapeHtml(t.kind)}</span>
                        <button class="btn-link" onclick="openTutorial('${escapeHtml(t.tutorialId)}')">Start Tutorial →</button>
                    </div>
                </article>`
                  )
                  .join("");

    const faqItemsHtml =
        faqs.length === 0
            ? `<div class="empty">No FAQs published yet.</div>`
            : faqs
                  .map(
                      (f) => `
                <details class="faq-item">
                    <summary>${escapeHtml(f.question)}</summary>
                    <p>${escapeHtml(f.answer)}</p>
                </details>`
                  )
                  .join("");

    return `<!DOCTYPE html>
<html lang="${escapeHtml(landing.languageCode)}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Samosa Help Center — Documentation, Commands & Tutorials</title>
<style>
  :root {
    --bg: #0f172a;
    --surface: #1e293b;
    --surface-2: #273549;
    --border: #334155;
    --text: #f8fafc;
    --muted: #94a3b8;
    --accent: #f59e0b;
    --accent-2: #38bdf8;
    --ok: #22c55e;
    --err: #ef4444;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: var(--bg);
    color: var(--text);
    line-height: 1.55;
  }
  header {
    background: linear-gradient(135deg, #1e293b 0%, #0f172a 100%);
    border-bottom: 1px solid var(--border);
    padding: 1.5rem 1.25rem;
  }
  .container { max-width: 1080px; margin: 0 auto; }
  .top-bar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 1rem; }
  .brand h1 { margin: 0; font-size: 1.5rem; color: var(--accent); }
  .brand p { margin: 0.25rem 0 0; color: var(--muted); font-size: 0.92rem; }
  select, input[type="search"] {
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 0.55rem 0.85rem;
    font-size: 0.95rem;
  }
  .search-wrap { margin-top: 1.25rem; display: flex; gap: 0.6rem; }
  .search-wrap input { flex: 1; }
  .stats { display: flex; flex-wrap: wrap; gap: 0.75rem; margin-top: 1rem; font-size: 0.85rem; color: var(--muted); }
  .stat-chip { background: var(--surface); border: 1px solid var(--border); padding: 0.25rem 0.65rem; border-radius: 999px; }
  main { padding: 1.5rem 1.25rem 3rem; }
  h2 { font-size: 1.2rem; margin: 1.75rem 0 0.9rem; color: var(--accent-2); }
  .pills { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-bottom: 1rem; }
  .pill {
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 0.4rem 0.85rem;
    cursor: pointer;
    font-size: 0.88rem;
  }
  .pill.active { background: var(--accent); color: #0f172a; border-color: var(--accent); font-weight: 600; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: 1rem; }
  .card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 1rem;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }
  .card-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 0.5rem; }
  .card h3 { margin: 0; font-size: 1.05rem; }
  .badge { background: var(--surface-2); color: var(--accent-2); padding: 0.15rem 0.55rem; border-radius: 6px; font-size: 0.75rem; white-space: nowrap; }
  code.syntax { display: inline-block; margin: 0.6rem 0; background: #0b1220; color: var(--accent); padding: 0.3rem 0.6rem; border-radius: 6px; font-size: 0.9rem; }
  .card p { margin: 0.25rem 0 0.85rem; color: var(--muted); font-size: 0.92rem; }
  .card-footer { display: flex; justify-content: space-between; align-items: center; border-top: 1px solid var(--border); padding-top: 0.65rem; font-size: 0.82rem; color: var(--muted); }
  .btn-link { background: none; border: none; color: var(--accent); font-weight: 600; cursor: pointer; padding: 0; font-size: 0.88rem; }
  .faq-item { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 0.85rem 1rem; margin-bottom: 0.65rem; }
  .faq-item summary { cursor: pointer; font-weight: 600; }
  .faq-item p { margin: 0.6rem 0 0; color: var(--muted); }
  .modal-backdrop {
    display: none; position: fixed; inset: 0; background: rgba(2, 6, 23, 0.78);
    align-items: center; justify-content: center; padding: 1rem; z-index: 50;
  }
  .modal-backdrop.open { display: flex; }
  .modal {
    background: var(--surface); border: 1px solid var(--border); border-radius: 14px;
    max-width: 680px; width: 100%; max-height: 86vh; overflow-y: auto; padding: 1.35rem;
  }
  .modal-head { display: flex; justify-content: space-between; align-items: center; gap: 1rem; }
  .close-btn { background: var(--surface-2); color: var(--text); border: 1px solid var(--border); border-radius: 8px; padding: 0.35rem 0.7rem; cursor: pointer; }
  .quiz-opt { display: block; width: 100%; text-align: left; margin: 0.45rem 0; padding: 0.65rem 0.85rem; background: var(--surface-2); color: var(--text); border: 1px solid var(--border); border-radius: 8px; cursor: pointer; }
  .quiz-opt:hover { border-color: var(--accent); }
  .empty { color: var(--muted); font-style: italic; padding: 1rem 0; }
</style>
</head>
<body>
<header>
  <div class="container">
    <div class="top-bar">
      <div class="brand">
        <h1>🥟 Samosa Help Center</h1>
        <p>Unified documentation for Samosa Bot &amp; Userbot</p>
      </div>
      <div>
        <label for="langSelect" style="font-size:0.85rem;color:var(--muted);margin-right:0.4rem;">Language:</label>
        <select id="langSelect" onchange="changeLanguage(this.value)">${langOptionsHtml}</select>
      </div>
    </div>
    <div class="search-wrap">
      <input id="searchInput" type="search" placeholder="Search commands, syntax, aliases, categories, or guides..." oninput="onSearchInput(this.value)" />
    </div>
    <div class="stats">
      <span class="stat-chip">Commands: ${landing.commandCount}</span>
      <span class="stat-chip">Categories: ${landing.categoryCount}</span>
      <span class="stat-chip">Guides: ${landing.guideCount}</span>
      <span class="stat-chip">Tutorials: ${landing.tutorialCount}</span>
      <span class="stat-chip">Videos: ${landing.videoCount}</span>
    </div>
  </div>
</header>

<main class="container">
  <section id="searchResultsSection" style="display:none;">
    <h2>🔎 Search Results</h2>
    <div id="searchResultsGrid" class="grid"></div>
  </section>

  <section>
    <h2>📚 Commands &amp; Categories</h2>
    <div id="categoryPills" class="pills">${categoryPillsHtml}</div>
    <div id="commandsGrid" class="grid">${commandCardsHtml}</div>
  </section>

  <section>
    <h2>🎓 Interactive Tutorials &amp; Video Guides</h2>
    <div id="tutorialsGrid" class="grid">${tutorialCardsHtml}</div>
  </section>

  <section>
    <h2>❓ Frequently Asked Questions</h2>
    <div id="faqsList">${faqItemsHtml}</div>
  </section>
</main>

<div id="detailModal" class="modal-backdrop" onclick="if(event.target===this)closeModal()">
  <div class="modal">
    <div class="modal-head">
      <h3 id="modalTitle" style="margin:0;color:var(--accent);"></h3>
      <button class="close-btn" onclick="closeModal()">Close ✕</button>
    </div>
    <div id="modalBody" style="margin-top:1rem;"></div>
  </div>
</div>

<script>
window.__SAMOSA_HELP__ = ${safeJsonForScript(initialPayload)};
let activeLang = window.__SAMOSA_HELP__.languageCode || "en";
let searchTimer = null;

function esc(s) {
  return String(s || "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}

function changeLanguage(lang) {
  const url = new URL(window.location.href);
  url.searchParams.set("lang", lang);
  window.location.href = url.toString();
}

document.getElementById("categoryPills").addEventListener("click", (e) => {
  const btn = e.target.closest(".pill");
  if (!btn) return;
  document.querySelectorAll(".pill").forEach((p) => p.classList.remove("active"));
  btn.classList.add("active");
  const cat = btn.getAttribute("data-cat") || "";
  document.querySelectorAll(".cmd-card").forEach((card) => {
    card.style.display = (!cat || card.getAttribute("data-cat") === cat) ? "flex" : "none";
  });
});

function onSearchInput(q) {
  clearTimeout(searchTimer);
  const trimmed = q.trim();
  const sec = document.getElementById("searchResultsSection");
  if (!trimmed) {
    sec.style.display = "none";
    return;
  }
  searchTimer = setTimeout(async () => {
    const res = await fetch("/api/help/search?q=" + encodeURIComponent(trimmed) + "&lang=" + encodeURIComponent(activeLang));
    const data = await res.json();
    const grid = document.getElementById("searchResultsGrid");
    sec.style.display = "block";
    if ((!data.commands || data.commands.length === 0) && (!data.guides || data.guides.length === 0)) {
      grid.innerHTML = '<div class="empty">No matching published commands or guides found.</div>';
      return;
    }
    const cmdHtml = (data.commands || []).map((c) =>
      '<article class="card"><div class="card-top"><h3>' + esc(c.commandName) + '</h3><span class="badge">' + esc(c.categoryName) + '</span></div>' +
      '<code class="syntax">' + esc(c.syntax) + '</code><p>' + esc(c.shortDescription) + '</p>' +
      '<div class="card-footer"><span>' + esc(c.requiredPermissions) + '</span><button class="btn-link" onclick="openCommand(\\'' + esc(c.commandKey) + '\\')">Details →</button></div></article>'
    ).join("");
    const guideHtml = (data.guides || []).map((g) =>
      '<article class="card"><div class="card-top"><h3>📖 ' + esc(g.title) + '</h3><span class="badge">Guide</span></div>' +
      '<p>' + esc(g.intro) + '</p>' +
      '<div class="card-footer"><span>Guide</span><button class="btn-link" onclick="openGuide(\\'' + esc(g.guideId) + '\\')">Read Guide →</button></div></article>'
    ).join("");
    grid.innerHTML = cmdHtml + guideHtml;
  }, 180);
}

function showModal(title, html) {
  document.getElementById("modalTitle").textContent = title;
  document.getElementById("modalBody").innerHTML = html;
  document.getElementById("detailModal").classList.add("open");
}

function closeModal() {
  document.getElementById("detailModal").classList.remove("open");
}

async function openCommand(key) {
  const res = await fetch("/api/help/command/" + encodeURIComponent(key) + "?lang=" + encodeURIComponent(activeLang));
  if (!res.ok) return;
  const d = await res.json();
  let html = '<p>' + esc(d.shortDescription) + '</p>' +
    '<p><strong>Syntax:</strong> <code class="syntax">' + esc(d.syntax) + '</code></p>' +
    '<p><strong>Category:</strong> ' + esc(d.categoryName) + ' · <strong>Platforms:</strong> ' + esc(d.availablePlatformsLabel) + ' · <strong>Permission:</strong> ' + esc(d.requiredPermissions) + '</p>';
  if (d.aliases && d.aliases.length) html += '<p><strong>Aliases:</strong> ' + d.aliases.map(esc).join(", ") + '</p>';
  if (d.explanation) html += '<h4>Explanation</h4><p>' + esc(d.explanation) + '</p>';
  if (d.usageExample) html += '<h4>Example</h4><pre style="background:#0b1220;padding:0.75rem;border-radius:8px;overflow:auto;">' + esc(d.usageExample) + '</pre>';
  if (d.relatedGuideId) html += '<p><button class="btn-link" onclick="openGuide(\\'' + esc(d.relatedGuideId) + '\\')">📖 Read Full Guide →</button></p>';
  if (d.relatedTutorialId) html += '<p><button class="btn-link" onclick="openTutorial(\\'' + esc(d.relatedTutorialId) + '\\')">🎓 Start Interactive Tutorial →</button></p>';
  showModal(d.commandName, html);
}

async function openGuide(id) {
  const res = await fetch("/api/help/guide/" + encodeURIComponent(id) + "?lang=" + encodeURIComponent(activeLang));
  if (!res.ok) return;
  const g = await res.json();
  let mediaHtml = "";
  if (g.mediaAssets && g.mediaAssets.length) {
    mediaHtml = g.mediaAssets.filter((m) => m.webUrl).map((m) =>
      m.assetType === "video"
        ? '<video controls style="max-width:100%;border-radius:8px;margin:0.5rem 0;" src="' + esc(m.webUrl) + '"></video>'
        : '<img style="max-width:100%;border-radius:8px;margin:0.5rem 0;" src="' + esc(m.webUrl) + '" alt="' + esc(m.name) + '" />'
    ).join("");
  }
  showModal(g.title, mediaHtml + '<pre style="white-space:pre-wrap;font-family:inherit;">' + esc(g.renderedBody) + '</pre>');
}

async function openTutorial(id) {
  const res = await fetch("/api/help/tutorial/" + encodeURIComponent(id) + "?lang=" + encodeURIComponent(activeLang));
  if (!res.ok) return;
  const t = await res.json();
  renderTutorialStep(t, 0);
}

function renderTutorialStep(t, idx) {
  const step = t.steps[idx];
  if (!step) return;
  let html = '<p style="color:var(--muted);">Step ' + (idx + 1) + ' of ' + t.steps.length + '</p>' +
    '<h4>' + esc(step.title) + '</h4>' +
    '<p>' + esc(step.isQuiz ? step.question : step.body) + '</p>';
  if (step.isQuiz && step.options) {
    html += step.options.map((o) =>
      '<button class="quiz-opt" onclick="submitQuiz(\\'' + esc(t.tutorialId) + '\\',\\'' + esc(step.stepId) + '\\',\\'' + esc(o.optionId) + '\\',' + idx + ')">' +
      esc(o.optionId) + '. ' + esc(o.label) + '</button>'
    ).join("") + '<div id="quizFeedback" style="margin-top:0.75rem;"></div>';
  }
  html += '<div style="display:flex;justify-content:space-between;margin-top:1.25rem;">' +
    (idx > 0 ? '<button class="close-btn" id="prevStepBtn">← Previous</button>' : '<span></span>') +
    (idx + 1 < t.steps.length ? '<button class="close-btn" id="nextStepBtn"' + (step.isQuiz ? ' disabled' : '') + '>Next Step →</button>' : '<button class="close-btn" id="finishTutBtn"' + (step.isQuiz ? ' disabled' : '') + ' onclick="closeModal()">Complete ✓</button>') +
    '</div>';
  showModal(t.title, html);
  const prevBtn = document.getElementById("prevStepBtn");
  if (prevBtn) prevBtn.onclick = () => renderTutorialStep(t, idx - 1);
  const nextBtn = document.getElementById("nextStepBtn");
  if (nextBtn) nextBtn.onclick = () => renderTutorialStep(t, idx + 1);
}

async function submitQuiz(tutId, stepId, optionId, idx) {
  const res = await fetch("/api/help/tutorial/" + encodeURIComponent(tutId) + "/quiz", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ stepId, optionId })
  });
  const data = await res.json();
  const fb = document.getElementById("quizFeedback");
  if (data.correct) {
    fb.innerHTML = '<span style="color:var(--ok);font-weight:600;">✅ Correct! ' + esc(data.explanation || '') + '</span>';
    const nextBtn = document.getElementById("nextStepBtn");
    if (nextBtn) nextBtn.disabled = false;
    const finishBtn = document.getElementById("finishTutBtn");
    if (finishBtn) finishBtn.disabled = false;
  } else {
    fb.innerHTML = '<span style="color:var(--err);font-weight:600;">❌ Incorrect. Try another option.</span>';
  }
}
</script>
</body>
</html>`;
}

/**
 * Handles HTTP requests targeting `/help`, `/help/*`, or `/api/help/*`.
 * Returns `true` if the request was handled by the Help Center Web Portal/API,
 * or `false` so existing routes (`/live`, `/health`, etc.) continue untouched.
 */
export async function handleWebHelpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
): Promise<boolean> {
    const rawUrl = req.url || "/";
    const parsedUrl = new URL(rawUrl, "http://localhost");
    const pathname = parsedUrl.pathname.replace(/\/+$/, "") || "/";

    if (
        pathname !== "/help" &&
        !pathname.startsWith("/help/") &&
        !pathname.startsWith("/api/help")
    ) {
        return false;
    }

    try {
        const rawMethod = (req.method || "GET").toUpperCase();
        const isHead = rawMethod === "HEAD";
        const method = isHead ? "GET" : rawMethod;
        const lang = await resolveRequestLanguage(parsedUrl, req);

        // 1. HTML Web Portal: GET / HEAD /help
        if (method === "GET" && (pathname === "/help" || pathname.startsWith("/help/"))) {
            const html = await renderWebHelpCenterHtml(lang);
            sendHtml(res, 200, html, isHead);
            return true;
        }

        // 2. Public REST API: /api/help/*
        if (method === "GET" && pathname === "/api/help/landing") {
            const landing = await HelpCenterEngine.getLandingData({
                platform: "web",
                languageCode: lang,
                actorRole: "USER"
            });
            sendJson(res, 200, landing);
            return true;
        }

        if (method === "GET" && pathname === "/api/help/categories") {
            const categories = await HelpCenterEngine.listCategories({
                platform: "web",
                languageCode: lang,
                actorRole: "USER"
            });
            sendJson(res, 200, { languageCode: lang, categories });
            return true;
        }

        if (method === "GET" && pathname === "/api/help/commands") {
            const categoryId = parsedUrl.searchParams.get("category") || undefined;
            const page = Math.max(0, Number(parsedUrl.searchParams.get("page") || "0") || 0);
            const pageSize = Math.max(
                1,
                Math.min(100, Number(parsedUrl.searchParams.get("pageSize") || "20") || 20)
            );
            const list = await HelpCenterEngine.listCommands({
                platform: "web",
                languageCode: lang,
                actorRole: "USER",
                categoryId,
                page,
                pageSize
            });
            sendJson(res, 200, { languageCode: lang, ...list });
            return true;
        }

        if (method === "GET" && pathname.startsWith("/api/help/command/")) {
            const commandKey = decodeURIComponent(pathname.slice("/api/help/command/".length));
            const detail = await HelpCenterEngine.getCommandDetails({
                platform: "web",
                languageCode: lang,
                actorRole: "USER",
                commandKey
            });
            if (!detail) {
                sendJson(res, 404, { error: "Command not found or not publicly available." });
                return true;
            }
            sendJson(res, 200, { languageCode: lang, ...detail });
            return true;
        }

        if (method === "GET" && pathname.startsWith("/api/help/guide/")) {
            const guideId = decodeURIComponent(pathname.slice("/api/help/guide/".length));
            const guide = await HelpCenterEngine.getGuideDetails({
                platform: "web",
                languageCode: lang,
                actorRole: "USER",
                guideId
            });
            if (!guide) {
                sendJson(res, 404, { error: "Guide not found or not publicly available." });
                return true;
            }
            // Sanitize mediaAssets to expose ONLY public webUrl & assetType (never internal Telegram file IDs)
            const publicMedia = guide.mediaAssets.map((m) => ({
                mediaId: m.mediaId,
                name: m.name,
                description: m.description,
                assetType: m.assetType,
                webUrl: m.webUrl || null
            }));
            sendJson(res, 200, {
                languageCode: lang,
                guideId: guide.guideId,
                title: guide.title,
                intro: guide.intro,
                renderedBody: guide.renderedBody,
                relatedCommandKey: guide.relatedCommandKey,
                tutorialIds: guide.tutorialIds,
                mediaAssets: publicMedia
            });
            return true;
        }

        if (method === "GET" && pathname === "/api/help/tutorials") {
            const videoOnly = parsedUrl.searchParams.get("videoOnly") === "true";
            const tutorials = await HelpCenterEngine.listTutorials({
                platform: "web",
                languageCode: lang,
                actorRole: "USER",
                videoOnly
            });
            sendJson(res, 200, { languageCode: lang, tutorials });
            return true;
        }

        if (method === "GET" && pathname.startsWith("/api/help/tutorial/")) {
            const tutorialId = decodeURIComponent(pathname.slice("/api/help/tutorial/".length));
            const tutorial = await TutorialService.getLocalizedTutorialForUser(
                tutorialId,
                "web",
                lang
            );
            if (!tutorial) {
                sendJson(res, 404, { error: "Tutorial not found or not publicly available." });
                return true;
            }
            const publicMedia = tutorial.mediaAssets.map((m) => ({
                mediaId: m.mediaId,
                name: m.name,
                assetType: m.assetType,
                webUrl: m.webUrl || null
            }));
            sendJson(res, 200, {
                languageCode: lang,
                ...tutorial,
                mediaAssets: publicMedia
            });
            return true;
        }

        if (
            method === "POST" &&
            pathname.startsWith("/api/help/tutorial/") &&
            pathname.endsWith("/quiz")
        ) {
            const inner = pathname.slice(
                "/api/help/tutorial/".length,
                pathname.length - "/quiz".length
            );
            const tutorialId = decodeURIComponent(inner);
            const body = await readJsonBody(req);
            const stepId = String(body.stepId || "").trim();
            const optionId = String(body.optionId || "").trim();
            if (!stepId || !optionId) {
                sendJson(res, 400, { error: "stepId and optionId are required." });
                return true;
            }
            const result = await TutorialService.evaluateQuizAnswer(tutorialId, stepId, optionId);
            if (!result.validStep) {
                sendJson(res, 404, { error: "Quiz step not found." });
                return true;
            }
            sendJson(res, 200, {
                correct: result.correct,
                selectedOptionId: result.selectedOptionId,
                explanation: result.correct ? result.explanation : undefined
            });
            return true;
        }

        if (method === "GET" && pathname === "/api/help/faqs") {
            const faqs = await HelpCenterEngine.listFaqs({
                platform: "web",
                languageCode: lang,
                actorRole: "USER"
            });
            sendJson(res, 200, { languageCode: lang, faqs });
            return true;
        }

        if (method === "GET" && pathname === "/api/help/search") {
            const query = parsedUrl.searchParams.get("q") || "";
            const page = Math.max(0, Number(parsedUrl.searchParams.get("page") || "0") || 0);
            const results = await SearchService.search({
                query,
                platform: "web",
                languageCode: lang,
                actorRole: "USER",
                actorId: getClientIp(req),
                page,
                pageSize: 12
            });
            sendJson(res, 200, results);
            return true;
        }

        sendJson(res, 404, { error: "Help Center endpoint not found." });
        return true;
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        const status = msg.includes("rate limit") ? 429 : 400;
        sendJson(res, status, { error: msg });
        return true;
    }
}
