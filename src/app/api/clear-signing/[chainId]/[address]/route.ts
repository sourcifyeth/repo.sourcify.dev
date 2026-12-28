import { answerRequest, createDescriptorLookup } from "@/utils/interact/clearSigning/registryServer";

/**
 * The ERC-7730 descriptor of one contract, for the clear signing forms of the "Read/Write Contract" tab:
 * { status: "found", path, files } or { status: "none" }. The browser gets only this contract's descriptor and
 * never contacts GitHub (see registryServer.ts).
 */
const lookup = createDescriptorLookup();

export async function GET(_request: Request, { params }: { params: Promise<{ chainId: string; address: string }> }) {
  const { chainId, address } = await params;
  return answerRequest(lookup, chainId, address);
}
