import Database from 'better-sqlite3';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { AppConfig } from '../config/index.js';
import { logger } from '../logger/index.js';

export class SqliteStore {
  private db: Database.Database;

  constructor(private config: AppConfig) {
    const resolved = path.resolve(config.storage.sqlitePath);
    const dir = path.dirname(resolved);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    this.db = new Database(resolved);
    this.prepare();
  }

  private prepare(): void {
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS kv (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )`
      )
      .run();

    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS telemetry (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        metric TEXT NOT NULL,
        value REAL,
        created_at TEXT NOT NULL
      )`
      )
      .run();
  }

  public put<T>(key: string, value: T): void {
    this.db
      .prepare(`INSERT INTO kv(key, value) VALUES(@key, @value)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
      .run({ key, value: JSON.stringify(value) });
  }

  public get<T>(key: string): T | undefined {
    const row = this.db.prepare(`SELECT value FROM kv WHERE key = ?`).get(key) as
      | { value: string }
      | undefined;
    if (!row) return undefined;
    try {
      return JSON.parse(row.value) as T;
    } catch (error) {
      logger.error({ error }, 'failed to parse sqlite record');
      return undefined;
    }
  }

  public appendTelemetry(metric: string, value: number): void {
    this.db
      .prepare(`INSERT INTO telemetry(metric, value, created_at) VALUES (?, ?, ?)`)
      .run(metric, value, new Date().toISOString());
  }
}
