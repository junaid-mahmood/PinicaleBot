import { existsSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import pino from 'pino';

const logsDir = path.resolve('logs');
if (!existsSync(logsDir)) {
  mkdirSync(logsDir, { recursive: true });
}

const auditPath = path.join(logsDir, 'audit.log');
if (!existsSync(auditPath)) {
  writeFileSync(auditPath, '', { encoding: 'utf-8' });
}

export const logger = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  base: {
    service: 'solsniper',
    environment: process.env.NODE_ENV ?? 'development'
  },
  redact: ['wallet.privateKey']
});

export type AuditEvent = {
  type: string;
  detail: Record<string, unknown>;
  actor: string;
  timestamp?: string;
};

export function writeAuditLog(event: AuditEvent): void {
  const payload = {
    ...event,
    timestamp: new Date().toISOString()
  };
  appendFileSync(auditPath, `${JSON.stringify(payload)}\n`, { encoding: 'utf-8' });
  logger.info({ audit: payload }, 'audit event recorded');
}

export const structuredLog = logger;
