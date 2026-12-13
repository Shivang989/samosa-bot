import { Api, TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions";
import { NewMessage } from "telegram/events";
import { CallbackQuery } from "telegram/events/CallbackQuery";
import { ENV } from "../../config/env";
import { decryptField, encryptField } from "../../security/encrypt";
import { DependencyHealth } from "../../core/common-types";
import { logger } from "../../core/logger";
import { PostgresStore } from "../../data/postgres/client";
import { operationsPostgresRepo } from "../../data/postgres/repos/operations.repo";
import { BotEvents } from "./events";
import { resolveBotUsername, setRuntimeBotUsername } from "./links";

const BOT_SESSION_CONFIG_KEY = "concierge_bot_session";

class ConciergeBotManager {
    private client: TelegramClient | null = null;
    private botUsername = resolveBotUsername(ENV.BOT_USERNAME || "SamosaBot");
    private isStarting = false;
    private stopRequested = false;

    public getClient(): TelegramClient | null {
        return this.client;
    }

    public getUsername(): string {
        return this.botUsername;
    }

    private async loadSavedSession(): Promise<string> {
        if (PostgresStore.isPrimaryReady()) {
            const saved = await operationsPostgresRepo.getSystemConfig(BOT_SESSION_CONFIG_KEY).catch(() => null);
            if (saved) {
                const dec = decryptField(saved.trim());
                if (dec.success && dec.data) {
                    return dec.data.trim();
                }
            }
        }
        return "";
    }

    private async saveSession(sessionStr: string): Promise<void> {
        if (!sessionStr) return;
        if (PostgresStore.isPrimaryReady()) {
            const encrypted = encryptField(sessionStr);
            await operationsPostgresRepo.setSystemConfig(BOT_SESSION_CONFIG_KEY, encrypted).catch(() => {});
        }
    }

    private async clearSavedSession(): Promise<void> {
        if (PostgresStore.isPrimaryReady()) {
            await operationsPostgresRepo.deleteSystemConfig(BOT_SESSION_CONFIG_KEY).catch(() => {});
        }
    }

    public async start(): Promise<TelegramClient | null> {
        if (this.client && this.client.connected) {
            return this.client;
        }
        if (this.isStarting) {
            return this.client;
        }

        this.isStarting = true;
        this.stopRequested = false;
        let attempt = 0;

        try {
            while (!this.stopRequested) {
                attempt++;
                const savedSession = await this.loadSavedSession();

                const candidate = new TelegramClient(
                    new StringSession(savedSession),
                    ENV.API_ID,
                    ENV.API_HASH,
                    {
                        connectionRetries: 8,
                        requestRetries: 8,
                        retryDelay: 2500,
                        autoReconnect: true,
                        useWSS: false
                    }
                );

                try {
                    if (savedSession) {
                        await candidate.connect();
                        const authorized = await candidate.isUserAuthorized().catch(() => false);
                        if (!authorized) {
                            await candidate.disconnect().catch(() => {});
                            await this.clearSavedSession();
                            throw new Error("SAVED_BOT_SESSION_EXPIRED");
                        }
                    } else {
                        await candidate.start({ botAuthToken: ENV.BOT_TOKEN });
                        const exported = String((candidate.session as unknown as { save(): string }).save() || "");
                        if (exported) {
                            await this.saveSession(exported);
                        }
                    }

                    const me: any = await candidate.getMe().catch(() => null);
                    if (me?.username) {
                        this.botUsername = String(me.username);
                        setRuntimeBotUsername(this.botUsername);
                    }

                    await candidate.invoke(new Api.updates.GetState()).catch(() => {});

                    candidate.addEventHandler((event: any) => {
                        void BotEvents.handleMessageEvent(event, candidate);
                    }, new NewMessage({}));

                    candidate.addEventHandler((event: any) => {
                        void BotEvents.handleCallbackEvent(event, candidate, this.botUsername);
                    }, new CallbackQuery({}));

                    this.client = candidate;
                    logger.info("bot_client", "connected", { username: this.botUsername });
                    return this.client;
                } catch (err: unknown) {
                    await candidate.disconnect().catch(() => {});
                    const message = err instanceof Error ? err.message : String(err);

                    if (message.includes("ACCESS_TOKEN_INVALID") || message.includes("API_ID_INVALID")) {
                        logger.error("bot_client", "invalid_credentials", { message });
                        return null;
                    }

                    const backoffMs = Math.min(30_000, attempt * 5_000);
                    logger.warn("bot_client", "rpc_unavailable_retrying", {
                        attempt,
                        backoffMs,
                        message
                    });
                    await new Promise((resolve) => setTimeout(resolve, backoffMs));
                }
            }
            return null;
        } finally {
            this.isStarting = false;
        }
    }

    public async stop(): Promise<void> {
        this.stopRequested = true;
        if (this.client) {
            await this.client.disconnect().catch(() => {});
            this.client = null;
            logger.info("bot_client", "disconnected");
        }
    }

    public probeHealth(): DependencyHealth {
        const connected = Boolean(this.client && this.client.connected);
        return {
            name: "telegram_bot",
            required: false,
            state: connected ? "HEALTHY" : "DEGRADED"
        };
    }
}

export const BotClient = new ConciergeBotManager();
