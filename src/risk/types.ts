import { RiskConfig } from '../config/index.js';
import { MarketTick } from '../market/marketDataService.js';

export type TradeDirection = 'buy' | 'sell';

export type TradeSignal = {
  id: string;
  strategyId: string;
  direction: TradeDirection;
  tokenMint: string;
  dex: string;
  sizeSol: number;
  maxSlippageBps: number;
  expectedPrice: number;
  metadata?: Record<string, unknown>;
};

export type RiskContext = {
  walletAddress: string;
  walletBalanceSol: number;
  liquidityUsd: number;
  recentPrices: Array<{ timestamp: number; price: number }>;
  rpcEndpoint: string;
  rpcRequestsLastMinute: number;
  config: RiskConfig;
  marketTick: MarketTick;
};

export type FilterDecision = {
  ok: boolean;
  reason?: string;
  severity?: 'warn' | 'error';
  requiresApproval?: boolean;
};

export type RiskFilter = (signal: TradeSignal, context: RiskContext) => FilterDecision;
