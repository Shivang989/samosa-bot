import { redisFlow } from "../../data/redis/flow";
import { DmFlowCoordinator } from "../../telegram/bot/flow-coordinator";
import { HelpInteractionFlow } from "./help.types";

const FLOW_TTL_SECONDS = 600;
const localFlows = new Map<string, HelpInteractionFlow>();

function flowKey(userId: string): string {
    return `help_v2:${userId}`;
}

export class HelpFlowStore {
    public static initCoordinator(): void {
        DmFlowCoordinator.register("help_center_v2", (userId) => {
            if (userId) {
                localFlows.delete(userId);
                void redisFlow.clearFlowState(flowKey(userId));
            } else {
                localFlows.clear();
            }
        });
    }

    public static async set(flow: Omit<HelpInteractionFlow, "expiresAt">): Promise<void> {
        await DmFlowCoordinator.activate(flow.userId, "help_center_v2");
        const record: HelpInteractionFlow = {
            ...flow,
            expiresAt: Date.now() + FLOW_TTL_SECONDS * 1000
        };
        localFlows.set(flow.userId, record);
        await redisFlow.setFlowState(flowKey(flow.userId), record, FLOW_TTL_SECONDS);
    }

    public static async get(userId: string): Promise<HelpInteractionFlow | null> {
        const local = localFlows.get(userId);
        if (local) {
            if (Date.now() > local.expiresAt) {
                await this.clear(userId);
                return null;
            }
            return local;
        }
        const remote = await redisFlow.getFlowState<HelpInteractionFlow>(flowKey(userId));
        if (!remote) return null;
        if (Date.now() > remote.expiresAt) {
            await this.clear(userId);
            return null;
        }
        localFlows.set(userId, remote);
        return remote;
    }

    public static async clear(userId: string): Promise<void> {
        localFlows.delete(userId);
        await redisFlow.clearFlowState(flowKey(userId));
    }

    public static clearAllForTests(): void {
        localFlows.clear();
    }
}

