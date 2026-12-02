import { AuthorizationError } from "../core/errors";

export type CommandExecutionMode = "INSTANT" | "PARALLEL_IO" | "BACKGROUND_JOB";
export type RequiredRole = "USER" | "OWNER";

export interface SpeedCommandInput {
    command: string;
    args: string[];
    rawText: string;
    userId: string;
    chatId: string;
    role: RequiredRole;
    receivedAtNs: bigint;
    payload?: unknown;
}

export interface SpeedExecutionContext {
    input: SpeedCommandInput;
    timeDb<T>(operation: () => Promise<T>): Promise<T>;
    timeRedis<T>(operation: () => Promise<T>): Promise<T>;
    timeTelegram<T>(operation: () => Promise<T>): Promise<T>;
    parallel<T extends readonly unknown[]>(
        tasks: { [K in keyof T]: Promise<T[K]> }
    ): Promise<T>;
    getCached<T>(key: string): T | undefined;
    setCached<T>(key: string, value: T, ttlMs?: number): void;
    invalidateCache(keyOrPrefix: string, isPrefix?: boolean): void;
}

export type SpeedCommandHandler = (ctx: SpeedExecutionContext) => Promise<void>;

export interface RegisteredCommand {
    name: string;
    aliases?: string[];
    mode: CommandExecutionMode;
    requiredRole: RequiredRole;
    description: string;
    handler: SpeedCommandHandler;
}

export function normalizeCommandTrigger(trigger: string): string {
    const cleaned = trigger.toLowerCase().trim();
    return cleaned.replace(/^#([a-z][a-z0-9_]*)$/, ".$1");
}

export class CommandRegistry {
    private commands: Map<string, RegisteredCommand> = new Map();

    public register(definition: RegisteredCommand): void {
        const primary = definition.name.toLowerCase().trim();
        this.commands.set(primary, { ...definition, name: primary });

        if (definition.aliases) {
            for (const alias of definition.aliases) {
                const normalizedAlias = alias.toLowerCase().trim();
                if (normalizedAlias) {
                    this.commands.set(normalizedAlias, { ...definition, name: primary });
                }
            }
        }
    }

    public resolve(trigger: string): RegisteredCommand | undefined {
        return this.commands.get(normalizeCommandTrigger(trigger));
    }

    public enforcePermission(definition: RegisteredCommand, actorRole: RequiredRole): void {
        if (definition.requiredRole === "OWNER" && actorRole !== "OWNER") {
            throw new AuthorizationError("Owner permission is required for this command.");
        }
    }

    public listPrimaryCommands(): RegisteredCommand[] {
        const unique = new Map<string, RegisteredCommand>();
        for (const def of this.commands.values()) {
            unique.set(def.name, def);
        }
        return Array.from(unique.values());
    }
}
