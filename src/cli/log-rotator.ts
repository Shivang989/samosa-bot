import fs from "fs";
import path from "path";
import { redactSensitiveText } from "../core/logger";

export interface RotatingLogOptions {
    filePath: string;
    maxBytes?: number;
    maxFiles?: number;
    redact?: boolean;
}

/**
 * Size-based rotating file writer with bounded archive retention and automatic secret redaction.
 */
export class RotatingLogWriter {
    private readonly filePath: string;
    private readonly maxBytes: number;
    private readonly maxFiles: number;
    private readonly redact: boolean;
    private currentBytes = 0;

    constructor(options: RotatingLogOptions) {
        this.filePath = path.resolve(options.filePath);
        this.maxBytes = Math.max(1024, options.maxBytes ?? 5 * 1024 * 1024); // Default 5 MB
        this.maxFiles = Math.max(1, options.maxFiles ?? 5); // Keep 5 rotated archives
        this.redact = options.redact !== false;

        fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        if (fs.existsSync(this.filePath)) {
            this.currentBytes = fs.statSync(this.filePath).size;
        }
    }

    public write(chunk: string | Buffer): void {
        const rawText = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
        if (!rawText) return;

        const safeText = this.redact ? redactSensitiveText(rawText) : rawText;
        const byteLen = Buffer.byteLength(safeText, "utf8");

        if (this.currentBytes > 0 && this.currentBytes + byteLen > this.maxBytes) {
            this.rotate();
        }

        fs.appendFileSync(this.filePath, safeText, "utf8");
        this.currentBytes += byteLen;
    }

    public writeLine(line: string): void {
        const normalized = line.endsWith("\n") ? line : `${line}\n`;
        this.write(normalized);
    }

    public rotate(): void {
        // Delete oldest archive if it exists
        const oldestPath = `${this.filePath}.${this.maxFiles}`;
        if (fs.existsSync(oldestPath)) {
            fs.rmSync(oldestPath, { force: true });
        }

        // Shift N-1 -> N ... 1 -> 2
        for (let i = this.maxFiles - 1; i >= 1; i--) {
            const src = `${this.filePath}.${i}`;
            const dst = `${this.filePath}.${i + 1}`;
            if (fs.existsSync(src)) {
                fs.renameSync(src, dst);
            }
        }

        // Move active log -> .1
        if (fs.existsSync(this.filePath)) {
            fs.renameSync(this.filePath, `${this.filePath}.1`);
        }

        this.currentBytes = 0;
    }

    public listArchives(): string[] {
        const archives: string[] = [];
        for (let i = 1; i <= this.maxFiles; i++) {
            const candidate = `${this.filePath}.${i}`;
            if (fs.existsSync(candidate)) {
                archives.push(candidate);
            }
        }
        return archives;
    }
}
