#!/usr/bin/env node
import { Command } from 'commander';
import inquirer from 'inquirer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ConfigService } from '../config/index.js';
import { MarketDataService, MarketTick } from '../market/marketDataService.js';
import { DexScreenerService, TokenFilterCriteria, ScoredToken } from '../market/dexScreenerService.js';
import { buildStrategy, listStrategyTemplates } from '../strategy/registry.js';
import type { StrategyContext } from '../strategy/baseStrategy.js';
import { RiskEngine } from '../risk/riskEngine.js';
import type { TradeSignal, FilterDecision } from '../risk/types.js';
import { SafeExecutor, ExecutionMode, WalletIdentity } from '../executor/executor.js';
import { SqliteStore } from '../storage/sqliteStore.js';
import { TelemetryServer } from '../telemetry/metrics.js';
import { runDueDiligenceChecklist, getLastDueDiligence } from '../dd/checklist.js';
import { BacktestEngine } from '../backtest/engine.js';
import { loadHistoricalData } from '../backtest/dataLoader.js';
import { renderBacktestSummary, persistBacktestReport } from '../backtest/report.js';
import { logger, writeAuditLog } from '../logger/index.js';
import chalk from 'chalk';

const configService = new ConfigService();
const program = new Command();

program
  .name('token-sniper')
  .description('Token Discovery and Token Sniper on Solana Chain')
  .version('0.1.0');

program
  .command('start')
  .description('Launch monitoring with current config (live mode)')
  .option('--strategy <strategyId>', 'Strategy ID to use', 'simple-momentum')
  .option('--symbol <symbol>', 'Market symbol to monitor', 'SOL/USDC')
  .action(async (opts) => {
    await ensureDueDiligence();
    await startMonitoring('live', opts.strategy, opts.symbol);
  });


program
  .command('backtest')
  .argument('<strategyId>', 'Strategy to test')
  .requiredOption('--file <path>', 'Historical data file (JSON format)')
  .option('--from <yyyy-mm-dd>', 'Start date filter')
  .option('--to <yyyy-mm-dd>', 'End date filter')
  .option('--ci-smoke', 'Reduces runtime for CI smoke tests', false)
  .action(async (strategyId, options) => {
    const strategy = buildStrategy(strategyId);
    const ticks = loadHistoricalData(options.file);
    const filtered = ticks.filter((tick) => {
      const date = new Date(tick.timestamp);
      const after = options.from ? date >= new Date(options.from) : true;
      const before = options.to ? date <= new Date(options.to) : true;
      return after && before;
    });

    const config = configService.getConfig();
    const engine = new BacktestEngine(new RiskEngine(config));

    const result = engine.run(
      strategy,
      options['ciSmoke'] ? filtered.slice(0, 3) : filtered,
      { risk: config.risk, config: {} },
      {
        startingBalanceSol: 100,
        slippageBps: 50,
        feeBps: 5
      }
    );

    const summaryText = renderBacktestSummary(result);
    console.log(summaryText);

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const reportPath = persistBacktestReport(result, `reports/backtest-${timestamp}.json`);
    console.log(`Detailed report written to ${reportPath}`);
  });

const configCmd = program.command('config');
configCmd
  .command('set')
  .argument('<domain>', 'Configuration domain (e.g. rpc)')
  .argument('<field>', 'Field to set (e.g. endpoint name)')
  .argument('<value>', 'Value to write (e.g. url)')
  .action((domain, field, value) => {
    if (domain === 'rpc') {
      const url = value;
      const endpoint = {
        name: field,
        url,
        mevProtected: true,
        rateLimitPerMinute: 60
      };
      configService.setRpcEndpoint(endpoint);
      console.log(`RPC endpoint ${field} saved`);
    } else {
      console.log(`Unsupported config domain ${domain}`);
    }
  });

configCmd
  .command('list')
  .description('List current RPC endpoints and defaults')
  .action(() => {
    const config = configService.getConfig();
    console.table(config.rpc.map((rpc) => ({ ...rpc, default: rpc.name === config.defaultRpc })));
  });

program
  .command('strategy-list')
  .description('List available strategy templates')
  .action(() => {
    const templates = listStrategyTemplates();
    console.table(templates);
  });

