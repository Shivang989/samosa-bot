export class AppError extends Error {
    public readonly code: string;
    public readonly userSafeMessage: string;
    public readonly isOperational: boolean;

    constructor(code: string, internalMessage: string, userSafeMessage?: string, isOperational = true) {
        super(internalMessage);
        this.name = this.constructor.name;
        this.code = code;
        this.userSafeMessage = userSafeMessage || "An unexpected error occurred. Please try again.";
        this.isOperational = isOperational;
    }
}

export class ConfigError extends AppError {
    constructor(internalMessage: string) {
        super("CONFIG_ERROR", internalMessage, "Service configuration error.", false);
    }
}

export class ValidationError extends AppError {
    constructor(userSafeMessage: string, internalMessage?: string) {
        super("VALIDATION_ERROR", internalMessage || userSafeMessage, userSafeMessage, true);
    }
}

export class AuthorizationError extends AppError {
    constructor(userSafeMessage = "Access denied.") {
        super("AUTHORIZATION_ERROR", userSafeMessage, userSafeMessage, true);
    }
}

export class ExternalServiceError extends AppError {
    constructor(serviceName: string, internalMessage: string, userSafeMessage?: string) {
        super(
            "EXTERNAL_SERVICE_ERROR",
            `[${serviceName}] ${internalMessage}`,
            userSafeMessage || `${serviceName} is temporarily unavailable.`,
            true
        );
    }
}

export function toSafeUserMessage(err: unknown): string {
    if (err instanceof AppError) {
        return err.userSafeMessage;
    }
    return "Operation failed due to an internal error.";
}
