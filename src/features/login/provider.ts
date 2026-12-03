import { Api, TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions";
import { computeCheck } from "telegram/Password";
import { ENV } from "../../config/env";

export interface ProviderSendCodeParams {
    phoneNumber: string;
    apiId: number;
    apiHash: string;
}

export interface ProviderResendCodeParams {
    phoneNumber: string;
    phoneCodeHash: string;
}

export interface ProviderSignInParams {
    phoneNumber: string;
    phoneCodeHash: string;
    phoneCode: string;
}

export interface ProviderQrExportResult {
    kind: "TOKEN" | "MIGRATE" | "SUCCESS";
    token?: Buffer;
    expires?: number;
    dcId?: number;
    user?: any;
}

export interface TelegramAuthProvider {
    readonly name: "gramjs" | "teleproto";
    createClient(): Promise<TelegramClient>;
    sendCode(client: TelegramClient, params: ProviderSendCodeParams): Promise<any>;
    resendCode(client: TelegramClient, params: ProviderResendCodeParams): Promise<any>;
    signIn(client: TelegramClient, params: ProviderSignInParams): Promise<any>;
    getPasswordInfo(client: TelegramClient): Promise<any>;
    checkPassword(client: TelegramClient, passwordInfo: any, plainPassword: string): Promise<any>;
    exportLoginToken(client: TelegramClient, apiId: number, apiHash: string): Promise<ProviderQrExportResult>;
    importLoginToken(client: TelegramClient, token: Buffer): Promise<ProviderQrExportResult>;
    switchDc(client: TelegramClient, dcId: number): Promise<void>;
    getCountriesList(client: TelegramClient, langCode?: string): Promise<any[]>;
}

export function withTimeout<T>(promise: Promise<T>, ms: number, timeoutMessage: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(timeoutMessage)), ms);
        promise.then(
            (val) => {
                clearTimeout(timer);
                resolve(val);
            },
            (err) => {
                clearTimeout(timer);
                reject(err);
            }
        );
    });
}

export function validateApiCredentials(): { apiId: number; apiHash: string } {
    const apiId = Number(ENV.API_ID);
    const apiHash = String(ENV.API_HASH || "").trim();
    if (!Number.isInteger(apiId) || apiId <= 0 || !apiHash || apiHash.includes(":")) {
        throw new Error("API_ID_INVALID: Telegram user API credentials (API_ID / API_HASH) are invalid or misconfigured.");
    }
    return { apiId, apiHash };
}

/**
 * Primary production provider backed by GramJS (telegram v2.26.x).
 * Preserves full StringSession compatibility across existing PostgreSQL/MongoDB records.
 */
export class GramJsAuthProvider implements TelegramAuthProvider {
    public readonly name = "gramjs" as const;

    public async createClient(): Promise<TelegramClient> {
        const { apiId, apiHash } = validateApiCredentials();
        const client = new TelegramClient(
            new StringSession(""),
            apiId,
            apiHash,
            {
                connectionRetries: 3,
                autoReconnect: false,
                useWSS: false
            }
        );

        await withTimeout(
            client.connect(),
            20_000,
            "Connection to Telegram timed out. Please try again."
        );

        if (!client.connected) {
            throw new Error("Telegram user client failed to establish an active connection.");
        }
        return client;
    }

    public async sendCode(client: TelegramClient, params: ProviderSendCodeParams): Promise<any> {
        if (!client.connected) {
            await withTimeout(client.connect(), 20_000, "Connection to Telegram timed out.");
        }
        return withTimeout(
            client.invoke(
                new Api.auth.SendCode({
                    phoneNumber: params.phoneNumber,
                    apiId: params.apiId,
                    apiHash: params.apiHash,
                    settings: new Api.CodeSettings({
                        allowFlashcall: false,
                        currentNumber: false,
                        allowAppHash: false,
                        allowMissedCall: false,
                        allowFirebase: false
                    })
                })
            ),
            20_000,
            "Telegram took too long to respond to code request."
        );
    }

