import { type Destination, SOL_DECIMALS, SOL_MINT, rawToDecimal } from "@/lib/payrun";

const DEFAULT_API_BASE = "https://devnet.multihopper.com/api/v1";
const API_BASE = (process.env.MH_API_BASE || DEFAULT_API_BASE).replace(/\/$/, "");
const API_KEY = process.env.MH_API_KEY;

export const demoMode = !API_KEY;

export class MhError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
  ) {
    super(message);
  }
}

export type PreparedTxs = {
  keeperFundingTx: string | null;
  routeInitTxs: Array<{ base64: string } | string> | null;
  orchestratorInitTx: string | null;
  sessionInitTxs: Array<{ base64: string } | string> | null;
  dispersionInitTxs?: Array<{ base64: string } | string> | null;
  resume?: Record<string, unknown>;
};

export type TransferRecord = {
  id: number;
  externalId?: string | null;
  supportBundleId?: string;
  status: string;
  phase?: string;
  amountRaw: string;
  amountTokens: string;
  tokenMint: string;
  tokenSymbol?: string | null;
  tokenDecimals: number;
  sourceOwner: string;
  recipientReceivesRaw: string;
  destinations: Array<Destination & { status: string; payoutSignature?: string | null }> | null;
  hops: number;
  arrivalSeconds: number;
  percentFeeBps?: number;
  totalFlatFeeLamports?: number;
  expiresAt?: string;
  isTest?: boolean;
  progress?: { hopsCompleted: number; hopsTotal: number };
  lastError?: string | null;
};

export type CreateTransferInput = {
  sourceOwner: string;
  destinations: Destination[];
  totalRaw: bigint;
  hops: number;
  arrivalSeconds: number;
  externalId: string;
};

type RequestOptions = { method?: "GET" | "POST"; body?: unknown; idempotent?: boolean };

async function request<T>(path: string, { method = "GET", body, idempotent = false }: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {
    "x-api-key": API_KEY ?? "",
    "Content-Type": "application/json",
  };
  if (idempotent) headers["Idempotency-Key"] = crypto.randomUUID();

  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const error = json?.error;
    throw new MhError(res.status, error?.code ?? null, error?.message ?? `MultiHopper returned ${res.status}`);
  }
  return json as T;
}

const demoRuns = new Map<number, { transfer: TransferRecord; confirmedAt: number | null }>();
let demoCounter = 1000;
const DEMO_SETTLE_MS = 6000;

function demoView(id: number): TransferRecord {
  const run = demoRuns.get(id);
  if (!run) throw new MhError(404, "MH_404", "Transfer not found");
  const { transfer, confirmedAt } = run;
  if (confirmedAt === null) return transfer;
  const elapsed = Date.now() - confirmedAt;
  if (elapsed < DEMO_SETTLE_MS) {
    return { ...transfer, status: "processing", phase: "deploying", progress: { hopsCompleted: 0, hopsTotal: transfer.hops } };
  }
  return {
    ...transfer,
    status: "completed",
    phase: "settled",
    progress: { hopsCompleted: transfer.hops, hopsTotal: transfer.hops },
    destinations: transfer.destinations?.map((d) => ({ ...d, status: "paid", payoutSignature: "demo-no-chain" })) ?? null,
  };
}

export const multihopper = {
  async createTransfer(input: CreateTransferInput): Promise<TransferRecord> {
    const amountTokens = rawToDecimal(input.totalRaw, SOL_DECIMALS);
    const fee = (input.totalRaw * 50n) / 10_000n;
    if (demoMode) {
      const id = ++demoCounter;
      const transfer: TransferRecord = {
        id,
        externalId: input.externalId,
        supportBundleId: `DEMO-${id}`,
        status: "quote",
        amountRaw: input.totalRaw.toString(),
        amountTokens,
        tokenMint: SOL_MINT,
        tokenSymbol: "SOL",
        tokenDecimals: SOL_DECIMALS,
        sourceOwner: input.sourceOwner,
        recipientReceivesRaw: (input.totalRaw - fee).toString(),
        destinations: input.destinations.map((d) => ({ ...d, status: "pending", payoutSignature: null })),
        hops: input.hops,
        arrivalSeconds: input.arrivalSeconds,
        percentFeeBps: 50,
        totalFlatFeeLamports: 0,
        expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
        isTest: true,
        progress: { hopsCompleted: 0, hopsTotal: input.hops },
      };
      demoRuns.set(id, { transfer, confirmedAt: null });
      return transfer;
    }

    return request<TransferRecord>("/transfers", {
      method: "POST",
      idempotent: true,
      body: {
        tokenMint: SOL_MINT,
        amountRaw: input.totalRaw.toString(),
        amountTokens,
        tokenDecimals: SOL_DECIMALS,
        tokenSymbol: "SOL",
        sourceOwner: input.sourceOwner,
        destinations: input.destinations,
        hops: input.hops,
        arrivalSeconds: input.arrivalSeconds,
        externalId: input.externalId,
      },
    });
  },

  async prepareTransfer(id: number): Promise<{ transfer: TransferRecord; preparedTxs: PreparedTxs }> {
    if (demoMode) {
      return {
        transfer: demoView(id),
        preparedTxs: {
          keeperFundingTx: null,
          routeInitTxs: [],
          orchestratorInitTx: null,
          sessionInitTxs: [],
          dispersionInitTxs: [],
        },
      };
    }
    return request(`/transfers/${id}/prepare`, { method: "POST", idempotent: true });
  },

  async confirmBroadcast(id: number, body: Record<string, unknown>): Promise<TransferRecord> {
    if (demoMode) {
      const run = demoRuns.get(id);
      if (!run) throw new MhError(404, "MH_404", "Transfer not found");
      if (run.confirmedAt === null) run.confirmedAt = Date.now();
      return demoView(id);
    }
    return request(`/transfers/${id}/confirm-broadcast`, { method: "POST", idempotent: true, body });
  },

  async getTransfer(id: number): Promise<TransferRecord> {
    if (demoMode) return demoView(id);
    const json = await request<{ transfer: TransferRecord } | TransferRecord>(`/transfers/${id}`);
    return "transfer" in json ? json.transfer : json;
  },
};

export function errorResponse(error: unknown) {
  if (error instanceof MhError) {
    return Response.json({ error: { code: error.code, message: error.message } }, { status: error.status });
  }
  console.error(error);
  return Response.json({ error: { code: null, message: "Something went wrong talking to MultiHopper" } }, { status: 500 });
}
