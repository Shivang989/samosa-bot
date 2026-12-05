import crypto from "crypto";
import { HelpAudit } from "../audit/help-audit";
import { HelpCache } from "../cache/help-cache";
import { CommandService, normalizeCommandKey } from "../commands/command-service";
import { GuideService, normalizeGuideId } from "../guides/guide-service";
import { MediaService, normalizeMediaId } from "../media/media-service";
import { HelpPermissions } from "../permissions/help-permissions";
import { getHelpCollections } from "../shared/collections";
import {
    DocStatus,
    HelpMediaDoc,
    HelpPlatform,
    HelpTutorialDoc,
    PlatformVisibility,
    TutorialKind,
    TutorialQuizOption,
    TutorialStep
} from "../shared/types";
import {
    normalizeLanguageCode,
    TranslationService
} from "../translations/translation-service";

export interface CreateTutorialInput {
    tutorialId: string;
    title: string;
    summary: string;
    kind: TutorialKind;
    relatedCommandKey?: string;
    relatedGuideId?: string;
    steps?: Array<Omit<TutorialStep, "stepId" | "order"> & { stepId?: string; order?: number }>;
    visibility?: PlatformVisibility;
    status?: DocStatus;
}

export interface TutorialValidationResult {
    valid: boolean;
    errors: string[];
}

export interface PublicTutorialStepView {
    stepId: string;
    order: number;
    title: string;
    body: string;
    mediaId?: string;
    isQuiz: boolean;
    question?: string;
    options?: TutorialQuizOption[];
}

export interface PublicTutorialView {
    tutorialId: string;
    title: string;
    summary: string;
    kind: TutorialKind;
    relatedCommandKey?: string;
    relatedGuideId?: string;
    steps: PublicTutorialStepView[];
    mediaAssets: HelpMediaDoc[];
}

export interface QuizEvaluationResult {
    validStep: boolean;
    correct: boolean;
    selectedOptionId: string;
    correctOptionLabel?: string;
    explanation?: string;
}

export function normalizeTutorialId(raw: string): string {
    return String(raw || "")
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9_-]+/g, "_")
        .replace(/^_+|_+$/g, "");
}

function collectTutorialMediaIds(steps: TutorialStep[]): string[] {
    const ids = new Set<string>();
    for (const s of steps) {
        if (s.mediaId) {
            const clean = normalizeMediaId(s.mediaId);
            if (clean) ids.add(clean);
        }
    }
    return Array.from(ids);
}

function normalizeStepsOrder(steps: TutorialStep[]): TutorialStep[] {
    return steps.map((step, idx) => ({
        ...step,
        order: idx + 1
    }));
}

export class TutorialManagerService {
    public async getTutorial(tutorialId: string): Promise<HelpTutorialDoc | null> {
        const cleanId = normalizeTutorialId(tutorialId);
        if (!cleanId) return null;
        return getHelpCollections().tutorials.findOne({ tutorialId: cleanId });
    }

    public async listTutorials(options?: {
        includeDrafts?: boolean;
        includeArchived?: boolean;
        kind?: TutorialKind;
        page?: number;
        pageSize?: number;
    }): Promise<{ items: HelpTutorialDoc[]; total: number }> {
        const page = Math.max(0, options?.page || 0);
        const pageSize = Math.max(1, Math.min(30, options?.pageSize || 8));
        const filter: Record<string, unknown> = {};

        if (!options?.includeArchived && !options?.includeDrafts) {
            filter.status = "PUBLISHED";
        } else if (!options?.includeArchived) {
            filter.status = { $ne: "ARCHIVED" };
        }

        if (options?.kind) {
            filter.kind = options.kind;
        }

        const col = getHelpCollections().tutorials;
        const [total, items] = await Promise.all([
            col.countDocuments(filter),
            col
                .find(filter)
                .sort({ updatedAt: -1 })
                .skip(page * pageSize)
                .limit(pageSize)
                .toArray()
        ]);

        return { items, total };
    }

