import { afterEach, describe, expect, it, vi } from "vitest";
import { encodeCall } from "../abi";
import { ABIS, USDC, USDT, externalData, functionOf, index, resolver } from "./fixtures";
import { clearDescriptorCache, loadDescriptor, loadInputModels, walletPreview } from "./registry";
import { type DescriptorAnswer, contractKey } from "./source";

const USDT_PATH = index.calldataIndex[contractKey(1, USDT)] as string;
const SPENDER = "0x1234567890AbcdEF1234567890aBcdef12345678";

/** Our route with a fixed answer; a number is an HTTP error. Records the URLs. */
function fakeRoute(answer: unknown | (() => unknown)) {
  const urls: string[] = [];
  const fetchImpl = (async (url: string) => {
    urls.push(String(url));
    const value = typeof answer === "function" ? (answer as () => unknown)() : answer;
    if (value instanceof Error) throw value;
    return typeof value === "number" ? new Response("{}", { status: value }) : Response.json(value);
  }) as typeof fetch;
  return { fetchImpl, urls };
}

const usdtAnswer = async (): Promise<DescriptorAnswer> => ({
  status: "found",
  path: USDT_PATH,
  files: { [USDT_PATH]: await resolver.fetchDescriptor(USDT_PATH) },
});
const NONE: DescriptorAnswer = { status: "none" };
const intents = (models: Array<{ intent?: unknown }>) => models.map((model) => model.intent);

afterEach(() => {
  clearDescriptorCache();
  vi.restoreAllMocks();
});

describe("loadInputModels", () => {
  it("asks only our own route", async () => {
    const { fetchImpl, urls } = fakeRoute(await usdtAnswer());
    const result = await loadInputModels(1, USDT, null, { fetchImpl });
    // The lower-case address is the one spelling that the route answers without a redirect
    expect(urls).toEqual([`/api/clear-signing/1/${USDT.toLowerCase()}`]);
    expect(result).toMatchObject({ source: "registry", failed: false });
    expect(result.models.map((model) => model.signature)).toEqual([
      "transfer(address _to, uint256 _value)",
      "approve(address _spender, uint256 _value)",
    ]);
  });

  it("prefers the descriptor of the registry to the token template", async () => {
    const { fetchImpl } = fakeRoute(await usdtAnswer());
    expect((await loadInputModels(1, USDT, "erc20", { fetchImpl })).source).toBe("registry");
  });

  it("uses the token template for a token without a descriptor, and nothing for another contract", async () => {
    const { fetchImpl } = fakeRoute(NONE);
    const token = await loadInputModels(1, USDC, "erc20", { fetchImpl });
    expect(token).toMatchObject({ source: "erc20", failed: false });
    expect(intents(token.models)).toEqual(["Send", "Approve"]);
    expect(await loadInputModels(1, USDC, null, { fetchImpl })).toEqual({ models: [], source: null, failed: false });
  });

  it("tells a failure from 'none'; a token still gets its template", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const answer of [503, new Error("offline"), { unexpected: true }]) {
      clearDescriptorCache();
      const { fetchImpl } = fakeRoute(answer);
      expect(await loadInputModels(1, USDC, null, { fetchImpl })).toEqual({ models: [], source: null, failed: true });
      expect(await loadInputModels(1, USDC, "erc20", { fetchImpl })).toMatchObject({ source: "erc20", failed: true });
    }
  });

  it("gives up after a time", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fetchImpl = (() => new Promise(() => undefined)) as unknown as typeof fetch;
    expect(await loadInputModels(1, USDT, null, { fetchImpl, timeoutMs: 20 })).toMatchObject({ failed: true });
  });

  it("logs the warnings of the SDK in development", async () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => undefined);
    const descriptor = structuredClone(await resolver.fetchDescriptor(USDT_PATH));
    const formats = descriptor.display!.formats as Record<string, unknown>;
    formats["burn(uint256 amount)"] = {
      intent: "Burn",
      fields: [{ path: "amount", $ref: "$.display.definitions.no" }],
    };
    const { fetchImpl } = fakeRoute({ status: "found", path: USDT_PATH, files: { [USDT_PATH]: descriptor } });
    const { models } = await loadInputModels(1, USDT, null, { fetchImpl });
    expect(models).toHaveLength(2);
    expect(debug.mock.calls.flat().flat()).toContainEqual(
      expect.objectContaining({ code: "DEFINITIONS_RESOLUTION_ERROR" })
    );
  });
});

describe("loadDescriptor", () => {
  it("asks once per contract, and again after a failure", async () => {
    let down = true;
    const { fetchImpl, urls } = fakeRoute(() => (down ? 503 : NONE));
    await expect(loadDescriptor(1, USDC, { fetchImpl })).rejects.toThrow("HTTP 503");
    down = false;
    expect(await loadDescriptor(1, USDC, { fetchImpl })).toEqual(NONE);
    expect(await loadDescriptor(1, USDC.toLowerCase(), { fetchImpl })).toEqual(NONE);
    expect(urls).toHaveLength(2);
  });
});

describe("walletPreview", () => {
  const data = encodeCall(functionOf(ABIS.token, "approve"), [SPENDER, "1500000"])!;

  it("gives the text of the descriptor, and of a token template", async () => {
    const { fetchImpl } = fakeRoute(await usdtAnswer());
    const display = await walletPreview({ chainId: 1, to: USDT, data }, null, externalData, { fetchImpl });
    expect(display).toMatchObject({ intent: "Approve" });
    const route = fakeRoute(NONE);
    const token = await walletPreview({ chainId: 1, to: USDC, data }, "erc20", externalData, route);
    expect(JSON.stringify(token?.fields)).toContain("1.5 USDC");
  });

  it("gives null when the SDK warns or falls back to the raw calldata", async () => {
    vi.spyOn(console, "debug").mockImplementation(() => undefined);
    const { fetchImpl } = fakeRoute(NONE);
    // No descriptor and no template
    expect(await walletPreview({ chainId: 1, to: USDC, data }, null, externalData, { fetchImpl })).toBeNull();
    // A function that the template does not have
    const other = { chainId: 1, to: USDC, data: "0x12345678" };
    expect(await walletPreview(other, "erc20", externalData, { fetchImpl })).toBeNull();
  });
});