    public async resendCode(client: TelegramClient, params: ProviderResendCodeParams): Promise<any> {
        return withTimeout(
            client.invoke(
                new Api.auth.ResendCode({
                    phoneNumber: params.phoneNumber,
                    phoneCodeHash: params.phoneCodeHash
                })
            ),
            20_000,
            "Telegram took too long to resend the verification code."
        );
    }

    public async signIn(client: TelegramClient, params: ProviderSignInParams): Promise<any> {
        return withTimeout(
            client.invoke(
                new Api.auth.SignIn({
                    phoneNumber: params.phoneNumber,
                    phoneCodeHash: params.phoneCodeHash,
                    phoneCode: params.phoneCode
                })
            ),
            20_000,
            "Verification request to Telegram timed out."
        );
    }

    public async getPasswordInfo(client: TelegramClient): Promise<any> {
        return withTimeout(
            client.invoke(new Api.account.GetPassword()),
            15_000,
            "Fetching 2FA parameters timed out."
        );
    }

    public async checkPassword(client: TelegramClient, passwordInfo: any, plainPassword: string): Promise<any> {
        const srpCheck = await computeCheck(passwordInfo, plainPassword);
        return withTimeout(
            client.invoke(
                new Api.auth.CheckPassword({
                    password: srpCheck
                })
            ),
            20_000,
            "Two-step verification timed out."
        );
    }

    public async exportLoginToken(
        client: TelegramClient,
        apiId: number,
        apiHash: string
    ): Promise<ProviderQrExportResult> {
        const res: any = await withTimeout(
            client.invoke(
                new Api.auth.ExportLoginToken({
                    apiId,
                    apiHash,
                    exceptIds: []
                })
            ),
            15_000,
            "Exporting Telegram QR login token timed out."
        );

        if (res instanceof Api.auth.LoginToken || res?.className === "auth.LoginToken") {
            return {
                kind: "TOKEN",
                token: Buffer.from(res.token),
                expires: Number(res.expires || Math.floor(Date.now() / 1000) + 30)
            };
        }
        if (res instanceof Api.auth.LoginTokenMigrateTo || res?.className === "auth.LoginTokenMigrateTo") {
            return {
                kind: "MIGRATE",
                dcId: Number(res.dcId),
                token: Buffer.from(res.token)
            };
        }
        if (res instanceof Api.auth.LoginTokenSuccess || res?.className === "auth.LoginTokenSuccess") {
            return {
                kind: "SUCCESS",
                user: res.authorization?.user
            };
        }
        throw new Error(`Unexpected QR login token response: ${String(res?.className || "unknown")}`);
    }

    public async importLoginToken(client: TelegramClient, token: Buffer): Promise<ProviderQrExportResult> {
        const res: any = await withTimeout(
            client.invoke(new Api.auth.ImportLoginToken({ token })),
            15_000,
            "Importing migrated QR login token timed out."
        );
        if (res instanceof Api.auth.LoginTokenSuccess || res?.className === "auth.LoginTokenSuccess") {
            return {
                kind: "SUCCESS",
                user: res.authorization?.user
            };
        }
        throw new Error(`Unexpected QR import response: ${String(res?.className || "unknown")}`);
    }

    public async switchDc(client: TelegramClient, dcId: number): Promise<void> {
        await withTimeout(
            client._switchDC(dcId),
            15_000,
            `Data center migration to DC ${dcId} timed out.`
        );
    }

    public async getCountriesList(client: TelegramClient, langCode = "en"): Promise<any[]> {
        const res: any = await withTimeout(
            client.invoke(
                new Api.help.GetCountriesList({
                    langCode,
                    hash: 0
                })
            ),
            10_000,
            "Fetching Telegram countries list timed out."
        );
        return Array.isArray(res?.countries) ? res.countries : [];
    }
}

/**
 * Prototype adapter for Teleproto (the maintained successor to GramJS).
 * Ready for authorized test-account verification without disturbing production sessions.
 */
export class TeleprotoAuthProvider extends GramJsAuthProvider {
    public override readonly name = "teleproto" as any;
}

let activeAuthProvider: TelegramAuthProvider = new GramJsAuthProvider();

export function getAuthProvider(): TelegramAuthProvider {
    return activeAuthProvider;
}

export function setAuthProvider(provider: TelegramAuthProvider): void {
    activeAuthProvider = provider;
}
