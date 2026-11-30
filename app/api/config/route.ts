import { connection } from "next/server";
import { demoMode } from "@/lib/multihopper";

export async function GET() {
  await connection();
  return Response.json({
    demoMode,
    rpcUrl: process.env.NEXT_PUBLIC_SOLANA_RPC_URL || "https://api.devnet.solana.com",
  });
}
