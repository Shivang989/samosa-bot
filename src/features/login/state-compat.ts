import { terminateLoginSession } from "./state";

export async function clearLoginState(userId: string): Promise<void> {
    await terminateLoginSession(userId, "CANCELLED");
}
