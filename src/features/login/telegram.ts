export * from "./code-delivery";
export * from "./code-request";
export * from "./errors";
export * from "./two-step";
export { withTimeout } from "./provider";

import { getAuthProvider } from "./provider";
import { TelegramClient } from "telegram";

export async function resendTelegramOtp(
    client: TelegramClient,
    e164Phone: string,
    phoneCodeHash: string
) {
    const resent = await getAuthProvider().resendCode(client, {
        phoneNumber: e164Phone,
        phoneCodeHash
    });
    if (resent?.className === "auth.SentCodeSuccess") {
        return { alreadyAuthorized: true };
    }
    const { inspectSentCodeDelivery } = await import("./code-delivery");
    const delivery = inspectSentCodeDelivery(resent);
    return {
        phoneCodeHash: resent?.phoneCodeHash ? String(resent.phoneCodeHash) : undefined,
        delivery
    };
}
