import { EventEmitter } from 'node:events';
import { createSolanaRpc } from '@solana/web3.js';
import { RpcEndpointConfig } from '../config/index.js';
import { logger } from '../logger/index.js';

export type MarketTick = {
  symbol: string;
  price: number;
  bid: number;
  ask: number;
  liquidityUsd: number;
  timestamp: number;
};

export type OrderbookSnapshot = {
  market: string;
  bids: Array<{ price: number; size: number }>;
  asks: Array<{ price: number; size: number }>;
  fetchedAt: number;
};

export class MarketDataService extends EventEmitter {
  private polling?: NodeJS.Timeout;
  private rpc: ReturnType<typeof createSolanaRpc>;

  constructor(private endpoint: RpcEndpointConfig) {
    super();
    this.rpc = createSolanaRpc(endpoint.url as any);
  }

  public start(symbols: string[]): void {
    if (this.polling) return;
    logger.info({ endpoint: this.endpoint.name }, 'Starting market data polling');
    this.polling = setInterval(async () => {
      for (const symbol of symbols) {
        const tick = await this.fetchReferencePrice(symbol);
        this.emit('tick', tick);
      }
    }, 5_000);
  }

  public stop(): void {
    if (this.polling) {
      clearInterval(this.polling);
      this.polling = undefined;
      logger.info('Stopped market data polling');
    }
  }

  public async fetchOrderbookSnapshot(marketAddress: string): Promise<OrderbookSnapshot> {
    logger.debug({ marketAddress }, 'Fetching orderbook snapshot');
    // Placeholder until we wire in a real DEX integration.
    return {
      market: marketAddress,
      bids: [{ price: 100, size: 50 }],
      asks: [{ price: 101, size: 60 }],
      fetchedAt: Date.now()
    };
  }

  private async fetchReferencePrice(symbol: string): Promise<MarketTick> {
    // In lieu of a live oracle feed, mirror the last known slot price.
    const slot = await this.rpc.getSlot().send();
    const pseudoPrice = (Number(slot % 1000n) || 0) + Math.random();
    return {
      symbol,
      price: pseudoPrice,
      bid: pseudoPrice * 0.999,
      ask: pseudoPrice * 1.001,
      liquidityUsd: 500_000,
      timestamp: Date.now()
    };
  }

  public async fetchLiquidity(tokenMint: string): Promise<number> {
    // Replace with real DEX API; placeholder returns safe default.
    logger.debug({ tokenMint }, 'Fetching liquidity placeholder');
    return 1_000_000;
  }

  public async getWalletBalance(walletAddress: string): Promise<number> {
    const response = await this.rpc.getBalance(walletAddress as any).send();
    const lamports = Number(response.value ?? 0n);
    return lamports / 1_000_000_000;
  }
}
