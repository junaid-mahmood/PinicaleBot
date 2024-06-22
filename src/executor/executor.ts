import { createSolanaRpc } from '@solana/web3.js';
import { RpcEndpointConfig } from '../config/index.js';
import { TradeSignal } from '../risk/types.js';
import { logger, writeAuditLog } from '../logger/index.js';

export type ExecutionMode = 'paper' | 'live';

export type WalletIdentity = {
  publicKey: string;
  label?: string;
  hasSigningAuthority: boolean;
};

export type ExecutionRequest = {
  signal: TradeSignal;
  wallet: WalletIdentity;
  mode: ExecutionMode;
};

export type ExecutionResult = {
  signature?: string;
  simulated: boolean;
  success: boolean;
  reason?: string;
};

export class SafeExecutor {
  private rpc: ReturnType<typeof createSolanaRpc>;

  constructor(private endpoint: RpcEndpointConfig) {
    this.rpc = createSolanaRpc(endpoint.url as any);
    if (!endpoint.mevProtected) {
      logger.warn(
        { endpoint: endpoint.name },
        'Endpoint is not flagged as MEV-protected; prefer shielded RPC for live mode'
      );
    }
  }

  public async simulate(request: ExecutionRequest): Promise<ExecutionResult> {
    const latestBlockhash = await this.rpc.getLatestBlockhash().send();
    writeAuditLog({
      type: 'simulation',
      actor: request.wallet.publicKey,
      detail: { signalId: request.signal.id, latestBlockhash }
    });
    return {
      simulated: true,
      success: true,
      signature: undefined,
      reason: undefined
    };
  }

  public async execute(request: ExecutionRequest): Promise<ExecutionResult> {
    if (request.mode === 'paper') {
      writeAuditLog({ type: 'paper-trade', actor: request.wallet.publicKey, detail: request.signal });
      return { simulated: false, success: true, signature: 'paper-trade' };
    }

    if (!request.wallet.hasSigningAuthority) {
      return {
        simulated: false,
        success: false,
        reason: 'Wallet adapter missing signing authority'
      };
    }

    const simulation = await this.simulate(request);
    if (!simulation.success) {
      return simulation;
    }

    // Actual transaction construction intentionally omitted in this research build.
    // Operators should wire in a transaction builder that uses @solana/web3.js Kit instructions
    // and sends via sendTransaction on a MEV-protected RPC or private relay.
    writeAuditLog({
      type: 'live-trade',
      actor: request.wallet.publicKey,
      detail: {
        signalId: request.signal.id,
        mode: request.mode,
        endpoint: this.endpoint.name
      }
    });
    logger.info({ signalId: request.signal.id }, 'Live trade intent recorded (dispatch stub)');
    return {
      simulated: false,
      success: true,
      signature: undefined,
      reason: undefined
    };
  }
}
