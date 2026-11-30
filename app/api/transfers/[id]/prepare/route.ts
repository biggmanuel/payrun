import { errorResponse, multihopper } from "@/lib/multihopper";
import { parseTransferId } from "@/lib/transfer-id";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const id = parseTransferId((await params).id);
    if (id === null) return Response.json({ error: { message: "Invalid transfer id" } }, { status: 400 });
    return Response.json(await multihopper.prepareTransfer(id));
  } catch (error) {
    return errorResponse(error);
  }
}
