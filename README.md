# PayRun

Batch SOL payouts for Solana teams. Connect a wallet, paste up to 20 recipients with amounts, and PayRun sends the run through [MultiHopper](https://multihopper.com) multi-destination transfers. Recipients are paid through configurable hops, so the payout is not a direct line from the sender to each wallet.

Typical users: DAOs and teams paying contributors, creators paying affiliates, and small suppliers running recurring payout lists.

## Run it locally

```bash
npm install
cp .env.example .env.local   # optional, see below
npm run dev
```

Open the dev server URL printed in the terminal.

### Demo mode (no key)

Without `MH_API_KEY`, PayRun runs in demo mode. Quotes, prepare, confirm, and status updates are simulated in memory, and no SOL moves. Use "Use demo wallet" to try the flow without a browser wallet.

### Devnet (real transfers)

1. Create a devnet API key (`mh_test_...`) in the MultiHopper devnet dashboard.
2. Set `MH_API_KEY` in `.env.local`. The default base URL is `https://devnet.multihopper.com/api/v1`.
3. Fund a devnet wallet with SOL and connect it. Phantom (or any wallet that injects `window.solana`) works.

Keys are never sent to the browser. The MultiHopper calls happen in Next.js route handlers under `app/api/transfers`.

## How a run works

1. **Quote**: `POST /api/transfers` creates a multi-destination transfer. The quote shows what recipients receive after fees.
2. **Prepare**: `POST /api/transfers/:id/prepare` returns unsigned transactions.
3. **Sign**: the wallet signs the whole bundle in one approval.
4. **Broadcast**: transactions are sent in the required order (keeper funding, route setup, orchestrator setup, step setup, payout setup). Each is confirmed before the next. Keeper funding is recorded with MultiHopper immediately, which prevents double funding if the page is closed mid-run.
5. **Confirm**: `POST /api/transfers/:id/confirm-broadcast` submits the remaining signatures.
6. **Track**: the page polls `GET /api/transfers/:id` until every destination is paid, or the transfer fails, expires, or is refunded.

If the run stops part-way, press "Sign & send again". PayRun re-prepares the transfer and MultiHopper skips steps already on chain.

## Configuration

| Variable | Purpose | Default |
| --- | --- | --- |
| `MH_API_KEY` | MultiHopper API key. Unset means demo mode. | unset |
| `MH_API_BASE` | MultiHopper API base URL. Use `https://multihopper.com/api/v1` for mainnet keys. | devnet |
| `NEXT_PUBLIC_SOLANA_RPC_URL` | Solana RPC used by the browser to broadcast | `https://api.devnet.solana.com` |

Use a devnet RPC with a devnet key and a mainnet RPC with a mainnet key. Mixing them will fail.

## Scope and limits

- SOL only in this version. Token support needs the token mint and decimals passed through the same flow.
- Up to 20 recipients per run, 3 to 10 hops, arrival within 15 minutes to 24 hours.
- Each recipient must receive at least 0.01 SOL after fees. MultiHopper rejects smaller shares.
- Mainnet needs a funded sender wallet and a registered MultiHopper mainnet key. Each route also pays a screening fee at deploy.
- Not yet built: rescue or reclaim for stuck funds, webhooks in place of polling, saved payout lists.

## Scripts

- `npm run dev`: development server
- `npm run build`: production build
- `npm run start`: serve the production build
- `npm run lint`: ESLint
