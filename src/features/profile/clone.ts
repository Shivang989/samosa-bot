import fs from "fs";
import path from "path";
import { Api, TelegramClient } from "telegram";
import { CustomFile } from "telegram/client/uploads";
import { MongoStore } from "../../data/mongo/client";
import { SpeedEngine } from "../../speed/engine";
import { UserCommandPayload } from "../../telegram/types";

interface CloneBackupPhoto {
    index: number;
    data: string;
}

const BACKUP_DIR = path.join(process.cwd(), ".pfp_cache");

function ensureBackupDir(): void {
    if (!fs.existsSync(BACKUP_DIR)) {
        fs.mkdirSync(BACKUP_DIR, { recursive: true });
    }
}

async function backupSelfIdentity(client: TelegramClient, userId: string): Promise<void> {
    const col = MongoStore.collections.vault.db.collection("clone_backups");
    const existing = await col.findOne({ userId }).catch(() => null);
    if (existing) return;

    ensureBackupDir();
    const [me, myFull, userPhotos]: [any, any, any] = await Promise.all([
        client.getMe(),
        client.invoke(new Api.users.GetFullUser({ id: new Api.InputUserSelf() })).catch(() => null),
        client.invoke(new Api.photos.GetUserPhotos({
            userId: new Api.InputUserSelf(), offset: 0, maxId: BigInt(0) as any, limit: 10
        })).catch(() => null)
    ]);

    const backedUpPhotos: CloneBackupPhoto[] = [];
    try {
        const primaryBuf: any = await client.downloadProfilePhoto("me");
        if (primaryBuf && primaryBuf.length > 0) {
            const buf = Buffer.from(primaryBuf);
            fs.writeFileSync(path.join(BACKUP_DIR, `${userId}_0.jpg`), buf);
            backedUpPhotos.push({ index: 0, data: buf.toString("base64") });
        }
    } catch {}

    if (userPhotos?.photos?.length > 1) {
        for (let i = 1; i < userPhotos.photos.length; i++) {
            try {
                const buf: any = await client.downloadMedia(userPhotos.photos[i], {});
                if (buf && buf.length > 0) {
                    const b = Buffer.from(buf);
                    fs.writeFileSync(path.join(BACKUP_DIR, `${userId}_${i}.jpg`), b);
                    backedUpPhotos.push({ index: i, data: b.toString("base64") });
                }
            } catch {}
        }
    }

    await col.insertOne({
        userId,
        firstName: me?.firstName || "",
        lastName: me?.lastName || "",
        about: myFull?.fullUser?.about || "",
        photos: backedUpPhotos,
        createdAt: new Date()
    }).catch(() => {});

    if (userPhotos?.photos?.length > 0) {
        const deleteInput = userPhotos.photos
            .filter((p: any) => p instanceof Api.Photo)
            .map((p: any) => new Api.InputPhoto({ id: p.id, accessHash: p.accessHash, fileReference: p.fileReference }));
        if (deleteInput.length > 0) {
            await client.invoke(new Api.photos.DeletePhotos({ id: deleteInput })).catch(() => {});
        }
    }
}
async function restoreIdentityHandler(client: TelegramClient, message: any, userId: string): Promise<void> {
    const col = MongoStore.collections.vault.db.collection("clone_backups");
    const backup: any = await col.findOne({ userId }).catch(() => null);

    if (!backup) {
        if (typeof message.edit === "function") {
            await message.edit({ text: "⚠️ **No backup found. You are already in your original identity.**" }).catch(() => {});
        }
        return;
    }

    if (typeof message.edit === "function") {
        await message.edit({ text: "🔄 **Restoring original profile & photos...**" }).catch(() => {});
    }

    await client.invoke(new Api.account.UpdateProfile({
        firstName: backup.firstName || "",
        lastName: backup.lastName || "",
        about: backup.about || ""
    }));

    const currentPhotos: any = await client.invoke(new Api.photos.GetUserPhotos({
        userId: new Api.InputUserSelf(), offset: 0, maxId: BigInt(0) as any, limit: 1
    })).catch(() => null);

    if (currentPhotos?.photos?.[0] instanceof Api.Photo) {
        const top = currentPhotos.photos[0];
        await client.invoke(new Api.photos.DeletePhotos({
            id: [new Api.InputPhoto({ id: top.id, accessHash: top.accessHash, fileReference: top.fileReference })]
        })).catch(() => {});
    }

    const photos: CloneBackupPhoto[] = Array.isArray(backup.photos) ? backup.photos : [];
    for (let i = photos.length - 1; i >= 0; i--) {
        const item = photos[i];
        let rawBuffer: Buffer | null = item.data ? Buffer.from(item.data, "base64") : null;
        const diskPath = path.join(BACKUP_DIR, `${userId}_${item.index}.jpg`);
        if ((!rawBuffer || rawBuffer.length === 0) && fs.existsSync(diskPath)) {
            rawBuffer = fs.readFileSync(diskPath);
        }
        if (rawBuffer && rawBuffer.length > 0) {
            try {
                const uploaded = await client.uploadFile({
                    file: new CustomFile(`pfp_${item.index}.jpg`, rawBuffer.length, "", rawBuffer),
                    workers: 1
                });
                await client.invoke(new Api.photos.UploadProfilePhoto({ file: uploaded }));
            } catch {}
        }
        if (fs.existsSync(diskPath)) {
            try { fs.unlinkSync(diskPath); } catch {}
        }
    }

    await col.deleteOne({ userId }).catch(() => {});
    if (typeof message.delete === "function") {
        await message.delete({ revoke: true }).catch(() => {});
    }
}
export function registerProfileCommands(): void {
    SpeedEngine.registerCommand({
        name: ".clone",
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Backup own profile and clone target user's name, bio, and photo",
        handler: async (ctx) => {
            const { message, client, identity } = ctx.input.payload as UserCommandPayload;
            const targetQuery = ctx.input.args[1]?.trim();
            const reply = typeof message.getReplyMessage === "function" ? await message.getReplyMessage().catch(() => null) : null;

            let targetEntity: any = null;
            if (targetQuery) {
                const isNumeric = /^-?\d+$/.test(targetQuery);
                targetEntity = await client.getEntity(isNumeric ? (BigInt(targetQuery) as any) : targetQuery).catch(() => null);
            } else if (reply) {
                targetEntity = await reply.getSender().catch(() => null);
            }

            if (!targetEntity) {
                if (typeof message.edit === "function") {
                    await message.edit({ text: "⚠️ **Reply to a user or pass ID/@username.**\nUsage: `.clone` or `.clone <ID/@username>`" }).catch(() => {});
                }
                return;
            }

            if (targetEntity.className && targetEntity.className !== "User" && !targetEntity.firstName) {
                if (typeof message.edit === "function") {
                    await message.edit({ text: "⚠️ **Cannot clone channels or non-user entities.**" }).catch(() => {});
                }
                return;
            }

            if (typeof message.edit === "function") {
                await message.edit({ text: "🎭 **Backing up original profile and cloning...**" }).catch(() => {});
            }

            const targetInput = await client.getInputEntity(targetEntity.id || targetEntity);
            const [targetFull] = await ctx.parallel([
                ctx.timeTelegram(() => client.invoke(new Api.users.GetFullUser({ id: targetInput })).catch(() => null)),
                ctx.timeDb(() => backupSelfIdentity(client, identity.userId))
            ]);

            await ctx.timeTelegram(() =>
                client.invoke(new Api.account.UpdateProfile({
                    firstName: targetEntity.firstName || "",
                    lastName: targetEntity.lastName || "",
                    about: (targetFull as any)?.fullUser?.about || ""
                }))
            );

            try {
                const photoBuf: any = await client.downloadProfilePhoto(targetEntity);
                if (photoBuf && photoBuf.length > 0) {
                    const uploaded = await client.uploadFile({
                        file: new CustomFile("pfp.jpg", photoBuf.length, "", photoBuf),
                        workers: 1
                    });
                    await client.invoke(new Api.photos.UploadProfilePhoto({ file: uploaded }));
                }
            } catch {}

            if (typeof message.delete === "function") {
                await message.delete({ revoke: true }).catch(() => {});
            }
        }
    });

    SpeedEngine.registerCommand({
        name: ".return",
        aliases: [".wapis"],
        mode: "PARALLEL_IO",
        requiredRole: "USER",
        description: "Restore original backed-up profile name, bio, and photos",
        handler: async (ctx) => {
            const { message, client, identity } = ctx.input.payload as UserCommandPayload;
            await restoreIdentityHandler(client, message, identity.userId);
        }
    });
}
