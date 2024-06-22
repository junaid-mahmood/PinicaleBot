import { AppConfig } from '../config/index.js';
import { logger } from '../logger/index.js';
import {
  applyFilters,
  blacklistFilter,
  buildRateLimiterFilter,
  circuitBreakerFilter,
  manualApprovalFilter,
  maxOrderSizeFilter,
  minLiquidityFilter,
  RateLimiter
} from './filters.js';
import { FilterDecision, RiskContext, RiskFilter, TradeSignal } from './types.js';

export type RiskAssessment = {
  blocked: boolean;
  requiresApproval: boolean;
  reasons: FilterDecision[];
};

export class RiskEngine {
  private filters: RiskFilter[];
  private limiter: RateLimiter;

  constructor(private config: AppConfig, limiter?: RateLimiter) {
    this.limiter = limiter ?? new RateLimiter();
    this.filters = [
      maxOrderSizeFilter,
      minLiquidityFilter,
      circuitBreakerFilter,
      blacklistFilter,
      manualApprovalFilter,
      buildRateLimiterFilter(this.limiter)
    ];
  }

  public assess(signal: TradeSignal, context: RiskContext): RiskAssessment {
    const results = applyFilters(this.filters, signal, context);
    const blocked = results.some((decision) => !decision.ok);
    const requiresApproval = results.some((decision) => decision.requiresApproval);
    logger.debug({ signal, results }, 'Risk assessment result');
    return { blocked, requiresApproval, reasons: results };
  }
}
