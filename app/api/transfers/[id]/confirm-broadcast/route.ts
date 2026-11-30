import { errorResponse, multihopper } from "@/lib/multihopper";
import { parseTransferId } from "@/lib/transfer-id";

const SIGNATURE_KEYS = [
  "keeperFundingSignature",
  "routeInitSignatures",
  "orchestratorInitSignature",
  "sessionInitSignatures",
  "dispersionInitSignatures",
] as const;

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const id = parseTransferId((await params).id);
    if (id === null) return Response.json({ error: { message: "Invalid transfer id" } }, { status: 400 });

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return Response.json({ error: { message: "Invalid JSON body" } }, { status: 400 });

    const payload: Record<string, unknown> = {};
    for (const key of SIGNATURE_KEYS) {
      if (body[key] !== undefined) payload[key] = body[key];
    }
    if (!Array.isArray(payload.routeInitSignatures)) payload.routeInitSignatures = [];

    return Response.json(await multihopper.confirmBroadcast(id, payload));
  } catch (error) {
    return errorResponse(error);
  }
}
