import { MarketTick } from '../market/marketDataService.js';
import { RiskConfig } from '../config/index.js';
import { TradeSignal } from '../risk/types.js';

export type StrategyConfig = Record<string, unknown> & {
  maxPositions?: number;
};

export interface StrategyContext {
  risk: RiskConfig;
  config: StrategyConfig;
}

export interface Strategy {
  id: string;
  name: string;
  description: string;
  supportsLiveTrading: boolean;
  evaluateTick(tick: MarketTick, context: StrategyContext): TradeSignal[];
}
