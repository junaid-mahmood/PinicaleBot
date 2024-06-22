import { Strategy, StrategyContext } from '../strategy/baseStrategy.js';
import { RiskEngine } from '../risk/riskEngine.js';
import { TradeSignal } from '../risk/types.js';
import { MarketTick } from '../market/marketDataService.js';

export type HistoricalBar = MarketTick & { volumeUsd: number };

export type BacktestOptions = {
  startingBalanceSol: number;
  slippageBps: number;
  feeBps: number;
};

export type ExecutedTrade = {
  signal: TradeSignal;
  executedPrice: number;
  pnl: number;
  timestamp: number;
};

export type BacktestMetadata = {
  totalTicks: number;
  strategy: string;
  [key: string]: unknown;
};

export type BacktestSummary = {
  netPnLSol: number;
  endingBalanceSol: number;
  trades: ExecutedTrade[];
  approvalsRequired: number;
  blockedSignals: number;
  metadata: BacktestMetadata;
};

export class BacktestEngine {
  constructor(private riskEngine: RiskEngine) {}

  public run(
    strategy: Strategy,
    ticks: HistoricalBar[],
    ctx: StrategyContext,
    options: BacktestOptions
  ): BacktestSummary {
    let balance = options.startingBalanceSol;
    const trades: ExecutedTrade[] = [];
    let approvalsRequired = 0;
    let blockedSignals = 0;

    for (const tick of ticks) {
      const signals = strategy.evaluateTick(tick, ctx);
      for (const signal of signals) {
        const riskSummary = this.riskEngine.assess(signal, {
          walletAddress: 'backtest-wallet',
          walletBalanceSol: balance,
          liquidityUsd: tick.liquidityUsd,
          recentPrices: [{ timestamp: tick.timestamp, price: tick.price }],
          rpcEndpoint: 'backtest',
          rpcRequestsLastMinute: 0,
          config: ctx.risk,
          marketTick: tick
        });

        if (riskSummary.requiresApproval) approvalsRequired += 1;
        if (riskSummary.blocked) {
          blockedSignals += 1;
          continue;
        }

        const executionPrice = this.applyCosts(signal, tick.price, options);
        const pnl = this.evaluatePnL(signal, executionPrice, tick);

        balance += pnl;
        trades.push({
          signal,
          executedPrice: executionPrice,
          pnl,
          timestamp: tick.timestamp
        });
      }
    }

    return {
      netPnLSol: balance - options.startingBalanceSol,
      endingBalanceSol: balance,
      trades,
      approvalsRequired,
      blockedSignals,
      metadata: {
        totalTicks: ticks.length,
        strategy: strategy.name
      }
    };
  }

  private applyCosts(signal: TradeSignal, price: number, options: BacktestOptions): number {
    const directionMultiplier = signal.direction === 'buy' ? 1 : -1;
    const slippage = price * (options.slippageBps / 10_000) * directionMultiplier;
    const fee = price * (options.feeBps / 10_000);
    return price + slippage + fee;
  }

  private evaluatePnL(signal: TradeSignal, executionPrice: number, tick: MarketTick): number {
    const exitPrice = signal.direction === 'buy' ? tick.bid : tick.ask;
    const directionMultiplier = signal.direction === 'buy' ? 1 : -1;
    const perUnit = (exitPrice - executionPrice) * directionMultiplier;
    return perUnit * signal.sizeSol;
  }
}
