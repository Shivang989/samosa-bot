import { MongoStore } from "../../data/mongo/client";
import { PostgresStore } from "../../data/postgres/client";
import { usersPostgresRepo } from "../../data/postgres/repos/users.repo";
import { encryptField } from "../../security/encrypt";
import { UserAccounts } from "../../telegram/user/accounts";

export interface PersistAuthorizedSessionParams {
    userId: string;
    firstName: string;
    username?: string;
    rawSessionString: string;
    e164Phone?: string;
}

export async function saveAndActivateUserSession(
    params: PersistAuthorizedSessionParams
): Promise<{ encryptedSession: string }> {
    const encryptedSession = encryptField(params.rawSessionString);
    const encryptedPhone = params.e164Phone ? encryptField(params.e164Phone) : undefined;
    const role = UserAccounts.resolveRole(params.userId);

    if (PostgresStore.isPrimaryReady()) {
        await usersPostgresRepo.upsertUser(params.userId, params.firstName, params.username, role).catch(() => {});
        await usersPostgresRepo
            .upsertSession(params.userId, encryptedSession, "CONNECTED", encryptedPhone)
            .catch(() => {});
    }

    const doc: Record<string, unknown> = {
        userId: params.userId,
        sessionString: encryptedSession,
        firstName: params.firstName,
        username: params.username || "",
        role,
        status: "CONNECTED",
        lastConnectedAt: new Date(),
        lastStateChange: new Date(),
        lastError: null,
        reconnectAttempts: 0
    };
    if (encryptedPhone) {
        doc.phoneNumber = encryptedPhone;
    }

    try {
        await MongoStore.collections.vault.db
            .collection("sessions")
            .updateOne({ userId: params.userId }, { $set: doc }, { upsert: true });
    } catch {}

    const started = await UserAccounts.startSession({
        userId: params.userId,
        sessionString: encryptedSession,
        firstName: params.firstName,
        username: params.username
    });

    if (!started) {
        throw new Error("Encrypted session was saved, but live reconnection verification failed.");
    }

    return { encryptedSession };
}
