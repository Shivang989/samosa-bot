import { TelegramClient } from "telegram";
import { SpeedExecutionContext } from "../../../../speed/dispatch";
import { SpeedEngine } from "../../../../speed/engine";
import { UserCommandPayload } from "../../../../telegram/types";
import { HelpStorageUnavailableError } from "../../help.collections";
import { HelpDocRepo, normalizeCommandName } from "../../help.doc-repo";
import { FaqRepo } from "../../help.faq-repo";
import { escapeTgText } from "../../help.matrix";

async function sendOrEditUserbot(
    client: TelegramClient | undefined,
    message: any,
    text: string
): Promise<void> {
    if (typeof message?.edit === "function") {
        try {
            await message.edit({ text });
            return;
        } catch {}
    }
    if (message?.peerId && typeof client?.sendMessage === "function") {
        await client.sendMessage(message.peerId, { message: text });
    }
}

export function registerUserbotHelpCenterHandlers(): void {
    SpeedEngine.registry.register({
        name: ".help",
        aliases: [".h"],
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Open Samosa Userbot Help Center",
        handler: async (ctx: SpeedExecutionContext) => {
            const payload = (ctx.input.payload || {}) as Partial<UserCommandPayload>;
            const { client, message } = payload;
            try {
                const sub = (ctx.input.args[0] || "").trim().toLowerCase();
                if (!sub) {
                    const docs = await HelpDocRepo.listSectionDocs("userbot", false);
                    const lines = [
                        "⚡ **Userbot Commands — Choose the command you are interested in!**",
                        "Both (.) and (#) prefixes work the same for every Userbot command.",
                        "Example: Use .ping or #ping. Both work.",
                        "",
                        ...(docs.length === 0
                            ? ["_No Userbot commands documented yet._"]
                            : docs.map(
                                  (d) =>
                                      `• **${escapeTgText(d.displayName)}**${
                                          d.explanation
                                              ? ` — ${escapeTgText(d.explanation.slice(0, 80))}`
                                              : ""
                                      }`
                              )),
                        "",
                        "Use `.help <command>` for full details or `.faq` for FAQs."
                    ];
                    await sendOrEditUserbot(client, message, lines.join("\n"));
                    return;
                }

                const query = normalizeCommandName(ctx.input.args.join(" "));
                const found = await HelpDocRepo.findByNormalizedCommand(query);
                const doc = found.userbotPublished || found.botPublished;
                if (doc) {
                    await sendOrEditUserbot(
                        client,
                        message,
                        `📘 **${escapeTgText(doc.displayName)}**\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n${
                            doc.explanation
                                ? escapeTgText(doc.explanation)
                                : "No explanation published yet."
                        }`
                    );
                    return;
                }

                const inRuntime = Boolean(
                    SpeedEngine.registry.resolve(`.${query}`) || SpeedEngine.registry.resolve(query)
                );
                if (found.userbotDraft || found.botDraft || inRuntime) {
                    await sendOrEditUserbot(
                        client,
                        message,
                        `⚠️ Documentation for \`${escapeTgText(query)}\` has not been published yet.\nContact for any help: @OG_the_OG`
                    );
                    return;
                }

                await sendOrEditUserbot(
                    client,
                    message,
                    "This command not found\n\nContact for any help: @OG_the_OG"
                );
            } catch (err: unknown) {
                if (err instanceof HelpStorageUnavailableError) {
                    await sendOrEditUserbot(
                        client,
                        message,
                        "⚠️ Help Center database is currently unavailable."
                    );
                    return;
                }
                throw err;
            }
        }
    });

    SpeedEngine.registry.register({
        name: ".faq",
        aliases: [".faqs"],
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "View Samosa FAQs",
        handler: async (ctx: SpeedExecutionContext) => {
            const payload = (ctx.input.payload || {}) as Partial<UserCommandPayload>;
            const { client, message } = payload;
            const page = Math.max(0, (Number(ctx.input.args[0]) || 1) - 1);
            const faqPage = await FaqRepo.listPage(page);
            const lines = [
                `❓ **Frequently Asked Questions (Page ${faqPage.page + 1}/${faqPage.totalPages})**`,
                "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
                ...(faqPage.items.length === 0
                    ? ["_No questions submitted yet._"]
                    : faqPage.items.map(
                          (item) =>
                              `Q${item.number}. ${escapeTgText(item.record.questionText)}\nA. ${
                                  item.record.answerText
                                      ? escapeTgText(item.record.answerText)
                                      : "Not Answered"
                              }`
                      ))
            ];
            await sendOrEditUserbot(client, message, lines.join("\n\n"));
        }
    });
}