    private async recordRevision(
        tutorialId: string,
        version: number,
        snapshot: HelpTutorialDoc,
        changeDescription: string,
        updatedBy: string
    ): Promise<void> {
        const { _id, ...cleanSnapshot } = snapshot;
        await getHelpCollections().revisions.insertOne({
            revisionId: crypto.randomUUID(),
            entityType: "tutorial",
            entityId: tutorialId,
            version,
            snapshot: cleanSnapshot as unknown as Record<string, unknown>,
            changeDescription,
            updatedBy,
            createdAt: new Date()
        });
    }

    public async createTutorial(
        actor: { userId: string; name: string },
        input: CreateTutorialInput
    ): Promise<HelpTutorialDoc> {
        await HelpPermissions.requirePermission(actor.userId, "help.tutorial.manage");

        const tutorialId = normalizeTutorialId(input.tutorialId);
        if (!tutorialId || tutorialId.length < 2) {
            throw new Error("Tutorial ID must contain at least 2 alphanumeric characters.");
        }
        const title = String(input.title || "").trim();
        if (!title) {
            throw new Error("Tutorial title is required.");
        }
        const summary = String(input.summary || "").trim();
        if (!summary) {
            throw new Error("Tutorial summary is required.");
        }

        const existing = await this.getTutorial(tutorialId);
        if (existing) {
            throw new Error(`Tutorial ID '${tutorialId}' already exists.`);
        }

        const rawSteps: TutorialStep[] = (input.steps || []).map((s, idx) => ({
            stepId: s.stepId || `step_${crypto.randomBytes(3).toString("hex")}`,
            order: idx + 1,
            title: String(s.title || `Step ${idx + 1}`).trim(),
            body: String(s.body || "").trim(),
            mediaId: s.mediaId ? normalizeMediaId(s.mediaId) : undefined,
            isQuiz: Boolean(s.isQuiz),
            question: s.question?.trim() || undefined,
            options: Array.isArray(s.options)
                ? s.options.map((o, oIdx) => ({
                      optionId: String(o.optionId || String.fromCharCode(65 + oIdx)).trim(),
                      label: String(o.label || "").trim()
                  }))
                : undefined,
            correctOptionId: s.correctOptionId?.trim() || undefined,
            explanation: s.explanation?.trim() || undefined
        }));

        const relatedCommandKey = input.relatedCommandKey
            ? normalizeCommandKey(input.relatedCommandKey)
            : undefined;
        const relatedGuideId = input.relatedGuideId
            ? normalizeGuideId(input.relatedGuideId)
            : undefined;

        const now = new Date();
        const status: DocStatus = input.status === "PUBLISHED" ? "PUBLISHED" : "DRAFT";

        const doc: HelpTutorialDoc = {
            tutorialId,
            title,
            summary,
            kind: input.kind || "STEP_BY_STEP",
            relatedCommandKey: relatedCommandKey || undefined,
            relatedGuideId: relatedGuideId || undefined,
            steps: rawSteps,
            mediaIds: collectTutorialMediaIds(rawSteps),
            visibility: input.visibility || { bot: true, userbot: true, web: true },
            status,
            version: 1,
            createdBy: actor.userId,
            updatedBy: actor.userId,
            createdAt: now,
            updatedAt: now
        };

        if (status === "PUBLISHED") {
            const check = await this.validateTutorialData(doc);
            if (!check.valid) {
                throw new Error(`Tutorial validation failed: ${check.errors.join("; ")}`);
            }
        }

        await getHelpCollections().tutorials.insertOne(doc);

        if (relatedCommandKey) {
            await getHelpCollections()
                .commands.updateOne(
                    { commandKey: relatedCommandKey },
                    { $set: { relatedTutorialId: tutorialId, updatedAt: now } }
                )
                .catch(() => {});
        }

        await this.recordRevision(
            tutorialId,
            1,
            doc,
            `Created tutorial '${tutorialId}' (${status})`,
            actor.userId
        );

        await HelpAudit.record({
            actorId: actor.userId,
            actorName: actor.name,
            action: "TUTORIAL_CREATED",
            entityType: "tutorial",
            entityId: tutorialId,
            summary: `Created ${doc.kind} tutorial "${title}" (${tutorialId}) [${status}]`
        });

        if (status === "PUBLISHED") {
            await HelpCache.bumpPublishedVersion();
        }

        return doc;
    }

