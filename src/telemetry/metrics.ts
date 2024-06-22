import http from 'node:http';
import { AppConfig } from '../config/index.js';
import { SqliteStore } from '../storage/sqliteStore.js';
import { logger } from '../logger/index.js';

export class TelemetryServer {
  private server?: http.Server;
  constructor(private config: AppConfig, private store: SqliteStore) {}

  public start(): void {
    if (!this.config.telemetry.enabled) {
      logger.info('Telemetry disabled in config');
      return;
    }

    this.server = http
      .createServer((_, res) => {
        const body = this.buildMetrics();
        res.writeHead(200, {
          'Content-Type': 'text/plain'
        });
        res.end(body);
      })
      .listen(this.config.telemetry.prometheusPort, () => {
        logger.info(
          { port: this.config.telemetry.prometheusPort },
          'Prometheus telemetry server listening'
        );
      });
  }

  public stop(): void {
    this.server?.close();
  }

  private buildMetrics(): string {
    // This is a placeholder until more signals are wired in.
    const timestamp = Date.now();
    this.store.appendTelemetry('heartbeat', timestamp);
    return `# HELP solsniper_heartbeat Timestamp heartbeat\n# TYPE solsniper_heartbeat gauge\nsolsniper_heartbeat ${timestamp}`;
  }
}
