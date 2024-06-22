import { FilterDecision, RiskContext, RiskFilter, TradeSignal } from './types.js';

export class RateLimiter {
  private hits = new Map<string, number[]>();

  constructor(private windowMs = 60_000) {}

  public record(key: string): void {
    const now = Date.now();
    const existing = this.hits.get(key) ?? [];
    const filtered = existing.filter((timestamp) => now - timestamp < this.windowMs);
    filtered.push(now);
    this.hits.set(key, filtered);
  }

  public count(key: string): number {
    const now = Date.now();
    const filtered = (this.hits.get(key) ?? []).filter(
      (timestamp) => now - timestamp < this.windowMs
    );
    this.hits.set(key, filtered);
    return filtered.length;
  }
}

const buildDecision = (
  ok: boolean,
  reason: string,
  severity: 'warn' | 'error' = 'error',
  requiresApproval = false
): FilterDecision => ({ ok, reason, severity, requiresApproval });

export const maxOrderSizeFilter: RiskFilter = (signal, context) => {
  if (signal.sizeSol > context.config.maxOrderSizeSol) {
    return buildDecision(
      false,
      `Order size ${signal.sizeSol} SOL exceeds configured maximum of ${context.config.maxOrderSizeSol} SOL`
    );
  }

  const notionalUsd = signal.sizeSol * context.marketTick.price;
  if (notionalUsd > context.liquidityUsd * 0.05) {
    return buildDecision(false, 'Requested notional exceeds 5% of available liquidity');
  }

  return { ok: true };
};

export const minLiquidityFilter: RiskFilter = (_, context) => {
  if (context.liquidityUsd < context.config.minLiquidityUsd) {
    return buildDecision(false, 'Liquidity below configured threshold');
  }
  return { ok: true };
};

export const circuitBreakerFilter: RiskFilter = (_, context) => {
  const windowStart = Date.now() - context.config.circuitBreakerWindowSec * 1_000;
  const windowPrices = context.recentPrices.filter((entry) => entry.timestamp >= windowStart);
  if (windowPrices.length === 0) return { ok: true };
  const first = windowPrices[0].price;
  const last = windowPrices[windowPrices.length - 1].price;
  const changePct = ((last - first) / first) * 100;
  if (Math.abs(changePct) > context.config.circuitBreakerPct) {
    return buildDecision(false, `Circuit breaker tripped at ${changePct.toFixed(2)}% move`);
  }
  return { ok: true };
};

export const blacklistFilter: RiskFilter = (signal, context) => {
  if (context.config.blacklistedTokens.includes(signal.tokenMint)) {
    return buildDecision(false, `Token ${signal.tokenMint} is blacklisted`);
  }
  return { ok: true };
};

export const manualApprovalFilter: RiskFilter = (signal, context) => {
  const notional = signal.sizeSol * context.marketTick.price;
  if (notional >= context.config.requireManualApprovalAboveUsd) {
    return {
      ok: true,
      requiresApproval: true,
      severity: 'warn',
      reason: `Manual approval required for notional ${notional.toFixed(2)} USD`
    };
  }
  if (signal.maxSlippageBps > 300) {
    return {
      ok: true,
      requiresApproval: true,
      severity: 'warn',
      reason: 'Manual approval required for high slippage setting'
    };
  }
  return { ok: true };
};

export const buildRateLimiterFilter = (limiter: RateLimiter): RiskFilter => {
  return (_signal: TradeSignal, context: RiskContext) => {
    limiter.record(context.walletAddress);
    const walletCount = limiter.count(context.walletAddress);
    if (walletCount > context.config.rateLimitPerWallet) {
      return buildDecision(false, 'Wallet level rate limit exceeded');
    }

    limiter.record(context.rpcEndpoint);
    const rpcCount = limiter.count(context.rpcEndpoint);
    if (rpcCount > context.config.rateLimitPerWallet * 2) {
      return buildDecision(false, 'RPC rate limit exceeded', 'warn');
    }

    return { ok: true };
  };
};

export const applyFilters = (
  filters: RiskFilter[],
  signal: TradeSignal,
  context: RiskContext
): FilterDecision[] => filters.map((filter) => filter(signal, context));
