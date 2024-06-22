import { logger } from '../logger/index.js';

export interface DexScreenerToken {
  chainId: string;
  dexId: string;
  url: string;
  pairAddress: string;
  baseToken: {
    address: string;
    name: string;
    symbol: string;
  };
  quoteToken: {
    address: string;
    name: string;
    symbol: string;
  };
  priceNative: string;
  priceUsd: string;
  txns: {
    m5: { buys: number; sells: number };
    h1: { buys: number; sells: number };
    h6: { buys: number; sells: number };
    h24: { buys: number; sells: number };
  };
  volume: {
    m5: number;
    h1: number;
    h6: number;
    h24: number;
  };
  priceChange: {
    m5: number;
    h1: number;
    h6: number;
    h24: number;
  };
  liquidity: {
    usd: number;
    base: number;
    quote: number;
  };
  fdv: number;
  marketCap: number;
  pairCreatedAt: number;
  info?: {
    imageUrl?: string;
    websites?: Array<{ label: string; url: string }>;
    socials?: Array<{ type: string; url: string }>;
  };
}

export interface DexScreenerResponse {
  schemaVersion: string;
  pairs: DexScreenerToken[];
}

export interface TokenFilterCriteria {
  minLiquidityUsd?: number;
  maxLiquidityUsd?: number;
  minMarketCap?: number;
  maxMarketCap?: number;
  minAgeMinutes?: number;
  maxAgeMinutes?: number;
  minVolumeH1?: number;
  minBuysH1?: number;
  minPriceChangeM5?: number;
  maxPriceChangeM5?: number;
  excludeTokens?: string[]; // Token symbols to exclude
}

export interface ScoredToken extends DexScreenerToken {
  score: number;
  scoreBreakdown: {
    liquidity: number;
    volume: number;
    momentum: number;
    age: number;
    buyPressure: number;
  };
  ageMinutes: number;
}

export class DexScreenerService {
  private readonly baseUrl = 'https://api.dexscreener.com/latest/dex';
  private readonly userAgent = 'Mozilla/5.0 (compatible; Solsniper/0.1)';

  /**
   * Search for newly created Solana token pairs
   */
  async searchNewTokens(chainId: string = 'solana'): Promise<DexScreenerToken[]> {
    try {
      const response = await fetch(`${this.baseUrl}/search?q=${chainId}`, {
        headers: {
          accept: 'application/json',
          'User-Agent': this.userAgent
        }
      });

      if (!response.ok) {
        throw new Error(`DexScreener API error: ${response.status} ${response.statusText}`);
      }

      const data: DexScreenerResponse = await response.json();
      logger.info({ totalPairs: data.pairs?.length ?? 0 }, 'Fetched pairs from DexScreener');

      return data.pairs ?? [];
    } catch (error) {
      logger.error({ error }, 'Failed to fetch from DexScreener');
      throw error;
    }
  }

  /**
   * Filter tokens based on criteria and apply intelligent scoring
   */
  filterAndScoreTokens(
    tokens: DexScreenerToken[],
    criteria: TokenFilterCriteria
  ): ScoredToken[] {
    const now = Date.now();

    const filtered = tokens.filter((token) => {
      // Calculate age
      const ageMs = now - token.pairCreatedAt;
      const ageMinutes = ageMs / (1000 * 60);

      // Age filters
      if (criteria.minAgeMinutes !== undefined && ageMinutes < criteria.minAgeMinutes) {
        return false;
      }
      if (criteria.maxAgeMinutes !== undefined && ageMinutes > criteria.maxAgeMinutes) {
        return false;
      }

      // Liquidity filters
      if (criteria.minLiquidityUsd && token.liquidity.usd < criteria.minLiquidityUsd) {
        return false;
      }
      if (criteria.maxLiquidityUsd && token.liquidity.usd > criteria.maxLiquidityUsd) {
        return false;
      }

      // Market cap filters
      if (criteria.minMarketCap && token.marketCap < criteria.minMarketCap) {
        return false;
      }
      if (criteria.maxMarketCap && token.marketCap > criteria.maxMarketCap) {
        return false;
      }

      // Volume filters
      if (criteria.minVolumeH1 && token.volume.h1 < criteria.minVolumeH1) {
        return false;
      }

      // Buy activity filters
      if (criteria.minBuysH1 && token.txns.h1.buys < criteria.minBuysH1) {
        return false;
      }

      // Price change filters
      if (criteria.minPriceChangeM5 !== undefined && token.priceChange.m5 < criteria.minPriceChangeM5) {
        return false;
      }
      if (criteria.maxPriceChangeM5 !== undefined && token.priceChange.m5 > criteria.maxPriceChangeM5) {
        return false;
      }

      // Exclude specific tokens
      if (criteria.excludeTokens && criteria.excludeTokens.includes(token.baseToken.symbol)) {
        return false;
      }

      return true;
    });

    // Score each token
    const scored = filtered.map((token) => {
      const ageMs = now - token.pairCreatedAt;
      const ageMinutes = ageMs / (1000 * 60);

      // Scoring components (0-100 each)
      const liquidityScore = this.scoreLiquidity(token.liquidity.usd);
      const volumeScore = this.scoreVolume(token.volume.h1, token.liquidity.usd);
      const momentumScore = this.scoreMomentum(token.priceChange);
      const ageScore = this.scoreAge(ageMinutes);
      const buyPressureScore = this.scoreBuyPressure(token.txns);

      // Weighted total score
      const score =
        liquidityScore * 0.25 +
        volumeScore * 0.20 +
        momentumScore * 0.25 +
        ageScore * 0.15 +
        buyPressureScore * 0.15;

      const scoredToken: ScoredToken = {
        ...token,
        score: Math.round(score * 10) / 10,
        scoreBreakdown: {
          liquidity: Math.round(liquidityScore * 10) / 10,
          volume: Math.round(volumeScore * 10) / 10,
          momentum: Math.round(momentumScore * 10) / 10,
          age: Math.round(ageScore * 10) / 10,
          buyPressure: Math.round(buyPressureScore * 10) / 10
        },
        ageMinutes: Math.round(ageMinutes * 10) / 10
      };

      return scoredToken;
    });

    // Sort by score descending
    return scored.sort((a, b) => b.score - a.score);
  }

