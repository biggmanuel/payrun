import { isValidWallet, validateDestinations } from "@/lib/payrun";
import { errorResponse, multihopper } from "@/lib/multihopper";

const EXTERNAL_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return Response.json({ error: { message: "Invalid JSON body" } }, { status: 400 });
    }

    const { sourceOwner, destinations, hops, arrivalSeconds, externalId } = body as Record<string, unknown>;
    if (typeof sourceOwner !== "string" || !isValidWallet(sourceOwner)) {
      return Response.json({ error: { message: "Connect a valid Solana wallet" } }, { status: 400 });
    }
    if (typeof externalId !== "string" || !EXTERNAL_ID_PATTERN.test(externalId)) {
      return Response.json({ error: { message: "Invalid run identifier" } }, { status: 400 });
    }

    const checked = validateDestinations(destinations, Number(hops), Number(arrivalSeconds));
    if (!checked.ok) return Response.json({ error: { message: checked.error } }, { status: 400 });

    const transfer = await multihopper.createTransfer({
      sourceOwner,
      destinations: checked.destinations,
      totalRaw: checked.totalRaw,
      hops: Number(hops),
      arrivalSeconds: Number(arrivalSeconds),
      externalId,
    });
    return Response.json(transfer, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
