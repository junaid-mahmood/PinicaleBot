import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { BacktestSummary } from './engine.js';

export const renderBacktestSummary = (summary: BacktestSummary): string => {
  const { netPnLSol, endingBalanceSol, trades, approvalsRequired, blockedSignals } = summary;
  return `Strategy: ${summary.metadata.strategy}\nTrades: ${trades.length}\nApprovals Required: ${approvalsRequired}\nBlocked Signals: ${blockedSignals}\nNet PnL (SOL): ${netPnLSol.toFixed(4)}\nEnding Balance (SOL): ${endingBalanceSol.toFixed(4)}`;
};

export const persistBacktestReport = (summary: BacktestSummary, filename?: string): string => {
  const safeName =
    filename ?? `reports/backtest-${summary.metadata.strategy.replace(/\s+/g, '-')}-${Date.now()}.json`;
  const resolved = path.resolve(safeName);
  writeFileSync(resolved, JSON.stringify(summary, null, 2));
  return resolved;
};
