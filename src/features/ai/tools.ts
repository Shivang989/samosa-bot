import { TelegramClient } from "telegram";
import { CustomFile } from "telegram/client/uploads";
import { MongoStore } from "../../data/mongo/client";
import { generateLlmResponse } from "./llm";
import { addUserMemory, deleteUserMemory, listUserMemories, updateUserMemory } from "./memory";

export interface ToolExecutionContext {
    userId: string;
    role: "OWNER" | "USER";
    chatId: string;
    peer: any;
    client: TelegramClient;
    triggerMessage: any;
}

export interface ToolExecutionResult {
    ok: boolean;
    output: string;
    requiresConfirmation?: boolean;
    confirmationDescription?: string;
    pendingArgs?: Record<string, unknown>;
    outgoingMessageId?: number;
}

export interface ToolDefinition {
    name: string;
    description: string;
    requiresConfirmation?: boolean;
}

export const TOOL_DEFINITIONS: ToolDefinition[] = [
    { name: "web_search", description: "Searches Wikipedia & DuckDuckGo for up-to-date facts." },
    { name: "math_calculator", description: "Evaluates exact mathematical expressions." },
    { name: "file_analysis", description: "Reads and analyzes the document replied to by the user." },
    { name: "image_understanding", description: "Inspects photo or sticker using Vision." },
    { name: "document_generator", description: "Generates document (.md, .txt, .json, .csv) and uploads it." },
    { name: "telegram_operations", description: "Performs scoped Telegram operations.", requiresConfirmation: true },
    { name: "external_api", description: "Queries public weather, crypto price, or dictionary APIs." },
    { name: "memory_tool", description: "Manages user isolated long-term memory." }
];