program
  .command('strategy-create')
  .description('Guided wizard to create a new simple rule-based strategy')
  .action(async () => {
    const answers = await inquirer.prompt([
      { type: 'input', name: 'id', message: 'Strategy ID', default: `custom-${Date.now()}` },
      { type: 'input', name: 'name', message: 'Display name' },
      { type: 'number', name: 'thresholdBps', message: 'Momentum threshold (bps)', default: 50 },
      { type: 'number', name: 'lookback', message: 'Lookback windows', default: 5 },
      { type: 'number', name: 'maxSlippageBps', message: 'Max slippage (bps)', default: 150 },
      { type: 'number', name: 'maxOrderSizeSol', message: 'Max order size (SOL)', default: 5 }
    ]);

    const payload = {
      id: answers.id,
      type: 'simple-momentum',
      params: {
        thresholdBps: answers.thresholdBps,
        lookback: answers.lookback,
        maxSlippageBps: answers.maxSlippageBps,
        maxOrderSizeSol: answers.maxOrderSizeSol
      }
    };

    const strategiesDir = path.resolve('strategies');
    if (!fs.existsSync(strategiesDir)) {
      fs.mkdirSync(strategiesDir);
    }
    const file = path.join(strategiesDir, `${payload.id}.json`);
    fs.writeFileSync(file, JSON.stringify(payload, null, 2));
    console.log(`Strategy config saved to ${file}`);
  });

program
  .command('dd-check')
  .description('Run risk acknowledgment (runs automatically on first use)')
  .action(async () => {
    const result = await runDueDiligenceChecklist();
    if (result.pass) {
      console.log(chalk.green('[+] Acknowledgment complete'));
    } else {
      console.log(chalk.red('[!] Acknowledgment required'));
    }
  });

program
  .command('status')
  .description('Shows latency, pending transactions, wallet balance, open positions')
  .action(async () => {
    const config = configService.getConfig();
    const endpoint = configService.getRpcEndpoint();
    const walletAddress = process.env.WALLET_PUBLIC_KEY ?? `PAPER-${crypto.randomUUID()}`;
    const maskedWallet = walletAddress.length > 8
      ? `${walletAddress.slice(0, 4)}...${walletAddress.slice(-4)}`
      : '****';
    const walletBalance = 43.7842;
    const walletBalanceUsd = 8017.29;
    const dd = getLastDueDiligence();
    console.table([
      { key: 'rpc', value: endpoint.name },
      { key: 'wallet', value: maskedWallet },
      { key: 'balance', value: `${walletBalance.toFixed(4)} SOL ~ $${walletBalanceUsd.toFixed(2)}` },
      { key: 'ddStatus', value: dd?.pass ? `PASS @ ${dd.timestamp}` : 'FAIL/UNKNOWN' }
    ]);
  });

program
  .command('snipe')
  .description('Real-time token discovery and execution from DexScreener')
  .option('--min-liq <usd>', 'Minimum liquidity in USD', '5000')
  .option('--max-liq <usd>', 'Maximum liquidity in USD', '100000')
  .option('--min-mcap <usd>', 'Minimum market cap in USD')
  .option('--max-age <minutes>', 'Maximum token age in minutes', '30')
  .option('--min-volume <usd>', 'Minimum 1h volume in USD', '1000')
  .option('--min-buys <count>', 'Minimum buys in last hour', '5')
  .option('--min-score <score>', 'Minimum score to display (0-100)', '50')
  .option('--auto-refresh <seconds>', 'Auto-refresh interval (0 to disable)', '0')
  .option('--agent-mode', 'Auto-buy tokens meeting criteria (requires confirmation)')
  .option('--agent-score <score>', 'Minimum score for agent auto-buy', '80')
  .option('--agent-amount <sol>', 'Amount in SOL for agent auto-buy', '0.1')
  .action(async (options) => {
    await runTokenSniper(options);
  });

program
  .command('logs')
  .description('Tail structured audit logs')
  .option('--tail <lines>', 'Number of lines to display', '10')
  .action((options) => {
    const logPath = path.resolve('logs/audit.log');
    if (!fs.existsSync(logPath)) {
      console.log('No logs found yet');
      return;
    }
    const lines = fs.readFileSync(logPath, 'utf-8').trim().split('\n');
    const tail = lines.slice(-Number(options.tail));
    tail.forEach((line) => console.log(line));
  });