    public async addStep(
        actor: { userId: string; name: string },
        tutorialId: string,
        stepInput: Omit<TutorialStep, "stepId" | "order">
    ): Promise<{ tutorial: HelpTutorialDoc; step: TutorialStep }> {
        await HelpPermissions.requirePermission(actor.userId, "help.tutorial.manage");

        const cleanId = normalizeTutorialId(tutorialId);
        const existing = await this.getTutorial(cleanId);
        if (!existing) {
            throw new Error(`Tutorial '${cleanId}' not found.`);
        }

        const newStep: TutorialStep = {
            stepId: `step_${crypto.randomBytes(3).toString("hex")}`,
            order: existing.steps.length + 1,
            title: String(stepInput.title || `Step ${existing.steps.length + 1}`).trim(),
            body: String(stepInput.body || "").trim(),
            mediaId: stepInput.mediaId ? normalizeMediaId(stepInput.mediaId) : undefined,
            isQuiz: Boolean(stepInput.isQuiz),
            question: stepInput.question?.trim() || undefined,
            options: Array.isArray(stepInput.options)
                ? stepInput.options.map((o, idx) => ({
                      optionId: String(o.optionId || String.fromCharCode(65 + idx)).trim(),
                      label: String(o.label || "").trim()
                  }))
                : undefined,
            correctOptionId: stepInput.correctOptionId?.trim() || undefined,
            explanation: stepInput.explanation?.trim() || undefined
        };

        const nextSteps = normalizeStepsOrder([...existing.steps, newStep]);
        const nextVersion = (existing.version || 1) + 1;

        const updated: HelpTutorialDoc = {
            ...existing,
            steps: nextSteps,
            mediaIds: collectTutorialMediaIds(nextSteps),
            version: nextVersion,
            updatedBy: actor.userId,
            updatedAt: new Date()
        };

        const { _id, ...setFields } = updated;
        await getHelpCollections().tutorials.updateOne({ tutorialId: cleanId }, { $set: setFields });

        await this.recordRevision(
            cleanId,
            nextVersion,
            updated,
            `Added step '${newStep.title}' (${newStep.stepId}) to tutorial '${cleanId}'`,
            actor.userId
        );

        await HelpAudit.record({
            actorId: actor.userId,
            actorName: actor.name,
            action: "TUTORIAL_UPDATED",
            entityType: "tutorial",
            entityId: cleanId,
            summary: `Added step "${newStep.title}" to tutorial "${updated.title}"`
        });

        if (updated.status === "PUBLISHED") {
            await HelpCache.bumpPublishedVersion();
        }

        return { tutorial: updated, step: newStep };
    }