  /**
   * Score liquidity (higher is better, but diminishing returns above $100k)
   */
  private scoreLiquidity(liquidityUsd: number): number {
    if (liquidityUsd < 1000) return 0;
    if (liquidityUsd < 5000) return 30;
    if (liquidityUsd < 10000) return 50;
    if (liquidityUsd < 25000) return 70;
    if (liquidityUsd < 50000) return 85;
    if (liquidityUsd < 100000) return 95;
    return 100;
  }

  /**
   * Score volume relative to liquidity (higher V/L ratio is better)
   */
  private scoreVolume(volumeH1: number, liquidityUsd: number): number {
    if (liquidityUsd === 0) return 0;
    const ratio = volumeH1 / liquidityUsd;

    if (ratio < 0.1) return 20;
    if (ratio < 0.3) return 40;
    if (ratio < 0.5) return 60;
    if (ratio < 1.0) return 80;
    return 100;
  }

  /**
   * Score price momentum (positive momentum is good, but extreme volatility is risky)
   */
  private scoreMomentum(priceChange: DexScreenerToken['priceChange']): number {
    const m5 = priceChange.m5 ?? 0;
    const h1 = priceChange.h1 ?? 0;

    // Strong recent pump with sustained growth
    if (m5 > 50 && h1 > 20) return 100;
    if (m5 > 30 && h1 > 10) return 90;
    if (m5 > 20 && h1 > 5) return 80;
    if (m5 > 10 && h1 > 0) return 70;
    if (m5 > 5) return 60;
    if (m5 > 0) return 50;

    // Negative momentum is bad
    if (m5 < -20) return 0;
    if (m5 < -10) return 20;
    return 40;
  }

  /**
   * Score age (prefer fresh tokens but not too fresh)
   */
  private scoreAge(ageMinutes: number): number {
    // Too new (< 5 min) - might be manipulated
    if (ageMinutes < 5) return 30;

    // Sweet spot: 5-30 minutes
    if (ageMinutes <= 30) return 100;

    // Still good: 30-60 minutes
    if (ageMinutes <= 60) return 80;

    // Older tokens get lower scores
    if (ageMinutes <= 120) return 60;
    if (ageMinutes <= 360) return 40;
    return 20;
  }

  /**
   * Score buy pressure (more buys vs sells is bullish)
   */
  private scoreBuyPressure(txns: DexScreenerToken['txns']): number {
    const h1Buys = txns.h1.buys ?? 0;
    const h1Sells = txns.h1.sells ?? 0;

    if (h1Buys + h1Sells === 0) return 0;

    const buyRatio = h1Buys / (h1Buys + h1Sells);

    if (buyRatio > 0.8) return 100;
    if (buyRatio > 0.7) return 85;
    if (buyRatio > 0.6) return 70;
    if (buyRatio > 0.5) return 50;
    if (buyRatio > 0.4) return 30;
    return 10;
  }

  /**
   * Get token details by pair address
   */
  async getTokenByPair(pairAddress: string): Promise<DexScreenerToken | null> {
    try {
      const response = await fetch(`${this.baseUrl}/pairs/solana/${pairAddress}`, {
        headers: {
          accept: 'application/json',
          'User-Agent': this.userAgent
        }
      });

      if (!response.ok) {
        throw new Error(`DexScreener API error: ${response.status} ${response.statusText}`);
      }

      const data: DexScreenerResponse = await response.json();
      return data.pairs?.[0] ?? null;
    } catch (error) {
      logger.error({ error, pairAddress }, 'Failed to fetch token by pair');
      return null;
    }
  }
}
