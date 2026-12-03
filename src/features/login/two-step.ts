import { TelegramClient } from "telegram";
import { getAuthProvider } from "./provider";

export async function fetchTwoFaHint(client: TelegramClient): Promise<string> {
    try {
        const info = await getAuthProvider().getPasswordInfo(client);
        return info?.hint ? String(info.hint) : "None";
    } catch {
        return "None";
    }
}

export async function verifyTelegramTwoFa(
    client: TelegramClient,
    plainPassword: string
): Promise<void> {
    const provider = getAuthProvider();
    const passwordInfo = await provider.getPasswordInfo(client);
    await provider.checkPassword(client, passwordInfo, plainPassword);
}
