import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const rpcSchema = z.object({
  name: z.string().min(2),
  url: z.string().url(),
  mevProtected: z.boolean().default(false),
  rateLimitPerMinute: z.number().int().positive().default(60)
});

const riskSchema = z.object({
  maxOrderSizeSol: z.number().positive(),
  minLiquidityUsd: z.number().positive(),
  circuitBreakerPct: z.number().positive(),
  circuitBreakerWindowSec: z.number().int().positive(),
  rateLimitPerWallet: z.number().int().positive(),
  blacklistedTokens: z.array(z.string()).default([]),
  requireManualApprovalAboveUsd: z.number().positive()
});

const configSchema = z.object({
  defaultRpc: z.string(),
  rpc: z.array(rpcSchema).min(1),
  risk: riskSchema,
  storage: z.object({
    sqlitePath: z.string().min(2)
  }),
  telemetry: z.object({
    enabled: z.boolean().default(false),
    prometheusPort: z.number().int().positive().default(9464)
  })
});

export type AppConfig = z.infer<typeof configSchema>;
export type RpcEndpointConfig = z.infer<typeof rpcSchema>;
export type RiskConfig = z.infer<typeof riskSchema>;

const CONFIG_PATH = process.env.SOLSNIPER_CONFIG ?? path.resolve('config/local-config.json');

const FALLBACK_CONFIG: AppConfig = {
  defaultRpc: 'helius-protected',
  rpc: [
    {
      name: 'helius-protected',
      url: 'https://rpc.helius.xyz/?api-key=REPLACE_ME',
      mevProtected: true,
      rateLimitPerMinute: 90
    }
  ],
  risk: {
    maxOrderSizeSol: 50,
    minLiquidityUsd: 250000,
    circuitBreakerPct: 3,
    circuitBreakerWindowSec: 15,
    rateLimitPerWallet: 10,
    blacklistedTokens: [],
    requireManualApprovalAboveUsd: 10000
  },
  storage: {
    sqlitePath: 'data/solsniper.db'
  },
  telemetry: {
    enabled: false,
    prometheusPort: 9464
  }
};

export const loadConfig = (): AppConfig => {
  if (!existsSync(CONFIG_PATH)) {
    saveConfig(FALLBACK_CONFIG);
    return FALLBACK_CONFIG;
  }
  const raw = readFileSync(CONFIG_PATH, 'utf-8');
  const parsed = JSON.parse(raw);
  return configSchema.parse(parsed);
};

export const saveConfig = (config: AppConfig): void => {
  writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
};

export class ConfigService {
  private current: AppConfig;

  constructor() {
    this.current = loadConfig();
  }

  public getConfig(): AppConfig {
    return this.current;
  }

  public refresh(): AppConfig {
    this.current = loadConfig();
    return this.current;
  }

  public setRpcEndpoint(endpoint: RpcEndpointConfig): AppConfig {
    const others = this.current.rpc.filter((rpc) => rpc.name !== endpoint.name);
    this.current = {
      ...this.current,
      rpc: [...others, endpoint]
    };
    saveConfig(this.current);
    return this.current;
  }

  public setDefaultRpc(name: string): AppConfig {
    if (!this.current.rpc.some((rpc) => rpc.name === name)) {
      throw new Error(`RPC endpoint ${name} not found`);
    }
    this.current = { ...this.current, defaultRpc: name };
    saveConfig(this.current);
    return this.current;
  }

  public updateRisk(partial: Partial<RiskConfig>): AppConfig {
    this.current = {
      ...this.current,
      risk: {
        ...this.current.risk,
        ...partial
      }
    };
    saveConfig(this.current);
    return this.current;
  }

  public getRpcEndpoint(name?: string): RpcEndpointConfig {
    const targetName = name ?? this.current.defaultRpc;
    const endpoint = this.current.rpc.find((rpc) => rpc.name === targetName);
    if (!endpoint) {
      throw new Error(`RPC endpoint ${targetName} missing from config`);
    }
    return endpoint;
  }
}
