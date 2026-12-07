import { TelegramClient } from "telegram";
import { Button } from "telegram/tl/custom/button";
import { ButtonRouter } from "../../../telegram/router/buttons";
import { editMenuMessage } from "../../menus/screens";
import { MediaService } from "../media/media-service";
import { decodeSafeCallback, encodeSafeCallback } from "../shared/callback-codec";
import { getConfiguredPlatformPrefixes } from "../shared/prefix-config";
import { TranslationService } from "../translations/translation-service";
import {
    PublicTutorialView,
    TutorialService
} from "./tutorial-service";

// Tracks passed quiz steps per user & tutorial: key = `${userId}:${tutorialId}`, value = Set<stepId>
const passedQuizSteps = new Map<string, Set<string>>();

export function clearTutorialRunnerStateForTests(): void {
    passedQuizSteps.clear();
}

function getPassedSet(userId: string, tutorialId: string): Set<string> {
    const key = `${userId}:${tutorialId}`;
    let set = passedQuizSteps.get(key);
    if (!set) {
        set = new Set<string>();
        passedQuizSteps.set(key, set);
    }
    return set;
}

function buildProgressBar(currentStep1Based: number, totalSteps: number): string {
    const safeTotal = Math.max(1, totalSteps);
    const filled = Math.min(safeTotal, Math.max(1, currentStep1Based));
    return `[${"▰".repeat(filled)}${"▱".repeat(safeTotal - filled)}] (${filled}/${safeTotal})`;
}

