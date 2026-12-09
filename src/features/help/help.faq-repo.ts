import crypto from "crypto";
import { getHelpCollections } from "./help.collections";
import { FaqQuestionRecord } from "./help.types";

export const FAQ_PAGE_SIZE = 10;

export interface NumberedFaqItem {
    number: number;
    record: FaqQuestionRecord;
}

let lastFaqCreatedMs = 0;

export class FaqRepo {
    public static async listAllOrdered(): Promise<FaqQuestionRecord[]> {
        const { faqs } = getHelpCollections();
        const rows = await faqs.find({}).toArray();
        return rows.sort((a, b) => {
            const tDiff = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
            return tDiff !== 0 ? tDiff : a.questionId.localeCompare(b.questionId);
        });
    }

    public static async listPage(requestedPage: number): Promise<{
        page: number;
        totalPages: number;
        totalCount: number;
        items: NumberedFaqItem[];
    }> {
        const all = await this.listAllOrdered();
        const totalPages = Math.max(1, Math.ceil(all.length / FAQ_PAGE_SIZE));
        const safePage = Math.max(0, Math.min(requestedPage, totalPages - 1));
        const start = safePage * FAQ_PAGE_SIZE;
        const items = all.slice(start, start + FAQ_PAGE_SIZE).map((record, idx) => ({
            number: start + idx + 1,
            record
        }));
        return {
            page: safePage,
            totalPages,
            totalCount: all.length,
            items
        };
    }

    public static async listUnansweredPage(requestedPage: number): Promise<{
        page: number;
        totalPages: number;
        totalCount: number;
        items: NumberedFaqItem[];
    }> {
        const all = await this.listAllOrdered();
        const numberedUnanswered: NumberedFaqItem[] = [];
        all.forEach((record, idx) => {
            if (!record.answerText || !record.answerText.trim()) {
                numberedUnanswered.push({ number: idx + 1, record });
            }
        });
        const totalPages = Math.max(1, Math.ceil(numberedUnanswered.length / FAQ_PAGE_SIZE));
        const safePage = Math.max(0, Math.min(requestedPage, totalPages - 1));
        const start = safePage * FAQ_PAGE_SIZE;
        return {
            page: safePage,
            totalPages,
            totalCount: numberedUnanswered.length,
            items: numberedUnanswered.slice(start, start + FAQ_PAGE_SIZE)
        };
    }

    public static async getByVisibleNumber(questionNumber: number): Promise<NumberedFaqItem | null> {
        const num = Math.floor(Number(questionNumber));
        if (!Number.isFinite(num) || num < 1) return null;
        const all = await this.listAllOrdered();
        const record = all[num - 1];
        if (!record) return null;
        return { number: num, record };
    }

    public static async isUserBlocked(userId: string): Promise<boolean> {
        const cleanId = String(userId || "").trim();
        if (!cleanId) return false;
        const { faqBlocks } = getHelpCollections();
        const doc = await faqBlocks.findOne({ userId: cleanId });
        return Boolean(doc);
    }

    public static async submitQuestion(
        authorUserId: string,
        rawQuestion: string
    ): Promise<NumberedFaqItem> {
        const cleanUser = String(authorUserId || "").trim();
        if (await this.isUserBlocked(cleanUser)) {
            throw new Error("You are blocked from submitting FAQ questions.");
        }
        const questionText = String(rawQuestion || "").trim();
        if (!questionText) {
            throw new Error("Question cannot be empty.");
        }

        const existing = await this.listAllOrdered();
        const duplicate = existing.find(
            (q) =>
                q.authorUserId === cleanUser &&
                q.questionText.toLowerCase() === questionText.toLowerCase() &&
                Date.now() - new Date(q.createdAt).getTime() < 15_000
        );
        if (duplicate) {
            const idx = existing.findIndex((q) => q.questionId === duplicate.questionId);
            return { number: idx + 1, record: duplicate };
        }

        const nowMs = Math.max(Date.now(), lastFaqCreatedMs + 1);
        lastFaqCreatedMs = nowMs;
        const now = new Date(nowMs);
        const record: FaqQuestionRecord = {
            questionId: `faq_${crypto.randomBytes(6).toString("hex")}`,
            questionText,
            authorUserId: cleanUser,
            answerText: null,
            answeredBy: null,
            status: "OPEN",
            createdAt: now,
            updatedAt: now
        };

        const { faqs } = getHelpCollections();
        await faqs.insertOne(record);
        const updated = await this.listAllOrdered();
        const index = updated.findIndex((q) => q.questionId === record.questionId);
        return { number: index >= 0 ? index + 1 : updated.length, record };
    }

    public static async setAnswerByQuestionId(
        questionId: string,
        ownerId: string,
        rawAnswer: string
    ): Promise<FaqQuestionRecord | null> {
        const answerText = String(rawAnswer || "").trim();
        if (!answerText) {
            throw new Error("Answer cannot be empty.");
        }
        const { faqs } = getHelpCollections();
        const existing = await faqs.findOne({ questionId });
        if (!existing) return null;
        const updatedAt = new Date();
        await faqs.updateOne(
            { questionId },
            {
                $set: {
                    answerText,
                    answeredBy: String(ownerId),
                    status: "ANSWERED",
                    updatedAt
                }
            }
        );
        return {
            ...existing,
            answerText,
            answeredBy: String(ownerId),
            status: "ANSWERED",
            updatedAt
        };
    }

    public static async deleteByVisibleNumber(questionNumber: number): Promise<FaqQuestionRecord | null> {
        const found = await this.getByVisibleNumber(questionNumber);
        if (!found) return null;
        const { faqs } = getHelpCollections();
        await faqs.deleteOne({ questionId: found.record.questionId });
        return found.record;
    }

    public static async blockUserByQuestionNumber(
        questionNumber: number,
        ownerId: string
    ): Promise<{ blockedUserId: string; questionNumber: number } | null> {
        const found = await this.getByVisibleNumber(questionNumber);
        if (!found) return null;
        const targetUserId = found.record.authorUserId;
        const { faqBlocks } = getHelpCollections();
        await faqBlocks.updateOne(
            { userId: targetUserId },
            {
                $set: {
                    userId: targetUserId,
                    blockedBy: String(ownerId),
                    blockedAt: new Date()
                }
            },
            { upsert: true }
        );
        return { blockedUserId: targetUserId, questionNumber: found.number };
    }

    public static async unblockUser(targetUserId: string): Promise<boolean> {
        const cleanId = String(targetUserId || "").trim();
        if (!cleanId) return false;
        const { faqBlocks } = getHelpCollections();
        const res = await faqBlocks.deleteOne({ userId: cleanId });
        return (res.deletedCount || 0) > 0;
    }
}