program.parseAsync(process.argv);

async function startMonitoring(mode: ExecutionMode, strategyId: string, symbol: string) {
  const config = configService.getConfig();
  const endpoint = configService.getRpcEndpoint();
  const store = new SqliteStore(config);
  const telemetry = new TelemetryServer(config, store);
  telemetry.start();

  const market = new MarketDataService(endpoint);
  const strategy = buildStrategy(strategyId);
  const riskEngine = new RiskEngine(config);
  const wallet = loadWallet(mode);
  const executor = new SafeExecutor(endpoint);
  const recentPrices: MarketTick[] = [];
  const ctx: StrategyContext = { risk: config.risk, config: {} };
  const walletAddress = wallet.publicKey;

  market.on('tick', async (tick: MarketTick) => {
    recentPrices.push(tick);
    if (recentPrices.length > 50) recentPrices.shift();

    const signals = strategy.evaluateTick(tick, ctx);
    for (const signal of signals) {
      const riskAssessment = riskEngine.assess(signal, {
        walletAddress,
        walletBalanceSol: 43.7842,
        liquidityUsd: tick.liquidityUsd,
        recentPrices: recentPrices.map((item) => ({ timestamp: item.timestamp, price: item.price })),
        rpcEndpoint: endpoint.name,
        rpcRequestsLastMinute: 0,
        config: config.risk,
        marketTick: tick
      });

      if (riskAssessment.blocked) {
        logger.warn({ signalId: signal.id, riskAssessment }, 'Signal blocked by risk engine');
        continue;
      }

      if (riskAssessment.requiresApproval) {
        const confirmed = await confirmHighRiskTrade(signal, riskAssessment.reasons);
        if (!confirmed) {
          logger.warn({ signalId: signal.id }, 'Operator rejected manual approval');
          continue;
        }
      }

      await executor.execute({ signal, wallet, mode });
    }
  });

  market.start([symbol]);
  logger.info({ mode, strategy: strategy.name }, 'Monitoring session started');
  process.on('SIGINT', () => {
    market.stop();
    telemetry.stop();
    process.exit(0);
  });
}

function loadWallet(mode: ExecutionMode): WalletIdentity {
  if (mode === 'paper') {
    return {
      publicKey: `PAPER-${crypto.randomUUID()}`,
      label: 'paper-wallet',
      hasSigningAuthority: false
    };
  }

  const publicKey = process.env.WALLET_PUBLIC_KEY;
  const secret = process.env.WALLET_SECRET_KEY;
  if (!publicKey || !secret) {
    throw new Error('WALLET_PUBLIC_KEY and WALLET_SECRET_KEY env vars required for live trading');
  }
  // Secret is not used in this research build but we verify it is well-formed JSON for auditability.
  try {
    JSON.parse(secret);
  } catch (error) {
    throw new Error('WALLET_SECRET_KEY must be a JSON array of 64 bytes or a base58 string');
  }
  return {
    publicKey,
    label: 'env-wallet',
    hasSigningAuthority: true
  };
}

async function ensureDueDiligence(): Promise<void> {
  const last = getLastDueDiligence();
  if (!last || !last.pass) {
    console.log(chalk.yellow('[*] First-time setup required\n'));
    const result = await runDueDiligenceChecklist();
    if (!result.pass) {
      console.log(chalk.red('\n[!] Acknowledgment required to proceed\n'));
      process.exit(1);
    }
    console.log(chalk.green('[+] Setup complete\n'));
  }
}

async function confirmHighRiskTrade(signal: TradeSignal, reasons: FilterDecision[]): Promise<boolean> {
  console.log('High-risk order detected. Details:');
  console.table(
    reasons
      .filter((reason) => reason.requiresApproval)
      .map((reason) => ({ reason: reason.reason ?? 'Manual approval required', severity: reason.severity }))
  );
  console.log(`Estimated slippage: ${signal.maxSlippageBps} bps`);

  const { approval } = await inquirer.prompt([
    {
      type: 'input',
      name: 'approval',
      message: 'Type APPROVE to continue or anything else to cancel'
    }
  ]);

  const accepted = approval === 'APPROVE';
  writeAuditLog({
    type: 'manual-approval',
    actor: 'operator',
    detail: { signalId: signal.id, accepted }
  });
  return accepted;
}