export async function renderBotTutorialStepScreen(params: {
    userId: string;
    tutorialId: string;
    stepIndex: number;
    feedbackBanner?: string;
    botClient?: TelegramClient;
}): Promise<{
    text: string;
    buttons: ReturnType<typeof Button.inline>[][];
}> {
    const lang = await TranslationService.getOrDetectUserLanguage(params.userId);
    const tut = await TutorialService.getLocalizedTutorialForUser(
        params.tutorialId,
        "bot",
        lang
    );

    if (!tut || tut.steps.length === 0) {
        return {
            text: `⚠️ Tutorial \`${params.tutorialId}\` is not available.`,
            buttons: [[Button.inline("🏠 Help Home", Buffer.from("helpcenter:home"))]]
        };
    }

    const safeIdx = Math.max(0, Math.min(tut.steps.length - 1, params.stepIndex));
    const step = tut.steps[safeIdx];
    const isLast = safeIdx === tut.steps.length - 1;
    const passedSet = getPassedSet(params.userId, tut.tutorialId);
    const quizSolved = !step.isQuiz || passedSet.has(step.stepId);

    // Deliver step media asset if present (never blocks text if delivery fails)
    if (step.mediaId && params.botClient) {
        const asset = await MediaService.getMedia(step.mediaId);
        if (asset && (asset.botFileId || asset.botFileRef || asset.webUrl)) {
            await MediaService.deliverMediaWithFallback({
                client: params.botClient,
                target: params.userId,
                platform: "bot",
                media: asset,
                caption: `${tut.title} — ${step.title}`
            });
        }
    }

    const lines: string[] = [
        `🎓 **${tut.title}**`,
        `${buildProgressBar(safeIdx + 1, tut.steps.length)}`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`
    ];

    if (params.feedbackBanner) {
        lines.push(params.feedbackBanner, ``);
    }

    lines.push(`**Step ${safeIdx + 1}: ${step.title}**`);
    if (step.isQuiz && step.question) {
        lines.push(``, `❓ **Quiz Question:** ${step.question}`);
    } else {
        lines.push(``, step.body);
    }

    const buttons: ReturnType<typeof Button.inline>[][] = [];

    if (step.isQuiz && step.options && step.options.length > 0) {
        for (const opt of step.options) {
            // Note: callback contains ONLY user's optionId—never the answer key
            buttons.push([
                Button.inline(
                    `${opt.optionId}. ${opt.label}`,
                    Buffer.from(encodeSafeCallback("helptut:ans:", [tut.tutorialId, safeIdx, opt.optionId]))
                )
            ]);
        }
    }

    const navRow: ReturnType<typeof Button.inline>[] = [];
    if (safeIdx > 0) {
        navRow.push(
            Button.inline("⬅️ Previous", Buffer.from(encodeSafeCallback("helptut:step:", [tut.tutorialId, safeIdx - 1])))
        );
    }
    if (quizSolved) {
        if (!isLast) {
            navRow.push(
                Button.inline(
                    "Next Step ➡️",
                    Buffer.from(encodeSafeCallback("helptut:step:", [tut.tutorialId, safeIdx + 1]))
                )
            );
        } else {
            navRow.push(
                Button.inline("✅ Complete Tutorial", Buffer.from(encodeSafeCallback("helptut:done:", [tut.tutorialId])))
            );
        }
    }
    if (navRow.length > 0) {
        buttons.push(navRow);
    }

    buttons.push([Button.inline("🏠 Help Home", Buffer.from("helpcenter:home"))]);

    return { text: lines.join("\n"), buttons };
}

export async function renderUserbotTutorialStepText(params: {
    userId: string;
    tutorialId: string;
    stepNumber1Based?: number;
    quizAnswerOption?: string;
    client?: TelegramClient;
    peerId?: any;
}): Promise<string> {
    const [lang, prefixes] = await Promise.all([
        TranslationService.getOrDetectUserLanguage(params.userId),
        getConfiguredPlatformPrefixes()
    ]);
    const p = prefixes.userbot[0] || ".";

    const tut: PublicTutorialView | null = await TutorialService.getLocalizedTutorialForUser(
        params.tutorialId,
        "userbot",
        lang
    );

    if (!tut || tut.steps.length === 0) {
        return `⚠️ Tutorial \`${params.tutorialId}\` is not published or not available on Userbot.`;
    }

    const stepNum = Math.max(1, Math.min(tut.steps.length, Math.floor(params.stepNumber1Based || 1)));
    const safeIdx = stepNum - 1;
    const step = tut.steps[safeIdx];
    const isLast = safeIdx === tut.steps.length - 1;
    const passedSet = getPassedSet(params.userId, tut.tutorialId);

    let feedbackBanner = "";
    if (step.isQuiz && params.quizAnswerOption) {
        const evalRes = await TutorialService.evaluateQuizAnswer(
            tut.tutorialId,
            step.stepId,
            params.quizAnswerOption
        );
        if (evalRes.correct) {
            passedSet.add(step.stepId);
            feedbackBanner = `✅ **Correct!** ${evalRes.explanation || ""}`.trim();
        } else {
            feedbackBanner = `❌ **Incorrect choice (\`${evalRes.selectedOptionId}\`).** Try again!`;
        }
    }

    if (step.mediaId && params.client && params.peerId) {
        const asset = await MediaService.getMedia(step.mediaId);
        if (asset?.userbotFileRef) {
            await MediaService.deliverMediaWithFallback({
                client: params.client,
                target: params.peerId,
                platform: "userbot",
                media: asset,
                caption: `${tut.title} — ${step.title}`
            });
        }
    }

    const quizSolved = !step.isQuiz || passedSet.has(step.stepId);

    const lines: string[] = [
        `🎓 **${tut.title}**`,
        `${buildProgressBar(stepNum, tut.steps.length)}`,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`
    ];

    if (feedbackBanner) {
        lines.push(feedbackBanner, ``);
    }

    lines.push(`**Step ${stepNum}: ${step.title}**`);

    if (step.isQuiz && step.question && step.options) {
        lines.push(``, `❓ **Quiz:** ${step.question}`);
        for (const opt of step.options) {
            lines.push(`• \`${opt.optionId}\` — ${opt.label}`);
        }
        lines.push(
            ``,
            `💡 _Submit answer:_ \`${p}help tutorial ${tut.tutorialId} ${stepNum} <A|B|C>\``
        );
    } else {
        lines.push(``, step.body);
    }

    if (quizSolved) {
        if (!isLast) {
            lines.push(
                ``,
                `➡️ _Next step:_ \`${p}help tutorial ${tut.tutorialId} ${stepNum + 1}\``
            );
        } else {
            await TutorialService.markTutorialCompleted(params.userId, tut.tutorialId);
            lines.push(
                ``,
                `🏆 **Tutorial Completed!** Saved to your Samosa learning progress.`
            );
        }
    }

    return lines.join("\n");
}

