import { ResourceManager } from "../../core/resources";
import { logger } from "../../core/logger";

export interface LlmMediaPart {
    mimeType: string;
    dataBase64: string;
}

export interface LlmRequestOptions {
    prompt: string;
    systemInstruction?: string;
    media?: LlmMediaPart[];
    timeoutMs?: number;
    preferredModel?: string;
}

export interface LlmMessage {
    role: "user" | "assistant" | "tool" | "system";
    content: string;
}

export interface CallLlmOptions {
    userId?: string;
    systemPrompt?: string;
    messages: LlmMessage[];
    tools?: unknown[];
    timeoutMs?: number;
    preferredModel?: string;
}

let cachedGeminiModels: string[] = [];
let geminiModelsCheckedAt = 0;

export function redactAiSecrets(input: string): string {
    let safe = input || "";
    const geminiKey = (process.env.GEMINI_API_KEY || "").trim();
    const openAiKey = (process.env.OPENAI_API_KEY || "").trim();
    if (geminiKey.length >= 6) safe = safe.split(geminiKey).join("[REDACTED_GEMINI_KEY]");
    if (openAiKey.length >= 6) safe = safe.split(openAiKey).join("[REDACTED_OPENAI_KEY]");
    return safe
        .replace(/key=[A-Za-z0-9_\-]+/g, "key=[REDACTED]")
        .replace(/Bearer\s+[A-Za-z0-9_\-\.]+/gi, "Bearer [REDACTED]");
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...init, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

export async function getVerifiedGeminiModels(apiKey: string): Promise<string[]> {
    const now = Date.now();
    if (cachedGeminiModels.length > 0 && now - geminiModelsCheckedAt < 1_800_000) {
        return cachedGeminiModels;
    }

    const preferredOrder = ["gemini-2.0-flash", "gemini-2.5-flash", "gemini-1.5-flash", "gemini-2.0-flash-lite"];
    try {
        const res = await fetchWithTimeout(
            `https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`,
            { method: "GET" },
            10_000
        );
        if (res.ok) {
            const data: any = await res.json();
            const available = new Set<string>();
            for (const m of data?.models || []) {
                const methods: string[] = m?.supportedGenerationMethods || [];
                const name = String(m?.name || "");
                if (
                    methods.includes("generateContent") &&
                    name.startsWith("models/gemini-") &&
                    !name.includes("-tts") &&
                    !name.includes("-audio") &&
                    !name.includes("-realtime") &&
                    !name.includes("-embedding")
                ) {
                    available.add(name.replace(/^models\//, ""));
                }
            }
            const ordered = [
                ...preferredOrder.filter((p) => available.has(p)),
                ...Array.from(available).filter((a) => !preferredOrder.includes(a))
            ];
            if (ordered.length > 0) {
                cachedGeminiModels = ordered.slice(0, 4);
                geminiModelsCheckedAt = now;
                return cachedGeminiModels;
            }
        }
    } catch (err: unknown) {
        logger.warn("ai_llm", "model_discovery_failed", {
            message: redactAiSecrets(err instanceof Error ? err.message : String(err))
        });
    }
    return ["gemini-2.0-flash", "gemini-2.5-flash", "gemini-1.5-flash"];
}
async function callOpenAiCompatible(options: LlmRequestOptions): Promise<string> {
    const apiKey = (process.env.OPENAI_API_KEY || "").trim();
    if (!apiKey) return "";

    const baseUrl = (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
    const model = options.preferredModel || process.env.OPENAI_MODEL || "gpt-4o-mini";
    const timeoutMs = options.timeoutMs || 25_000;

    try {
        const messages: Array<{ role: string; content: string }> = [];
        if (options.systemInstruction) messages.push({ role: "system", content: options.systemInstruction });
        messages.push({ role: "user", content: options.prompt });

        const res = await fetchWithTimeout(
            `${baseUrl}/chat/completions`,
            {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
                body: JSON.stringify({ model, messages })
            },
            timeoutMs
        );
        if (!res.ok) return "";
        const data: any = await res.json();
        return String(data?.choices?.[0]?.message?.content || "").trim();
    } catch {
        return "";
    }
}

export async function generateLlmResponse(options: LlmRequestOptions): Promise<string> {
    if ((process.env.AI_ENABLED || "true").toLowerCase() === "false") return "";
    return ResourceManager.runBackground("ai_llm_request", async () => {
    const providerPref = (process.env.AI_PROVIDER || "gemini").toLowerCase();
    const timeoutMs = options.timeoutMs || 25_000;

    if (providerPref === "openai" && (!options.media || options.media.length === 0)) {
        const openAiOut = await callOpenAiCompatible(options);
        if (openAiOut) return openAiOut;
    }

    const geminiKey = (process.env.GEMINI_API_KEY || "").trim();
    if (!geminiKey) {
        return callOpenAiCompatible(options);
    }

    const discovered = await getVerifiedGeminiModels(geminiKey);
    const models = options.preferredModel
        ? [options.preferredModel, ...discovered.filter((m) => m !== options.preferredModel)]
        : discovered;

    const userParts: any[] = [];
    for (const item of options.media || []) {
        if (item.dataBase64 && item.mimeType) {
            userParts.push({ inlineData: { mimeType: item.mimeType, data: item.dataBase64 } });
        }
    }
    userParts.push({ text: options.prompt });

    for (const model of models) {
        try {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiKey}`;
            const body: any = { contents: [{ role: "user", parts: userParts }] };
            if (options.systemInstruction) {
                body.systemInstruction = { parts: [{ text: options.systemInstruction }] };
            }
            const res = await fetchWithTimeout(
                url,
                { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
                timeoutMs
            );
            if (!res.ok) continue;
            const data: any = await res.json();
            const parts: any[] = data?.candidates?.[0]?.content?.parts || [];
            const output = parts
                .filter((p: any) => !p.thought && typeof p.text === "string")
                .map((p: any) => p.text)
                .join("\n")
                .trim();
            if (output) return output;
        } catch {}
    }

    return callOpenAiCompatible(options);
    }, { timeoutMs: (options.timeoutMs || 25_000) + 2000, deferOnPressure: true }).catch(() => "");
}

export async function callLlm(options: CallLlmOptions): Promise<{ content: string }> {
    const prompt = options.messages.map((m) => `${m.role.toUpperCase()}: ${m.content}`).join("\n\n");
    const content = await generateLlmResponse({
        prompt,
        systemInstruction: options.systemPrompt,
        timeoutMs: options.timeoutMs || 25_000,
        preferredModel: options.preferredModel
    });
    return { content };
}