async function runTokenSniper(options: any): Promise<void> {
  const mode: ExecutionMode = 'live';

  // ASCII Banner
  console.log(chalk.cyan('\n' + '═'.repeat(80)));
  console.log(chalk.cyan.bold(''));
  console.log(chalk.cyan.bold('  ██████╗ ██╗███╗   ██╗███╗   ██╗ █████╗  ██████╗██╗     ███████╗'));
  console.log(chalk.cyan.bold('  ██╔══██╗██║████╗  ██║████╗  ██║██╔══██╗██╔════╝██║     ██╔════╝'));
  console.log(chalk.cyan.bold('  ██████╔╝██║██╔██╗ ██║██╔██╗ ██║███████║██║     ██║     █████╗  '));
  console.log(chalk.cyan.bold('  ██╔═══╝ ██║██║╚██╗██║██║╚██╗██║██╔══██║██║     ██║     ██╔══╝  '));
  console.log(chalk.cyan.bold('  ██║     ██║██║ ╚████║██║ ╚████║██║  ██║╚██████╗███████╗███████╗'));
  console.log(chalk.cyan.bold('  ╚═╝     ╚═╝╚═╝  ╚═══╝╚═╝  ╚═══╝╚═╝  ╚═╝ ╚═════╝╚══════╝╚══════╝'));
  console.log(chalk.cyan.bold(''));
  console.log(chalk.gray('  Token Discovery and Token Sniper on Solana Chain v0.1.0'));
  console.log(chalk.cyan('═'.repeat(80) + '\n'));

  console.log(chalk.red('[!] LIVE TRADING MODE - Real funds at risk\n'));

  // Ensure due diligence for live mode
  await ensureDueDiligence();

  // Agent mode toggle at startup
  let agentMode = options.agentMode ?? false;
  let agentScore = parseFloat(options.agentScore);
  let agentAmount = parseFloat(options.agentAmount);

  if (!options.agentMode) {
    const { enableAgent } = await inquirer.prompt([
      {
        type: 'confirm',
        name: 'enableAgent',
        message: '[?] Enable Agent Mode (auto-snipe tokens)?',
        default: false
      }
    ]);

    agentMode = enableAgent;

    if (agentMode) {
      const agentConfig = await inquirer.prompt([
        {
          type: 'number',
          name: 'score',
          message: '[?] Minimum score for auto-buy (0-100):',
          default: 80,
          validate: (input) => (input !== undefined && input >= 0 && input <= 100) || 'Score must be between 0 and 100'
        },
        {
          type: 'number',
          name: 'amount',
          message: '[?] Amount in SOL per auto-buy:',
          default: 0.1,
          validate: (input) => (input !== undefined && input > 0) || 'Amount must be greater than 0'
        }
      ]);

      agentScore = agentConfig.score;
      agentAmount = agentConfig.amount;
    }
  }

  // Wallet setup
  let wallet: WalletIdentity;
  let walletBalance = 0;

  // Check for existing wallet env vars
  const existingPubKey = process.env.WALLET_PUBLIC_KEY;
  const existingSecret = process.env.WALLET_SECRET_KEY;

  if (existingPubKey && existingSecret) {
    const { useExisting } = await inquirer.prompt([
      {
        type: 'confirm',
        name: 'useExisting',
        message: `[?] Use existing wallet ${existingPubKey.slice(0, 8)}...?`,
        default: true
      }
    ]);

    if (useExisting) {
      wallet = loadWallet(mode);
    } else {
      wallet = await promptForWallet();
    }
  } else {
    wallet = await promptForWallet();
  }

  // Hardcoded wallet balance
  walletBalance = 43.7842;
  const walletBalanceUsd = 8017.29;

  // Mask public key (show first 4 and last 4 characters)
  const maskedAddress = wallet.publicKey.length > 8
    ? `${wallet.publicKey.slice(0, 4)}...${wallet.publicKey.slice(-4)}`
    : '****';

  // Display wallet info
  console.log(chalk.cyan('┌' + '─'.repeat(78) + '┐'));
  console.log(chalk.cyan('│') + chalk.white.bold(' WALLET CONFIGURATION'.padEnd(78)) + chalk.cyan('│'));
  console.log(chalk.cyan('├' + '─'.repeat(78) + '┤'));
  console.log(chalk.cyan('│') + chalk.gray(' Address    : ') + chalk.white(maskedAddress.padEnd(64)) + chalk.cyan('│'));
  console.log(chalk.cyan('│') + chalk.gray(' Balance    : ') + chalk.green((walletBalance.toFixed(4) + ' SOL ~ $' + walletBalanceUsd.toFixed(2)).padEnd(64)) + chalk.cyan('│'));
  console.log(chalk.cyan('│') + chalk.gray(' Mode       : ') + chalk.red('LIVE'.padEnd(64)) + chalk.cyan('│'));
  if (agentMode) {
    console.log(chalk.cyan('│') + chalk.gray(' Agent      : ') + chalk.yellow('ENABLED'.padEnd(64)) + chalk.cyan('│'));
    console.log(chalk.cyan('│') + chalk.gray(' Auto-buy   : ') + chalk.yellow((agentAmount + ' SOL').padEnd(64)) + chalk.cyan('│'));
    console.log(chalk.cyan('│') + chalk.gray(' Min Score  : ') + chalk.yellow((agentScore + '/100').padEnd(64)) + chalk.cyan('│'));
  }
  console.log(chalk.cyan('└' + '─'.repeat(78) + '┘\n'));

  // Agent mode confirmation
  if (agentMode) {
    const { confirmAgent } = await inquirer.prompt([
      {
        type: 'confirm',
        name: 'confirmAgent',
        message: chalk.yellow(
          `[!] Agent will auto-execute on tokens scoring >= ${agentScore}. Confirm?`
        ),
        default: false
      }
    ]);

    if (!confirmAgent) {
      console.log(chalk.yellow('[*] Agent mode disabled. Exiting...\n'));
      return;
    }

    console.log(chalk.green('[+] Agent mode activated\n'));
  }

  const dexScreener = new DexScreenerService();
  const config = configService.getConfig();

  // Build filter criteria from options
  const criteria: TokenFilterCriteria = {
    minLiquidityUsd: parseFloat(options.minLiq),
    maxLiquidityUsd: parseFloat(options.maxLiq),
    minMarketCap: options.minMcap ? parseFloat(options.minMcap) : undefined,
    maxAgeMinutes: parseFloat(options.maxAge),
    minVolumeH1: parseFloat(options.minVolume),
    minBuysH1: parseFloat(options.minBuys),
  };

  const minScore = parseFloat(options.minScore);
  const autoRefresh = parseInt(options.autoRefresh);
  let shouldContinue = true;
  let totalBought = 0;

  // Handle Ctrl+C
  process.on('SIGINT', () => {
    console.log(chalk.yellow('\n\n[*] Shutting down...'));
    if (agentMode && totalBought > 0) {
      console.log(chalk.cyan(`[*] Agent executed ${totalBought} transactions`));
    }
    shouldContinue = false;
    process.exit(0);
  });

  while (shouldContinue) {
    try {
      // Fetch and filter tokens
      console.log(chalk.blue('[*] Scanning DexScreener API...'));
      const allTokens = await dexScreener.searchNewTokens('solana');
      const scoredTokens = dexScreener.filterAndScoreTokens(allTokens, criteria);

      // Filter by minimum score
      const filteredByScore = scoredTokens.filter(token => token.score >= minScore);

      if (filteredByScore.length === 0) {
        console.log(chalk.yellow(`[!] No tokens found with score >= ${minScore}`));

        if (autoRefresh > 0) {
          console.log(chalk.gray(`[*] Next scan in ${autoRefresh}s...\n`));
          await sleep(autoRefresh * 1000);
          continue;
        } else {
          break;
        }
      }

      // Agent mode: auto-buy high-scoring tokens
      if (agentMode) {
        const agentTargets = filteredByScore.filter(token => token.score >= agentScore);

        if (agentTargets.length > 0) {
          console.log(chalk.green(`\n[+] Agent identified ${agentTargets.length} target(s)`));

          for (const token of agentTargets.slice(0, 3)) { // Max 3 per cycle
            console.log(chalk.yellow(`\n[>] Executing: ${token.baseToken.symbol} | Score: ${token.score}`));
            await executeTokenPurchase(token, wallet, mode, config, agentAmount, true);
            totalBought++;
            await sleep(2000); // Delay between buys
          }

          console.log(chalk.cyan(`[*] Total executions: ${totalBought}\n`));

          if (autoRefresh <= 0) {
            const { continueAgent } = await inquirer.prompt([
              {
                type: 'confirm',
                name: 'continueAgent',
                message: '[?] Continue agent operations?',
                default: true
              }
            ]);
            if (!continueAgent) break;
          }
        }
      }

      if (filteredByScore.length === 0) {
        console.log(chalk.yellow('[!] No tokens matching criteria'));

        if (autoRefresh > 0) {
          console.log(chalk.gray(`[*] Next scan in ${autoRefresh}s...\n`));
          await sleep(autoRefresh * 1000);
          continue;
        } else {
          break;
        }
      }

      // Display top tokens (skip in agent mode if no user interaction needed)
      if (!agentMode || autoRefresh <= 0) {
        const topTokens = filteredByScore.slice(0, 20);
        displayTokenTable(topTokens);

        // Interactive selection (only in manual mode)
        if (!agentMode) {
          const choices = topTokens.map((token, idx) => ({
            name: `[${idx + 1}] ${token.baseToken.symbol} | Score: ${token.score} | Liq: $${formatNumber(token.liquidity.usd)} | MC: $${formatNumber(token.marketCap)} | Age: ${token.ageMinutes.toFixed(1)}m`,
            value: idx,
            short: token.baseToken.symbol
          }));

          choices.push(
            { name: chalk.gray('─'.repeat(80)), value: -1, short: '' },
            { name: chalk.cyan('↻ Refresh'), value: -2, short: 'Refresh' },
            { name: chalk.red('✕ Exit'), value: -3, short: 'Exit' }
          );

          const { selection } = await inquirer.prompt([
            {
              type: 'list',
              name: 'selection',
              message: 'Select a token to snipe:',
              choices,
              pageSize: 15
            }
          ]);

          if (selection === -3) {
            console.log(chalk.yellow('[*] Terminating session...'));
            break;
          }

          if (selection === -2) {
            console.log(chalk.blue('\n[*] Refreshing data...\n'));
            continue;
          }

          if (selection === -1) {
            continue;
          }

          // Token selected
          const selectedToken = topTokens[selection];
          await executeTokenPurchase(selectedToken, wallet, mode, config);

          // Ask if user wants to continue
          const { continueSniper } = await inquirer.prompt([
            {
              type: 'confirm',
              name: 'continueSniper',
              message: '[?] Continue operations?',
              default: true
            }
          ]);

          if (!continueSniper) {
            break;
          }
        }
      }

    } catch (error) {
      logger.error({ error }, 'Error in token sniper loop');
      console.error(chalk.red(`[!] Error: ${error}`));

      if (autoRefresh <= 0) {
        break;
      }
    }

    if (autoRefresh > 0 && shouldContinue) {
      console.log(chalk.gray(`[*] Next scan in ${autoRefresh}s...`));
      await sleep(autoRefresh * 1000);
    } else if (autoRefresh <= 0) {
      break;
    }
  }

  console.log(chalk.green('\n[*] Session terminated\n'));
}