export function registerBotTutorialRunnerHandlers(): void {
    ButtonRouter.registerPrefix("helptut:", async (ctx) => {
        if (ctx.data.startsWith("helptut:start:")) {
            const _sP = decodeSafeCallback("helptut:start:", ctx.data);
            const tutId = _sP ? _sP.join(":") : ctx.data.slice("helptut:start:".length);
            const screen = await renderBotTutorialStepScreen({
                userId: ctx.userId,
                tutorialId: tutId,
                stepIndex: 0,
                botClient: ctx.bot
            });
            await editMenuMessage(ctx.event, ctx.bot, screen.text, screen.buttons);
            return;
        }

        if (ctx.data.startsWith("helptut:step:")) {
            const parts = decodeSafeCallback("helptut:step:", ctx.data) || [];
            const tutId = parts[0] || "";
            const stepIndex = Number(parts[1] || "0") || 0;
            const screen = await renderBotTutorialStepScreen({
                userId: ctx.userId,
                tutorialId: tutId,
                stepIndex,
                botClient: ctx.bot
            });
            await editMenuMessage(ctx.event, ctx.bot, screen.text, screen.buttons);
            return;
        }

        if (ctx.data.startsWith("helptut:ans:")) {
            const parts = decodeSafeCallback("helptut:ans:", ctx.data) || [];
            const tutId = parts[0] || "";
            const stepIndex = Number(parts[1] || "0") || 0;
            const optionId = parts[2] || "";

            const lang = await TranslationService.getOrDetectUserLanguage(ctx.userId);
            const tut = await TutorialService.getLocalizedTutorialForUser(tutId, "bot", lang);
            const step = tut?.steps[stepIndex];
            if (!tut || !step) return;

            const evalRes = await TutorialService.evaluateQuizAnswer(
                tutId,
                step.stepId,
                optionId
            );

            let banner: string;
            if (evalRes.correct) {
                getPassedSet(ctx.userId, tutId).add(step.stepId);
                banner = `✅ **Correct!** ${evalRes.explanation || "Great job!"}`;
            } else {
                banner = `❌ **Not quite (\`${evalRes.selectedOptionId}\`).** Review the step and select another option.`;
            }

            const screen = await renderBotTutorialStepScreen({
                userId: ctx.userId,
                tutorialId: tutId,
                stepIndex,
                feedbackBanner: banner
            });
            await editMenuMessage(ctx.event, ctx.bot, screen.text, screen.buttons);
            return;
        }

        if (ctx.data.startsWith("helptut:done:")) {
            const _dP = decodeSafeCallback("helptut:done:", ctx.data);
            const tutId = _dP ? _dP.join(":") : ctx.data.slice("helptut:done:".length);
            await TutorialService.markTutorialCompleted(ctx.userId, tutId);
            const lang = await TranslationService.getOrDetectUserLanguage(ctx.userId);
            const tut = await TutorialService.getLocalizedTutorialForUser(tutId, "bot", lang);

            const buttons: ReturnType<typeof Button.inline>[][] = [];
            if (tut?.relatedCommandKey) {
                buttons.push([
                    Button.inline(
                        `📘 Open Command (${tut.relatedCommandKey})`,
                        Buffer.from(encodeSafeCallback("helpcenter:cmd:", [tut.relatedCommandKey]))
                    )
                ]);
            }
            buttons.push([
                Button.inline("🎓 All Tutorials", Buffer.from("helpcenter:tuts:0")),
                Button.inline("🏠 Help Home", Buffer.from("helpcenter:home"))
            ]);

            await editMenuMessage(
                ctx.event,
                ctx.bot,
                `🏆 **Tutorial Completed: ${tut?.title || tutId}**\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\nYour completion progress has been saved.`,
                buttons
            );
        }
    });
}
