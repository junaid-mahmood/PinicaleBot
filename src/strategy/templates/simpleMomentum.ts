import { randomUUID } from 'node:crypto';
import { MarketTick } from '../../market/marketDataService.js';
import { Strategy, StrategyContext } from '../baseStrategy.js';
import { TradeSignal } from '../../risk/types.js';

export interface MomentumConfig {
  lookback: number;
  thresholdBps: number;
  maxSlippageBps: number;
  maxOrderSizeSol: number;
}

export class SimpleMomentumStrategy implements Strategy {
  public readonly id = 'simple-momentum';
  public readonly name = 'Momentum Template';
  public readonly description =
    'Generates buy/sell signals when short term momentum exceeds a configurable threshold.';
  public readonly supportsLiveTrading = true;
  private priceHistory: number[] = [];

  constructor(private config: MomentumConfig) {}

  evaluateTick(tick: MarketTick, context: StrategyContext): TradeSignal[] {
    this.priceHistory.push(tick.price);
    if (this.priceHistory.length > this.config.lookback) {
      this.priceHistory.shift();
    }

    if (this.priceHistory.length < this.config.lookback) {
      return [];
    }

    const first = this.priceHistory[0]!;
    const last = this.priceHistory[this.priceHistory.length - 1]!;
    const changeBps = ((last - first) / first) * 10_000;

    const signals: TradeSignal[] = [];
    if (changeBps >= this.config.thresholdBps) {
      signals.push(this.buildSignal('buy', tick));
    } else if (changeBps <= -this.config.thresholdBps) {
      signals.push(this.buildSignal('sell', tick));
    }

    return signals;
  }

  private buildSignal(direction: 'buy' | 'sell', tick: MarketTick): TradeSignal {
    const baseline = this.priceHistory[0]!;
    return {
      id: randomUUID(),
      strategyId: this.id,
      direction,
      dex: 'placeholder-dex',
      expectedPrice: direction === 'buy' ? tick.ask : tick.bid,
      sizeSol: Math.min(this.config.maxOrderSizeSol, tick.liquidityUsd / tick.price / 100),
      maxSlippageBps: this.config.maxSlippageBps,
      tokenMint: tick.symbol,
      metadata: {
        reason: 'momentum',
        changeBps: ((tick.price - baseline) / baseline) * 10_000
      }
    };
  }
}

export const createDefaultMomentumStrategy = (): SimpleMomentumStrategy =>
  new SimpleMomentumStrategy({
    lookback: 5,
    thresholdBps: 50,
    maxSlippageBps: 150,
    maxOrderSizeSol: 5
  });