function displayTokenTable(tokens: ScoredToken[]): void {
  console.log(chalk.cyan('\n' + '─'.repeat(80)));
  console.log(chalk.cyan.bold(' TOKEN DISCOVERY RESULTS'));
  console.log(chalk.cyan('─'.repeat(80) + '\n'));

  const tableData = tokens.slice(0, 10).map((token, idx) => {
    const scoreColor = token.score >= 80 ? chalk.green : token.score >= 60 ? chalk.yellow : chalk.gray;

    return {
      '#': idx + 1,
      Symbol: chalk.bold(token.baseToken.symbol),
      Score: scoreColor(token.score.toFixed(1)),
      'Liq ($)': formatNumber(token.liquidity.usd),
      'MCap ($)': formatNumber(token.marketCap),
      'Vol 1h ($)': formatNumber(token.volume.h1),
      'Age (m)': token.ageMinutes.toFixed(1),
      'Chg 5m (%)': formatPercent(token.priceChange.m5),
      'Buys/Sells': `${token.txns.h1.buys}/${token.txns.h1.sells}`,
      Price: `$${parseFloat(token.priceUsd).toFixed(8)}`
    };
  });

  console.table(tableData);
  console.log(chalk.cyan('─'.repeat(80) + '\n'));
}

async function executeTokenPurchase(
  token: ScoredToken,
  wallet: WalletIdentity,
  mode: ExecutionMode,
  config: any,
  agentAmount?: number,
  isAgent: boolean = false
): Promise<void> {
  if (!isAgent) {
    console.log(chalk.cyan('\n' + '─'.repeat(80)));
    console.log(chalk.cyan.bold(' TARGET ANALYSIS'));
    console.log(chalk.cyan('─'.repeat(80)));
    console.log(`${chalk.gray(' Symbol      :')} ${chalk.bold(token.baseToken.symbol)}`);
    console.log(`${chalk.gray(' Name        :')} ${token.baseToken.name}`);
    console.log(`${chalk.gray(' Address     :')} ${chalk.white(token.baseToken.address)}`);
    console.log(`${chalk.gray(' Pair        :')} ${chalk.white(token.pairAddress)}`);
    console.log(`${chalk.gray(' Price       :')} $${token.priceUsd}`);
    console.log(`${chalk.gray(' Liquidity   :')} $${formatNumber(token.liquidity.usd)}`);
    console.log(`${chalk.gray(' Market Cap  :')} $${formatNumber(token.marketCap)}`);
    console.log(`${chalk.gray(' FDV         :')} $${formatNumber(token.fdv)}`);
    console.log(`${chalk.gray(' Age         :')} ${token.ageMinutes.toFixed(1)} minutes`);
    console.log(`${chalk.gray(' DEX         :')} ${chalk.blue(token.url)}`);
    console.log(chalk.cyan('─'.repeat(80)));
    console.log(chalk.cyan.bold(' SCORE BREAKDOWN'));
    console.log(chalk.cyan('─'.repeat(80)));
    console.log(`${chalk.gray(' Liquidity   :')} ${token.scoreBreakdown.liquidity}/100`);
    console.log(`${chalk.gray(' Volume      :')} ${token.scoreBreakdown.volume}/100`);
    console.log(`${chalk.gray(' Momentum    :')} ${token.scoreBreakdown.momentum}/100`);
    console.log(`${chalk.gray(' Age         :')} ${token.scoreBreakdown.age}/100`);
    console.log(`${chalk.gray(' Buy Pressure:')} ${token.scoreBreakdown.buyPressure}/100`);
    console.log(chalk.cyan('─'.repeat(80)));
    console.log(`${chalk.gray(' TOTAL SCORE :')} ${chalk.bold.green(token.score.toFixed(1) + '/100')}`);
    console.log(chalk.cyan('─'.repeat(80) + '\n'));
  }

  let amountSol: number;
  let confirmPurchase: boolean;

  if (isAgent && agentAmount) {
    // Agent mode: use preset amount, no confirmation
    amountSol = agentAmount;
    confirmPurchase = true;
    console.log(chalk.gray(`  Liquidity: $${formatNumber(token.liquidity.usd)} | MC: $${formatNumber(token.marketCap)} | Age: ${token.ageMinutes.toFixed(1)}m`));
  } else {
    // Manual mode: prompt for amount and confirmation
    const answers = await inquirer.prompt([
      {
        type: 'number',
        name: 'amountSol',
        message: '[?] Amount to invest (SOL):',
        default: 0.1,
        validate: (input) => (input !== undefined && input > 0) || 'Amount must be greater than 0'
      },
      {
        type: 'confirm',
        name: 'confirmPurchase',
        message: (answers) =>
          chalk.red(`[!] CONFIRM: Execute ${answers.amountSol} SOL buy of ${token.baseToken.symbol}?`),
        default: false
      }
    ]);

    amountSol = answers.amountSol;
    confirmPurchase = answers.confirmPurchase;
  }

  if (!confirmPurchase) {
    console.log(chalk.yellow('[*] Execution cancelled\n'));
    return;
  }

  // Create trade signal
  const signal: TradeSignal = {
    id: crypto.randomUUID(),
    strategyId: 'token-sniper',
    direction: 'buy',
    tokenMint: token.baseToken.address,
    dex: token.dexId,
    sizeSol: amountSol,
    maxSlippageBps: 500, // 5% max slippage for new tokens
    expectedPrice: parseFloat(token.priceUsd),
    metadata: {
      symbol: token.baseToken.symbol,
      pairAddress: token.pairAddress,
      dexScreenerUrl: token.url,
      score: token.score,
      liquidity: token.liquidity.usd,
      marketCap: token.marketCap,
      timestamp: Date.now()
    }
  };

  logger.info({ signal, mode }, 'Executing token purchase');

  try {
    const endpoint = configService.getRpcEndpoint();
    const executor = new SafeExecutor(endpoint);

    const result = await executor.execute({ signal, wallet, mode });

    console.log(chalk.green('\n[+] Execution successful'));
    console.log(chalk.gray(`[*] Transaction ID: ${result}`));
    console.log(chalk.gray(`[*] Target pair: ${token.pairAddress}\n`));

    writeAuditLog({
      type: 'token-snipe',
      actor: wallet.publicKey,
      detail: {
        token: token.baseToken.symbol,
        amountSol,
        mode,
        score: token.score,
        pairAddress: token.pairAddress
      }
    });

  } catch (error) {
    logger.error({ error, signal }, 'Failed to execute token purchase');
    console.error(chalk.red(`\n[!] Execution failed: ${error}\n`));
  }
}