    public async deleteStep(
        actor: { userId: string; name: string },
        tutorialId: string,
        stepId: string
    ): Promise<HelpTutorialDoc> {
        await HelpPermissions.requirePermission(actor.userId, "help.tutorial.manage");

        const cleanId = normalizeTutorialId(tutorialId);
        const existing = await this.getTutorial(cleanId);
        if (!existing) {
            throw new Error(`Tutorial '${cleanId}' not found.`);
        }

        const filtered = existing.steps.filter((s) => s.stepId !== stepId);
        if (filtered.length === existing.steps.length) {
            throw new Error(`Step '${stepId}' not found in tutorial '${cleanId}'.`);
        }

        const nextSteps = normalizeStepsOrder(filtered);
        const nextVersion = (existing.version || 1) + 1;

        const updated: HelpTutorialDoc = {
            ...existing,
            steps: nextSteps,
            mediaIds: collectTutorialMediaIds(nextSteps),
            version: nextVersion,
            updatedBy: actor.userId,
            updatedAt: new Date()
        };

        const { _id, ...setFields } = updated;
        await getHelpCollections().tutorials.updateOne({ tutorialId: cleanId }, { $set: setFields });

        await this.recordRevision(
            cleanId,
            nextVersion,
            updated,
            `Deleted step '${stepId}' from tutorial '${cleanId}'`,
            actor.userId
        );

        if (updated.status === "PUBLISHED") {
            await HelpCache.bumpPublishedVersion();
        }

        return updated;
    }

    public async moveStep(
        actor: { userId: string; name: string },
        tutorialId: string,
        stepId: string,
        direction: "up" | "down"
    ): Promise<HelpTutorialDoc> {
        await HelpPermissions.requirePermission(actor.userId, "help.tutorial.manage");

        const cleanId = normalizeTutorialId(tutorialId);
        const existing = await this.getTutorial(cleanId);
        if (!existing) {
            throw new Error(`Tutorial '${cleanId}' not found.`);
        }

        const idx = existing.steps.findIndex((s) => s.stepId === stepId);
        if (idx < 0) throw new Error(`Step '${stepId}' not found.`);

        const targetIdx = direction === "up" ? idx - 1 : idx + 1;
        if (targetIdx < 0 || targetIdx >= existing.steps.length) return existing;

        const copy = [...existing.steps];
        const [moved] = copy.splice(idx, 1);
        copy.splice(targetIdx, 0, moved);

        const nextSteps = normalizeStepsOrder(copy);
        const nextVersion = (existing.version || 1) + 1;

        const updated: HelpTutorialDoc = {
            ...existing,
            steps: nextSteps,
            version: nextVersion,
            updatedBy: actor.userId,
            updatedAt: new Date()
        };

        const { _id, ...setFields } = updated;
        await getHelpCollections().tutorials.updateOne({ tutorialId: cleanId }, { $set: setFields });

        if (updated.status === "PUBLISHED") {
            await HelpCache.bumpPublishedVersion();
        }

        return updated;
    }

    public async validateTutorialData(tutorial: HelpTutorialDoc): Promise<TutorialValidationResult> {
        const errors: string[] = [];
        if (!tutorial.title?.trim()) errors.push("Tutorial title is missing.");
        if (!tutorial.summary?.trim()) errors.push("Tutorial summary is missing.");
        if (!Array.isArray(tutorial.steps) || tutorial.steps.length === 0) {
            errors.push("Tutorial must contain at least one step before publishing.");
        }

        if (tutorial.relatedCommandKey) {
            const cmd = await CommandService.getCommand(tutorial.relatedCommandKey);
            if (!cmd || cmd.status === "ARCHIVED") {
                errors.push(`Referenced command '${tutorial.relatedCommandKey}' does not exist or is archived.`);
            }
        }

        if (tutorial.relatedGuideId) {
            const guide = await GuideService.getGuide(tutorial.relatedGuideId);
            if (!guide || guide.status === "ARCHIVED") {
                errors.push(`Referenced guide '${tutorial.relatedGuideId}' does not exist or is archived.`);
            }
        }

        for (const mediaId of tutorial.mediaIds || []) {
            const media = await MediaService.getMedia(mediaId);
            if (!media) {
                errors.push(`Referenced media asset '${mediaId}' does not exist in Media Library.`);
            }
        }

        for (const step of tutorial.steps || []) {
            if (!step.body?.trim() && !step.question?.trim()) {
                errors.push(`Step #${step.order} ('${step.title}') must have body text or a quiz question.`);
            }
            if (step.isQuiz) {
                if (!step.question?.trim()) {
                    errors.push(`Quiz step #${step.order} is missing a question.`);
                }
                if (!Array.isArray(step.options) || step.options.length < 2) {
                    errors.push(`Quiz step #${step.order} must have at least 2 answer options.`);
                } else if (
                    !step.correctOptionId ||
                    !step.options.some((o) => o.optionId === step.correctOptionId)
                ) {
                    errors.push(`Quiz step #${step.order} has an invalid or missing correctOptionId.`);
                }
            }
        }

        return {
            valid: errors.length === 0,
            errors
        };
    }

