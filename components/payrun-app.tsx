"use client";

import { useEffect, useMemo, useState } from "react";
import { Connection } from "@solana/web3.js";
import type { TransferRecord } from "@/lib/multihopper";
import {
  ARRIVAL_OPTIONS,
  MAX_HOPS,
  MAX_RECIPIENTS,
  MIN_HOPS,
  SOL_DECIMALS,
  parseRecipients,
  rawToDecimal,
  validateRows,
} from "@/lib/payrun";
import {
  type PreparedTxs,
  getSolanaProvider,
  signAndBroadcast,
  toFinalConfirmBody,
} from "@/lib/solana-broadcast";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

const LIVE_STATUSES = new Set(["awaiting_signature", "processing", "active"]);
const SIGNABLE_STATUSES = new Set(["quote", "awaiting_signature"]);
const DEMO_WALLET = "11111111111111111111111111111111";

const EXAMPLE = `# wallet,amount in SOL
7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU,0.25
9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM,0.5`;

async function api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? "GET",
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.error?.message ?? `Request failed (${res.status})`);
  return json as T;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong";
}

function shortAddress(address: string) {
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

function formatSol(raw: string | bigint) {
  return `${rawToDecimal(BigInt(raw), SOL_DECIMALS)} SOL`;
}

function newRunId() {
  return `payrun-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function statusVariant(status: string): "default" | "secondary" | "destructive" | "outline" {
  if (status === "completed") return "default";
  if (status === "failed" || status === "refunded" || status === "expired") return "destructive";
  if (status === "quote") return "outline";
  return "secondary";
}

export function PayRunApp() {
  const [demo, setDemo] = useState<boolean | null>(null);
  const [rpcUrl, setRpcUrl] = useState("https://api.devnet.solana.com");
  const [wallet, setWallet] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [hops, setHops] = useState<number>(MIN_HOPS);
  const [arrivalSeconds, setArrivalSeconds] = useState<number>(3600);
  const [transfer, setTransfer] = useState<TransferRecord | null>(null);
  const [busy, setBusy] = useState<"quote" | "send" | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ demoMode: boolean; rpcUrl: string }>("/api/config")
      .then((config) => {
        setDemo(config.demoMode);
        setRpcUrl(config.rpcUrl);
      })
      .catch(() => setDemo(null));
  }, []);

  useEffect(() => {
    if (!transfer || !LIVE_STATUSES.has(transfer.status)) return;
    const timer = setTimeout(async () => {
      try {
        const latest = await api<{ transfer: TransferRecord }>(`/api/transfers/${transfer.id}`);
        setTransfer(latest.transfer);
      } catch (err) {
        setError(errorMessage(err));
      }
    }, 4000);
    return () => clearTimeout(timer);
  }, [transfer]);

  const rows = useMemo(() => parseRecipients(text), [text]);
  const validation = useMemo(() => validateRows(rows, hops), [rows, hops]);
  const connection = useMemo(() => new Connection(rpcUrl, "confirmed"), [rpcUrl]);

  function log(message: string) {
    setLogs((current) => [...current, `${new Date().toLocaleTimeString()}  ${message}`]);
  }

  async function connectWallet() {
    setError(null);
    const provider = getSolanaProvider();
    if (!provider) {
      setError("No Solana wallet found. Install Phantom or another Solana wallet and try again.");
      return;
    }
    try {
      const result = await provider.connect();
      setWallet(result.publicKey.toString());
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function createQuote() {
    if (!wallet || !validation.ok) return;
    setBusy("quote");
    setError(null);
    setLogs([]);
    try {
      const created = await api<TransferRecord>("/api/transfers", {
        method: "POST",
        body: {
          sourceOwner: wallet,
          destinations: validation.destinations,
          hops,
          arrivalSeconds,
          externalId: newRunId(),
        },
      });
      setTransfer(created);
      log(`Quote locked for ${validation.destinations.length} recipients`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function sendPayout() {
    if (!transfer) return;
    const id = transfer.id;
    setBusy("send");
    setError(null);
    try {
      log("Preparing transactions");
      const prepared = await api<{ transfer: TransferRecord; preparedTxs: PreparedTxs }>(
        `/api/transfers/${id}/prepare`,
        { method: "POST" },
      );
      setTransfer(prepared.transfer);

      const signatures = await signAndBroadcast(prepared.preparedTxs, getSolanaProvider(), connection, {
        log,
        onKeeperFunded: async (signature) => {
          await api(`/api/transfers/${id}/confirm-broadcast`, {
            method: "POST",
            body: { routeInitSignatures: [], keeperFundingSignature: signature },
          });
          log("Funding recorded with MultiHopper");
        },
      });

      const confirmed = await api<TransferRecord>(`/api/transfers/${id}/confirm-broadcast`, {
        method: "POST",
        body: toFinalConfirmBody(signatures),
      });
      setTransfer(confirmed);
      log("Submitted. Hops will run over the next few minutes; this page updates as they finish");
    } catch (err) {
      setError(
        `${errorMessage(err)}. The run stopped part-way. Press Sign & send again to re-prepare it; steps already on chain are skipped.`,
      );
      log("Stopped: see the message above");
    } finally {
      setBusy(null);
    }
  }

  function resetRun() {
    setTransfer(null);
    setLogs([]);
    setError(null);
  }

  const recipientsReceive = transfer ? formatSol(transfer.recipientReceivesRaw) : null;
  const canSend = !!transfer && SIGNABLE_STATUSES.has(transfer.status);

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-10 sm:py-14">
      <header className="flex flex-col gap-2">
        <div className="flex items-center gap-3">
          <h1 className="text-3xl font-semibold tracking-tight">PayRun</h1>
          {demo ? <Badge variant="secondary">Demo mode</Badge> : null}
        </div>
        <p className="max-w-2xl text-muted-foreground">
          Pay a whole list of Solana wallets in one batch from your wallet. Each recipient gets a share
          routed through MultiHopper hops, so the payout is not a direct line from you to them.
        </p>
      </header>

      {demo ? (
        <Alert>
          <AlertTitle>No MultiHopper key configured</AlertTitle>
          <AlertDescription>
            Runs are simulated and no SOL moves. Set <code>MH_API_KEY</code> to a devnet key (mh_test_) to send real
            devnet transfers. See the README.
          </AlertDescription>
        </Alert>
      ) : null}

      {error ? (
        <Alert variant="destructive">
          <AlertTitle>Something needs attention</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>1. Wallet</CardTitle>
          <CardDescription>The connected wallet funds the run and signs each step.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-3">
          {wallet ? (
            <>
              <Badge variant="outline" className="font-mono">{shortAddress(wallet)}</Badge>
              <Button variant="ghost" size="sm" onClick={() => setWallet(null)}>Disconnect</Button>
            </>
          ) : (
            <>
              <Button onClick={connectWallet}>Connect wallet</Button>
              {demo ? (
                <Button variant="outline" onClick={() => setWallet(DEMO_WALLET)}>Use demo wallet</Button>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>2. Recipients</CardTitle>
          <CardDescription>
            One wallet and one SOL amount per line. Up to {MAX_RECIPIENTS} recipients, minimum 0.01 SOL each.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="recipients">Payout list</Label>
            <Textarea
              id="recipients"
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder={EXAMPLE}
              rows={6}
              className="font-mono text-sm"
              disabled={!!transfer}
            />
            {transfer ? (
              <p className="text-xs text-muted-foreground">Quote locked. Start a new run to change recipients.</p>
            ) : null}
          </div>

          {rows.length > 0 ? (
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-left text-sm">
                <thead className="bg-muted/50 text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 font-medium">Line</th>
                    <th className="px-3 py-2 font-medium">Wallet</th>
                    <th className="px-3 py-2 font-medium">Amount</th>
                    <th className="px-3 py-2 font-medium">Check</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={`${row.line}-${row.wallet}`} className="border-t">
                      <td className="px-3 py-2 text-muted-foreground">{row.line}</td>
                      <td className="px-3 py-2 font-mono">{row.wallet ? shortAddress(row.wallet) : "-"}</td>
                      <td className="px-3 py-2">{row.amountText || "-"}</td>
                      <td className="px-3 py-2">
                        {row.error ? (
                          <span className="text-destructive">{row.error}</span>
                        ) : (
                          <span className="text-muted-foreground">OK</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          {rows.length > 0 && validation.ok ? (
            <p className="text-sm">
              <span className="font-medium">{validation.destinations.length} recipients</span>
              {" · "}
              {formatSol(validation.totalRaw)} total before fees
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>3. Route and timing</CardTitle>
          <CardDescription>
            More hops add distance between you and each payout. Fees are 0.5% of the amount plus a per-hop charge,
            and the quote shows exactly what recipients receive.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-2">
            <Label htmlFor="hops">Hops</Label>
            <select
              id="hops"
              value={hops}
              onChange={(event) => setHops(Number(event.target.value))}
              disabled={!!transfer}
              className="h-9 rounded-md border border-input bg-transparent px-3 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
            >
              {Array.from({ length: MAX_HOPS - MIN_HOPS + 1 }, (_, i) => MIN_HOPS + i).map((value) => (
                <option key={value} value={value}>
                  {value} hops
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="arrival">Arrive within</Label>
            <select
              id="arrival"
              value={arrivalSeconds}
              onChange={(event) => setArrivalSeconds(Number(event.target.value))}
              disabled={!!transfer}
              className="h-9 rounded-md border border-input bg-transparent px-3 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
            >
              {ARRIVAL_OPTIONS.map((option) => (
                <option key={option.seconds} value={option.seconds}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          {!transfer ? (
            <div className="sm:col-span-2">
              <Button
                onClick={createQuote}
                disabled={!wallet || !validation.ok || busy !== null}
              >
                {busy === "quote" ? "Getting quote…" : "Get quote"}
              </Button>
              {!wallet ? (
                <p className="mt-2 text-xs text-muted-foreground">Connect a wallet to get a quote.</p>
              ) : !validation.ok && rows.length > 0 ? (
                <p className="mt-2 text-xs text-muted-foreground">{validation.error}</p>
              ) : null}
            </div>
          ) : null}
        </CardContent>
      </Card>

      {transfer ? (
        <Card>
          <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
            <div className="flex flex-col gap-1">
              <CardTitle>4. Quote and send</CardTitle>
              <CardDescription>
                Run {transfer.supportBundleId ?? `#${transfer.id}`}
                {transfer.expiresAt
                  ? ` · quote valid until ${new Date(transfer.expiresAt).toLocaleTimeString()} (your time)`
                  : ""}
              </CardDescription>
            </div>
            <Badge variant={statusVariant(transfer.status)}>{transfer.status.replace(/_/g, " ")}</Badge>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <dl className="grid gap-3 text-sm sm:grid-cols-3">
              <div>
                <dt className="text-muted-foreground">Sent from your wallet</dt>
                <dd className="font-medium">{formatSol(transfer.amountRaw)}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Recipients receive</dt>
                <dd className="font-medium">{recipientsReceive}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Routing</dt>
                <dd className="font-medium">
                  {transfer.hops} hops
                  {transfer.progress && transfer.status !== "quote"
                    ? ` · ${transfer.progress.hopsCompleted}/${transfer.progress.hopsTotal} done`
                    : ""}
                </dd>
              </div>
            </dl>

            {transfer.destinations && transfer.destinations.length > 0 ? (
              <ul className="divide-y rounded-md border text-sm">
                {transfer.destinations.map((destination) => (
                  <li key={destination.wallet} className="flex items-center justify-between gap-4 px-3 py-2">
                    <span className="font-mono">{shortAddress(destination.wallet)}</span>
                    <span>{formatSol(destination.amountRaw)}</span>
                    <Badge variant={destination.status === "paid" ? "default" : "outline"}>
                      {destination.status}
                    </Badge>
                  </li>
                ))}
              </ul>
            ) : null}

            {transfer.lastError ? (
              <p className="text-sm text-destructive">{transfer.lastError}</p>
            ) : null}
          </CardContent>
          <CardFooter className="flex flex-wrap gap-3">
            {canSend ? (
              <Button onClick={sendPayout} disabled={busy !== null}>
                {busy === "send" ? "Sending…" : transfer.status === "quote" ? "Sign & send" : "Sign & send again"}
              </Button>
            ) : null}
            {transfer.status === "completed" || transfer.status === "failed" || transfer.status === "expired" || transfer.status === "refunded" ? (
              <Button variant="outline" onClick={resetRun}>Start a new run</Button>
            ) : null}
          </CardFooter>
        </Card>
      ) : null}

      {logs.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Activity</CardTitle>
          </CardHeader>
          <CardContent>
            <ol className="flex flex-col gap-1 font-mono text-xs text-muted-foreground">
              {logs.map((entry, index) => (
                <li key={index}>{entry}</li>
              ))}
            </ol>
          </CardContent>
        </Card>
      ) : null}

      <footer className="text-xs text-muted-foreground">
        Network: {rpcUrl.includes("devnet") ? "Solana devnet" : "custom RPC"}. Test transfers only on devnet.
      </footer>
    </main>
  );
}
