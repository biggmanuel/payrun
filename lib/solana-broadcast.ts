import { Connection, Transaction, VersionedTransaction } from "@solana/web3.js";

export type SolanaProvider = {
  isPhantom?: boolean;
  publicKey?: { toString(): string } | null;
  connect(): Promise<{ publicKey: { toString(): string } }>;
  signAllTransactions<T extends Transaction | VersionedTransaction>(txs: T[]): Promise<T[]>;
};

declare global {
  interface Window {
    phantom?: { solana?: SolanaProvider };
    solana?: SolanaProvider;
  }
}

type TxEntry = { base64: string } | string;

export type PreparedTxs = {
  keeperFundingTx?: string | null;
  routeInitTxs?: TxEntry[] | null;
  orchestratorInitTx?: string | null;
  sessionInitTxs?: TxEntry[] | null;
  dispersionInitTxs?: TxEntry[] | null;
};

export type BroadcastSignatures = {
  keeperFundingSignature?: string;
  routeInitSignatures: string[];
  orchestratorInitSignature?: string;
  sessionInitSignatures: string[];
  dispersionInitSignatures: string[];
};

type Group = "keeperFunding" | "routeInit" | "orchestratorInit" | "sessionInit" | "dispersionInit";
type PendingTx = { group: Group; label: string; legacy: boolean; base64: string };

const SETTLE_MS = 3000;

export function getSolanaProvider(): SolanaProvider | null {
  if (typeof window === "undefined") return null;
  return window.phantom?.solana ?? window.solana ?? null;
}

function entryBase64(entry: TxEntry): string {
  return typeof entry === "string" ? entry : entry.base64;
}

export function listPendingTxs(prepared: PreparedTxs): PendingTx[] {
  const pending: PendingTx[] = [];
  if (prepared.keeperFundingTx) {
    pending.push({ group: "keeperFunding", label: "Keeper funding", legacy: false, base64: prepared.keeperFundingTx });
  }
  (prepared.routeInitTxs ?? []).forEach((entry, i) => {
    pending.push({ group: "routeInit", label: `Route setup ${i + 1}`, legacy: false, base64: entryBase64(entry) });
  });
  if (prepared.orchestratorInitTx) {
    pending.push({ group: "orchestratorInit", label: "Orchestrator setup", legacy: true, base64: prepared.orchestratorInitTx });
  }
  (prepared.sessionInitTxs ?? []).forEach((entry, i) => {
    pending.push({ group: "sessionInit", label: `Step setup ${i + 1}`, legacy: false, base64: entryBase64(entry) });
  });
  (prepared.dispersionInitTxs ?? []).forEach((entry, i) => {
    pending.push({ group: "dispersionInit", label: `Payout setup ${i + 1}`, legacy: false, base64: entryBase64(entry) });
  });
  return pending;
}

function fromBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

function deserialize(tx: PendingTx): Transaction | VersionedTransaction {
  const bytes = fromBase64(tx.base64);
  return tx.legacy ? Transaction.from(bytes) : VersionedTransaction.deserialize(bytes);
}

function serialize(tx: Transaction | VersionedTransaction): Uint8Array {
  return tx instanceof VersionedTransaction ? tx.serialize() : tx.serialize({ requireAllSignatures: false });
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function signAndBroadcast(
  prepared: PreparedTxs,
  provider: SolanaProvider | null,
  connection: Connection,
  hooks: {
    log: (message: string) => void;
    onKeeperFunded: (signature: string) => Promise<void>;
  },
): Promise<BroadcastSignatures> {
  const signatures: BroadcastSignatures = {
    routeInitSignatures: [],
    sessionInitSignatures: [],
    dispersionInitSignatures: [],
  };
  const pending = listPendingTxs(prepared);
  if (pending.length === 0) {
    hooks.log("Nothing left to sign: the route is already on chain");
    return signatures;
  }
  if (!provider) throw new Error("Wallet disconnected before signing");

  hooks.log(`Approve ${pending.length} transactions in your wallet`);
  const signed = await provider.signAllTransactions(pending.map(deserialize));
  const raw = signed.map(serialize);

  for (let i = 0; i < pending.length; i++) {
    const tx = pending[i];
    hooks.log(`Sending ${tx.label}`);
    const signature = await connection.sendRawTransaction(raw[i], { skipPreflight: false });
    await connection.confirmTransaction(signature, "confirmed");
    hooks.log(`${tx.label} confirmed`);

    switch (tx.group) {
      case "keeperFunding":
        signatures.keeperFundingSignature = signature;
        await hooks.onKeeperFunded(signature);
        break;
      case "routeInit":
        signatures.routeInitSignatures.push(signature);
        break;
      case "orchestratorInit":
        signatures.orchestratorInitSignature = signature;
        break;
      case "sessionInit":
        signatures.sessionInitSignatures.push(signature);
        break;
      case "dispersionInit":
        signatures.dispersionInitSignatures.push(signature);
        break;
    }

    if (tx.group === "routeInit" || tx.group === "orchestratorInit") await sleep(SETTLE_MS);
  }

  return signatures;
}

export function toFinalConfirmBody(signatures: BroadcastSignatures): Record<string, unknown> {
  const body: Record<string, unknown> = { routeInitSignatures: signatures.routeInitSignatures };
  if (signatures.keeperFundingSignature) body.keeperFundingSignature = signatures.keeperFundingSignature;
  if (signatures.orchestratorInitSignature) body.orchestratorInitSignature = signatures.orchestratorInitSignature;
  if (signatures.sessionInitSignatures.length) body.sessionInitSignatures = signatures.sessionInitSignatures;
  if (signatures.dispersionInitSignatures.length) body.dispersionInitSignatures = signatures.dispersionInitSignatures;
  return body;
}
