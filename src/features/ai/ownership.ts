import { MongoStore } from "../../data/mongo/client";
import { decryptField, encryptField } from "../../security/encrypt";
import { SpeedEngine } from "../../speed/engine";
import { UserCommandPayload } from "../../telegram/types";
import { UserAccounts } from "../../telegram/user/accounts";

export async function getStored2FaPassword(): Promise<string | null> {
    try {
        const col = MongoStore.collections.vault.db.collection("bot_config");
        const config: any = await col.findOne({ $or: [{ configKey: "system_owner" }, { tg2faPassword: { $exists: true } }] });
        if (!config?.tg2faPassword) return null;

        const rawVal = String(config.tg2faPassword);
        if (!rawVal.startsWith("enc:v1:")) {
            const encrypted = encryptField(rawVal);
            await col.updateOne({ _id: config._id }, { $set: { tg2faPassword: encrypted, isEncrypted: true, migratedAt: new Date() } }).catch(() => {});
            return rawVal;
        }
        const dec = decryptField(rawVal);
        return dec.success ? dec.data : null;
    } catch {
        return null;
    }
}
export function registerOwnershipCommands(): void {
    SpeedEngine.registerCommand({
        name: ".owner",
        mode: "PARALLEL_IO",
        requiredRole: "OWNER",
        description: "Inspect Samosa ownership matrix and 2FA encryption status",
        handler: async (ctx) => {
            const { message, client, identity } = ctx.input.payload as UserCommandPayload;
            const me: any = await client.getMe().catch(() => null);
            const col = MongoStore.collections.vault.db.collection("bot_config");
            const config: any = await col.findOne({ $or: [{ configKey: "system_owner" }, { tg2faPassword: { $exists: true } }] }).catch(() => null);

            let twoFaStatus = "⚪ Not Configured";
            if (config?.tg2faPassword) {
                const dec = decryptField(String(config.tg2faPassword));
                twoFaStatus = dec.success ? "🟢 Configured (AES-256-GCM Encrypted)" : "⚠️ Decryption Error";
            }

            const info = [
                `👑 **Samosa System Ownership Matrix**`,
                `━━━━━━━━━━━━━━━━━━━━━`,
                `👤 **Root Owner:** ${me?.firstName || identity.firstName} (\`${identity.userId}\`)`,
                `🔐 **2FA Storage:** ${twoFaStatus}`,
                `🔄 **Active Sessions:** \`${UserAccounts.getActiveUserIds().length}\``,
                ``,
                `• \`.ownerpass <password>\` — Encrypt & save 2FA password`,
                `• \`.ownerpass status\` | \`.ownerpass clear\``
            ].join("\n");

            if (typeof message.edit === "function") await message.edit({ text: info }).catch(() => {});
        }
    });

    SpeedEngine.registerCommand({
        name: ".ownerpass",
        mode: "PARALLEL_IO",
        requiredRole: "OWNER",
        description: "Store, audit, or clear AES-256-GCM encrypted owner 2FA password",
        handler: async (ctx) => {
            const { message } = ctx.input.payload as UserCommandPayload;
            const sub = (ctx.input.args[1] || "").toLowerCase();
            const col = MongoStore.collections.vault.db.collection("bot_config");

            if (sub === "status" || sub === "check") {
                const config: any = await col.findOne({ $or: [{ configKey: "system_owner" }, { tg2faPassword: { $exists: true } }] }).catch(() => null);
                const statusText = !config?.tg2faPassword
                    ? "⚪ **No 2FA password stored.**"
                    : decryptField(String(config.tg2faPassword)).success
                    ? "🟢 **2FA Password:** AES-256-GCM encrypted."
                    : "⚠️ **2FA Password:** Decryption error.";
                if (typeof message.edit === "function") await message.edit({ text: statusText }).catch(() => {});
                return;
            }

            if (sub === "clear" || sub === "delete") {
                await col.updateOne(
                    { $or: [{ configKey: "system_owner" }, { tg2faPassword: { $exists: true } }] },
                    { $unset: { tg2faPassword: "", isEncrypted: "" }, $set: { updatedAt: new Date() } }
                ).catch(() => {});
                if (typeof message.edit === "function") await message.edit({ text: "🗑️ **Stored 2FA password cleared.**" }).catch(() => {});
                return;
            }

            const passwordInput = ctx.input.args.slice(1).join(" ").trim();
            if (!passwordInput) {
                if (typeof message.edit === "function") await message.edit({ text: "⚠️ **Usage:** `.ownerpass <2fa_password>`" }).catch(() => {});
                return;
            }

            const ciphertext = encryptField(passwordInput);
            await col.updateOne(
                { configKey: "system_owner" },
                { $set: { configKey: "system_owner", tg2faPassword: ciphertext, isEncrypted: true, updatedAt: new Date() } },
                { upsert: true }
            );
            if (typeof message.edit === "function") {
                await message.edit({ text: "✅ **2FA Password encrypted (`enc:v1:`) and saved.**" }).catch(() => {});
            }
        }
    });
}
