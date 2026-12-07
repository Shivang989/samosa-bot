export type FlowClearCallback = (userId?: string) => void | Promise<void>;

class DmFlowCoordinatorRegistry {
    private cleaners = new Map<string, FlowClearCallback>();

    public register(flowName: string, clearFn: FlowClearCallback): void {
        this.cleaners.set(flowName, clearFn);
    }

    public async activate(userId: string, activeFlowName: string): Promise<void> {
        if (!userId) return;
        for (const [name, clearFn] of this.cleaners.entries()) {
            if (name === activeFlowName) continue;
            await Promise.resolve(clearFn(userId)).catch(() => {});
        }
    }

    public async clearAll(userId?: string): Promise<void> {
        for (const clearFn of this.cleaners.values()) {
            await Promise.resolve(clearFn(userId)).catch(() => {});
        }
    }
}

export const DmFlowCoordinator = new DmFlowCoordinatorRegistry();