    public async publishTutorial(
        actor: { userId: string; name: string },
        tutorialId: string
    ): Promise<HelpTutorialDoc> {
        await HelpPermissions.requirePermission(actor.userId, "help.publish");

        const cleanId = normalizeTutorialId(tutorialId);
        const existing = await this.getTutorial(cleanId);
        if (!existing) {
            throw new Error(`Tutorial '${cleanId}' not found.`);
        }

        const validation = await this.validateTutorialData(existing);
        if (!validation.valid) {
            throw new Error(`Cannot publish tutorial: ${validation.errors.join("; ")}`);
        }

        const nextVersion = (existing.version || 1) + 1;
        const published: HelpTutorialDoc = {
            ...existing,
            status: "PUBLISHED",
            version: nextVersion,
            updatedBy: actor.userId,
            updatedAt: new Date()
        };

        const { _id, ...setFields } = published;
        await getHelpCollections().tutorials.updateOne({ tutorialId: cleanId }, { $set: setFields });

        await this.recordRevision(
            cleanId,
            nextVersion,
            published,
            `Published tutorial '${cleanId}' (v${nextVersion})`,
            actor.userId
        );

        await HelpAudit.record({
            actorId: actor.userId,
            actorName: actor.name,
            action: "TUTORIAL_PUBLISHED",
            entityType: "tutorial",
            entityId: cleanId,
            summary: `Published tutorial "${published.title}" (${cleanId}) v${nextVersion}`
        });

        await HelpCache.bumpPublishedVersion();
        return published;
    }

    public async archiveTutorial(
        actor: { userId: string; name: string },
        tutorialId: string
    ): Promise<HelpTutorialDoc> {
        await HelpPermissions.requirePermission(actor.userId, "help.tutorial.manage");

        const cleanId = normalizeTutorialId(tutorialId);
        const existing = await this.getTutorial(cleanId);
        if (!existing) {
            throw new Error(`Tutorial '${cleanId}' not found.`);
        }

        const nextVersion = (existing.version || 1) + 1;
        const archived: HelpTutorialDoc = {
            ...existing,
            status: "ARCHIVED",
            visibility: { bot: false, userbot: false, web: false },
            version: nextVersion,
            updatedBy: actor.userId,
            updatedAt: new Date()
        };

        const { _id, ...setFields } = archived;
        await getHelpCollections().tutorials.updateOne({ tutorialId: cleanId }, { $set: setFields });

        await this.recordRevision(
            cleanId,
            nextVersion,
            archived,
            `Archived tutorial '${cleanId}'`,
            actor.userId
        );

        await HelpAudit.record({
            actorId: actor.userId,
            actorName: actor.name,
            action: "TUTORIAL_ARCHIVED",
            entityType: "tutorial",
            entityId: cleanId,
            summary: `Archived tutorial "${existing.title}" (${cleanId})`
        });

        await HelpCache.bumpPublishedVersion();
        return archived;
    }

