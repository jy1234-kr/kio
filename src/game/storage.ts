// Persistence interface + atomic local JSON storage for Node server.ts
// Zero native dependencies so it works identically alongside Cloudflare DO SQLite storage.

import fs from 'node:fs';
import path from 'node:path';

export interface PersistedData {
  social: unknown;
  world: unknown;
  savedAt: number;
}

export interface StorageAdapter {
  load(): Promise<PersistedData | null>;
  save(data: PersistedData): Promise<void>;
}

export class LocalFileStorage implements StorageAdapter {
  private readonly filePath: string;
  private readonly tempPath: string;

  constructor(dir = path.resolve(process.cwd(), '.data'), file = 'kiomet-state.json') {
    fs.mkdirSync(dir, { recursive: true });
    this.filePath = path.join(dir, file);
    this.tempPath = `${this.filePath}.tmp`;
  }

  public async load(): Promise<PersistedData | null> {
    try {
      if (!fs.existsSync(this.filePath)) return null;
      const raw = await fs.promises.readFile(this.filePath, 'utf-8');
      return JSON.parse(raw) as PersistedData;
    } catch {
      return null;
    }
  }

  public async save(data: PersistedData): Promise<void> {
    const json = JSON.stringify(data);
    await fs.promises.writeFile(this.tempPath, json, 'utf-8');
    await fs.promises.rename(this.tempPath, this.filePath);
  }
}