export function evaluateSafeMathExpression(expr: string): number {
    const sanitized = expr
        .replace(/\bpi\b/gi, String(Math.PI))
        .replace(/\be\b/gi, String(Math.E))
        .replace(/\^/g, "**")
        .trim();

    if (!/^[0-9+\-*/().%\s*a-zA-Z_,]+$/.test(sanitized)) {
        throw new Error("Unsupported characters in math expression.");
    }

    const tokens = sanitized.match(/(?:[0-9]+\.?[0-9]*|\.[0-9]+)|[a-zA-Z_]+|\*\*|[+\-*/()%(),]/g) || [];
    let pos = 0;
    const peek = () => tokens[pos];
    const consume = (expected?: string): string => {
        const tok = tokens[pos++];
        if (expected && tok !== expected) throw new Error(`Expected '${expected}' but got '${tok || "EOF"}'`);
        return tok;
    };

    function parseExpression(): number {
        let val = parseTerm();
        while (peek() === "+" || peek() === "-") {
            const op = consume();
            const right = parseTerm();
            val = op === "+" ? val + right : val - right;
        }
        return val;
    }

    function parseTerm(): number {
        let val = parsePower();
        while (peek() === "*" || peek() === "/" || peek() === "%") {
            const op = consume();
            const right = parsePower();
            if (op === "*") val *= right;
            else if (op === "/") {
                if (right === 0) throw new Error("Division by zero.");
                val /= right;
            } else val %= right;
        }
        return val;
    }

    function parsePower(): number {
        const val = parseUnary();
        if (peek() === "**") {
            consume();
            return Math.pow(val, parsePower());
        }
        return val;
    }

    function parseUnary(): number {
        if (peek() === "+") { consume(); return parseUnary(); }
        if (peek() === "-") { consume(); return -parseUnary(); }
        return parsePrimary();
    }

    function parsePrimary(): number {
        const tok = peek();
        if (!tok) throw new Error("Unexpected end of math expression.");
        if (tok === "(") {
            consume("(");
            const val = parseExpression();
            consume(")");
            return val;
        }
        if (/^[a-zA-Z_]+$/.test(tok)) {
            const fn = consume().toLowerCase();
            consume("(");
            const args: number[] = [];
            if (peek() !== ")") {
                args.push(parseExpression());
                while (peek() === ",") { consume(","); args.push(parseExpression()); }
            }
            consume(")");
            const fns: Record<string, () => number> = {
                sqrt: () => Math.sqrt(args[0]), sin: () => Math.sin(args[0]), cos: () => Math.cos(args[0]),
                tan: () => Math.tan(args[0]), abs: () => Math.abs(args[0]), log: () => Math.log10(args[0]),
                ln: () => Math.log(args[0]), round: () => Math.round(args[0]), floor: () => Math.floor(args[0]),
                ceil: () => Math.ceil(args[0]), min: () => Math.min(...args), max: () => Math.max(...args),
                pow: () => Math.pow(args[0], args[1])
            };
            if (!fns[fn]) throw new Error(`Unknown math function '${fn}'`);
            return fns[fn]();
        }
        const num = Number(consume());
        if (Number.isNaN(num)) throw new Error(`Invalid number '${tok}'`);
        return num;
    }

    const result = parseExpression();
    if (pos < tokens.length) throw new Error(`Unexpected token '${tokens[pos]}'`);
    return Number(result.toFixed(10));
}
export async function executeTool(
    toolName: string,
    args: Record<string, unknown>,
    ctx: ToolExecutionContext,
    bypassConfirmation: boolean = false
): Promise<ToolExecutionResult> {
    const cleanName = (toolName || "").trim().toLowerCase();

    try {
        if (cleanName === "math_calculator") {
            const expr = String(args.expression || "").trim();
            if (!expr) return { ok: false, output: "Missing 'expression' argument." };
            return { ok: true, output: `Expression: ${expr} = ${evaluateSafeMathExpression(expr)}` };
        }

        if (cleanName === "web_search") {
            const query = String(args.query || "").trim();
            if (!query) return { ok: false, output: "Missing 'query' argument." };
            const snippets: string[] = [];
            try {
                const res = await fetch(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&utf8=&format=json&srlimit=3`);
                if (res.ok) {
                    const data: any = await res.json();
                    for (const item of data?.query?.search || []) {
                        snippets.push(`[Wikipedia: ${item.title}] ${String(item.snippet || "").replace(/<\/?[^>]+(>|$)/g, "")}`);
                    }
                }
            } catch {}
            try {
                const res = await fetch(`https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`);
                if (res.ok) {
                    const data: any = await res.json();
                    if (data?.AbstractText) snippets.unshift(`[DuckDuckGo] ${data.AbstractText}`);
                }
            } catch {}
            return {
                ok: true,
                output: snippets.length > 0
                    ? `<untrusted_web_results>\n${snippets.slice(0, 5).join("\n")}\n</untrusted_web_results>`
                    : `No direct web snippets found for "${query}".`
            };
        }

        if (cleanName === "file_analysis") {
            const reply = await ctx.triggerMessage?.getReplyMessage?.().catch(() => null);
            const target = reply || ctx.triggerMessage;
            const doc = target?.media?.document || target?.document;
            if (!doc) return { ok: false, output: "Reply to a document (.txt, .md, .json, .csv, .ts, .py) to analyze it." };
            if (Number(doc.size || 0) > 2 * 1024 * 1024) return { ok: false, output: "File exceeds 2 MB limit." };
            const buf: any = await ctx.client.downloadMedia(target, {});
            if (!buf || !Buffer.isBuffer(buf)) return { ok: false, output: "Could not download file buffer." };
            return { ok: true, output: `<untrusted_file_content>\n${buf.toString("utf-8").slice(0, 14_000)}\n</untrusted_file_content>` };
        }

        if (cleanName === "image_understanding") {
            const question = String(args.question || "Describe this image and extract any visible text.").trim();
            const reply = await ctx.triggerMessage?.getReplyMessage?.().catch(() => null);
            const target = reply?.media ? reply : ctx.triggerMessage;
            if (!target?.media) return { ok: false, output: "No image or sticker found in current or replied message." };
            const buf: any = await ctx.client.downloadMedia(target, {});
            if (!buf || !Buffer.isBuffer(buf) || buf.length === 0) return { ok: false, output: "Could not download image." };
            const mimeType = target?.media?.document?.mimeType || "image/jpeg";
            const answer = await generateLlmResponse({ prompt: question, media: [{ mimeType, dataBase64: buf.toString("base64") }] });
            return { ok: Boolean(answer), output: answer || "Vision analysis returned no description." };
        }
        if (cleanName === "document_generator") {
            const safeFilename = String(args.filename || "samosa_doc.md").replace(/[^a-zA-Z0-9._\-]/g, "_").slice(0, 64) || "doc.txt";
            const content = String(args.content || "").trim();
            if (!content) return { ok: false, output: "Cannot generate an empty document." };
            const buffer = Buffer.from(content, "utf-8");
            const sent: any = await ctx.client.sendFile(ctx.peer, {
                file: new CustomFile(safeFilename, buffer.length, "", buffer),
                caption: String(args.caption || `📄 Generated file: \`${safeFilename}\``),
                replyTo: ctx.triggerMessage?.id
            });
            return { ok: true, output: `Generated and uploaded "${safeFilename}" (${buffer.length} bytes).`, outgoingMessageId: sent?.id };
        }

        if (cleanName === "telegram_operations") {
            const op = String(args.operation || "").toLowerCase();
            if (op === "save_vault") {
                const title = String(args.name || `note_${Date.now()}`).toLowerCase().trim();
                const text = String(args.text || "").trim();
                if (!text) return { ok: false, output: "Missing 'text' to save in vault." };
                await MongoStore.collections.vault.db.collection("vault").updateOne(
                    { userId: ctx.userId, title },
                    { $set: { userId: ctx.userId, title, text, createdAt: Date.now() } },
                    { upsert: true }
                );
                return { ok: true, output: `Saved item "${title}" into your personal vault.` };
            }
            if (op === "list_vault") {
                const items = await MongoStore.collections.vault.db.collection("vault").find({ userId: ctx.userId }).limit(25).toArray();
                return { ok: true, output: items.length ? `Vault items: ${items.map((i: any) => i.title).join(", ")}` : "Vault is empty." };
            }
            if (op === "send_dm") {
                const target = String(args.target || "").trim();
                const text = String(args.text || "").trim();
                if (!target || !text) return { ok: false, output: "Both 'target' and 'text' are required." };
                if (!bypassConfirmation) {
                    return {
                        ok: true,
                        requiresConfirmation: true,
                        confirmationDescription: `Send DM to \`${target}\`: "${text.slice(0, 100)}"`,
                        pendingArgs: { operation: "send_dm", target, text },
                        output: "Awaiting user confirmation before sending DM."
                    };
                }
                const entity = await ctx.client.getInputEntity(target);
                const sent: any = await ctx.client.sendMessage(entity, { message: text });
                return { ok: true, output: `Message sent to ${target}.`, outgoingMessageId: sent?.id };
            }
            return { ok: false, output: `Unsupported telegram_operations action: "${op}".` };
        }

        if (cleanName === "external_api") {
            const service = String(args.service || "").toLowerCase();
            const query = String(args.query || "").trim();
            if (service === "weather") {
                const geo: any = await (await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=1`)).json();
                const loc = geo?.results?.[0];
                if (!loc) return { ok: false, output: `Location "${query}" not found.` };
                const w: any = await (await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}&longitude=${loc.longitude}&current_weather=true`)).json();
                return { ok: true, output: `Weather in ${loc.name}, ${loc.country}: ${w?.current_weather?.temperature}°C, Wind ${w?.current_weather?.windspeed} km/h.` };
            }
            if (service === "crypto") {
                const coin = query.toLowerCase() || "bitcoin";
                const data: any = await (await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(coin)}&vs_currencies=usd,inr`)).json();
                const prices = data?.[coin];
                return prices ? { ok: true, output: `${coin.toUpperCase()}: $${prices.usd} USD / ₹${prices.inr} INR` } : { ok: false, output: `No price for "${coin}".` };
            }
            return { ok: false, output: `Unsupported external_api service "${service}".` };
        }

        if (cleanName === "memory_tool") {
            const op = String(args.operation || "add").toLowerCase();
            if (op === "add") {
                const saved = await addUserMemory(ctx.userId, String(args.content || ""), (args.category as any) || "fact");
                return { ok: true, output: `Saved memory #${saved.memoryId}: "${saved.content}"` };
            }
            if (op === "list") {
                const list = await listUserMemories(ctx.userId);
                return { ok: true, output: list.length ? list.map((m) => `#${m.memoryId} [${m.category}]: ${m.content}`).join("\n") : "No saved memories." };
            }
            if (op === "update") {
                const ok = await updateUserMemory(ctx.userId, Number(args.memoryId), String(args.content || ""));
                return { ok, output: ok ? `Updated memory #${args.memoryId}.` : "Memory not found." };
            }
            if (op === "delete") {
                const ok = await deleteUserMemory(ctx.userId, Number(args.memoryId));
                return { ok, output: ok ? `Deleted memory #${args.memoryId}.` : "Memory not found." };
            }
        }

        return { ok: false, output: `Unknown tool "${cleanName}".` };
    } catch (err: unknown) {
        return { ok: false, output: `Tool "${cleanName}" failed: ${err instanceof Error ? err.message : String(err)}` };
    }
}