    /**
     * Loads a published tutorial localized for a public user.
     * Strips `correctOptionId` from returned step objects so answer keys are never leaked to clients.
     */
    public async getLocalizedTutorialForUser(
        tutorialId: string,
        platform: HelpPlatform,
        languageCode?: string
    ): Promise<PublicTutorialView | null> {
        const cleanId = normalizeTutorialId(tutorialId);
        if (!cleanId) return null;

        const lang = normalizeLanguageCode(languageCode) || "en";
        const tut = await getHelpCollections().tutorials.findOne({
            tutorialId: cleanId,
            status: "PUBLISHED",
            [`visibility.${platform}`]: true
        });
        if (!tut) return null;

        const loc = await TranslationService.resolveLocalizedFields(
            "tutorial",
            tut.tutorialId,
            lang,
            { title: tut.title, summary: tut.summary }
        );

        const mediaAssets: HelpMediaDoc[] = [];
        for (const mId of tut.mediaIds || []) {
            const asset = await MediaService.getMedia(mId);
            if (asset) mediaAssets.push(asset);
        }

        const steps: PublicTutorialStepView[] = (tut.steps || []).map((s, idx) => ({
            stepId: s.stepId,
            order: s.order || idx + 1,
            title: s.title,
            body: s.body,
            mediaId: s.mediaId,
            isQuiz: Boolean(s.isQuiz),
            question: s.question,
            options: s.options ? s.options.map((o) => ({ optionId: o.optionId, label: o.label })) : undefined
        }));

        return {
            tutorialId: tut.tutorialId,
            title: loc.data.title,
            summary: loc.data.summary,
            kind: tut.kind,
            relatedCommandKey: tut.relatedCommandKey,
            relatedGuideId: tut.relatedGuideId,
            steps,
            mediaAssets
        };
    }

    /**
     * Evaluates a user's quiz submission strictly server-side against the stored tutorial step.
     */
    public async evaluateQuizAnswer(
        tutorialId: string,
        stepId: string,
        selectedOptionId: string
    ): Promise<QuizEvaluationResult> {
        const cleanId = normalizeTutorialId(tutorialId);
        const tut = await getHelpCollections().tutorials.findOne({
            tutorialId: cleanId,
            status: "PUBLISHED"
        });
        if (!tut) {
            return {
                validStep: false,
                correct: false,
                selectedOptionId
            };
        }

        const step = (tut.steps || []).find((s) => s.stepId === stepId);
        if (!step || !step.isQuiz || !step.correctOptionId) {
            return {
                validStep: false,
                correct: false,
                selectedOptionId
            };
        }

        const normalizedChoice = String(selectedOptionId || "").trim().toUpperCase();
        const normalizedAnswer = String(step.correctOptionId).trim().toUpperCase();
        const correct = normalizedChoice === normalizedAnswer;
        const correctOption = step.options?.find(
            (o) => o.optionId.trim().toUpperCase() === normalizedAnswer
        );

        return {
            validStep: true,
            correct,
            selectedOptionId: normalizedChoice,
            correctOptionLabel: correctOption?.label,
            explanation: step.explanation
        };
    }

    public async markTutorialCompleted(userId: string, tutorialId: string): Promise<void> {
        const cleanUserId = String(userId || "").trim();
        const cleanTutId = normalizeTutorialId(tutorialId);
        if (!cleanUserId || !cleanTutId) return;

        await getHelpCollections()
            .userPrefs.updateOne(
                { userId: cleanUserId },
                {
                    $addToSet: { completedTutorials: cleanTutId },
                    $set: { updatedAt: new Date() },
                    $setOnInsert: {
                        userId: cleanUserId,
                        languageCode: "en",
                        manualSelection: false
                    }
                },
                { upsert: true }
            )
            .catch(() => {});
    }

    public async getUserCompletedTutorials(userId: string): Promise<string[]> {
        const cleanUserId = String(userId || "").trim();
        if (!cleanUserId) return [];
        const doc = await getHelpCollections()
            .userPrefs.findOne({ userId: cleanUserId })
            .catch(() => null);
        return Array.isArray(doc?.completedTutorials) ? doc.completedTutorials : [];
    }
}

export const TutorialService = new TutorialManagerService();
