# Pinnacle

Real-time Solana token discovery and execution with intelligent scoring. Scan DexScreener, score tokens on liquidity/momentum/volume, and execute automatically or manually.

## Quick Start
```bash
npm install
npm run build
npm run cli -- snipe
```

First run triggers risk acknowledgment. Provide wallet credentials or set environment variables.

## Features
- **Real-time Discovery** – Live DexScreener API integration
- **Smart Scoring** – Multi-factor algorithm (liquidity, volume, momentum, age, buy pressure)
- **Agent Mode** – Autonomous execution on high-scoring targets
- **Risk Engine** – Circuit breakers, rate limiting, liquidity checks
- **MEV Protection** – Helius/QuickNode/Jito RPC support
- **Audit Logging** – Complete transaction history

## Commands

```bash
npm run cli -- snipe                                    # Interactive mode
npm run cli -- snipe --agent-mode --agent-score 85      # Auto-execute on 85+ score
npm run cli -- snipe --min-liq 10000 --max-age 20       # Custom filters
npm run cli -- status                                   # Check wallet balance
npm run cli -- logs --tail 20                           # View audit logs
npm run cli -- backtest simple-momentum --file data.json # Historical replay
```

## Scoring System

| Factor | Weight | Sweet Spot |
|--------|--------|------------|
| Liquidity | 25% | $10K-$100K |
| Volume | 20% | High V/L ratio |
| Momentum | 25% | +20-50% (5m/1h) |
| Age | 15% | 5-30 minutes |
| Buy Pressure | 15% | 60%+ buy ratio |

Tokens score 0-100. Agent mode executes above threshold (default 80).

## Options

```bash
--min-liq <usd>          Minimum liquidity (default: 5000)
--max-liq <usd>          Maximum liquidity (default: 100000)
--max-age <minutes>      Maximum token age (default: 30)
--min-volume <usd>       Minimum 1h volume (default: 1000)
--min-score <score>      Display threshold (default: 50)
--agent-mode             Enable autonomous execution
--agent-score <score>    Auto-buy threshold (default: 80)
--agent-amount <sol>     Amount per trade (default: 0.1)
--auto-refresh <sec>     Scan interval (0 = manual)
```

## Project Structure
```
src/
  ├── backtest/          Historical replay engine
  ├── cli/               Interactive commands
  ├── executor/          Trade execution
  ├── market/            DexScreener integration
  ├── risk/              Filters & circuit breakers
  └── strategy/          Trading strategies
```

## Risk Engine
Six-layer filter system:
1. Max order size vs liquidity
2. Minimum liquidity threshold
3. Circuit breaker (price volatility)
4. Token blacklist
5. Manual approval for large trades
6. Rate limiting (wallet/RPC)

## Ethics
- MEV-protected RPCs only (Helius Shield, QuickNode, Jito)
- No front-running or sandwich attacks
- Research and education focused
- Operator accountability via audit logs
- Risk acknowledgment required on first use