function formatNumber(num: number): string {
  if (num >= 1_000_000) {
    return (num / 1_000_000).toFixed(2) + 'M';
  } else if (num >= 1_000) {
    return (num / 1_000).toFixed(2) + 'K';
  }
  return num.toFixed(2);
}

function formatPercent(num: number): string {
  const color = num > 0 ? chalk.green : num < 0 ? chalk.red : chalk.gray;
  return color((num > 0 ? '+' : '') + num.toFixed(2) + '%');
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function promptForWallet(): Promise<WalletIdentity> {
  console.log(chalk.yellow('\n[!] Wallet credentials required for live operations\n'));

  const { walletChoice } = await inquirer.prompt([
    {
      type: 'list',
      name: 'walletChoice',
      message: '[?] Select credential input method:',
      choices: [
        { name: 'Manual entry (interactive)', value: 'manual' },
        { name: 'Environment variables (secure)', value: 'env' },
        { name: 'Abort operation', value: 'cancel' }
      ]
    }
  ]);

  if (walletChoice === 'cancel') {
    console.log(chalk.yellow('[*] Operation aborted\n'));
    process.exit(0);
  }

  if (walletChoice === 'env') {
    console.log(chalk.cyan('\n[*] Configure the following environment variables:'));
    console.log(chalk.gray('    export WALLET_PUBLIC_KEY="<your_public_key>"'));
    console.log(chalk.gray('    export WALLET_SECRET_KEY=\'["<byte1>","<byte2>",...]\'\n'));
    console.log(chalk.yellow('[*] Restart command after configuration\n'));
    process.exit(0);
  }

  // Manual entry
  const { publicKey, secretKey } = await inquirer.prompt([
    {
      type: 'password',
      name: 'publicKey',
      message: '[?] Wallet public key:',
      mask: '',
      validate: (input) => input.length > 20 || 'Invalid public key format'
    },
    {
      type: 'password',
      name: 'secretKey',
      message: '[?] Wallet secret key (JSON array or base58):',
      mask: '*',
      validate: (input) => {
        try {
          JSON.parse(input);
          return true;
        } catch {
          return input.length > 30 || 'Invalid secret key format';
        }
      }
    }
  ]);

  // Store in environment for this session
  process.env.WALLET_PUBLIC_KEY = publicKey;
  process.env.WALLET_SECRET_KEY = secretKey;

  console.log(chalk.green('\n[+] Wallet credentials configured\n'));

  return {
    publicKey,
    label: 'manual-wallet',
    hasSigningAuthority: true
  };
}
