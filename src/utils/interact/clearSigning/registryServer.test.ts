import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { USDC, USDT, index } from "./fixtures";
import { answerRequest, createDescriptorLookup } from "./registryServer";
import { isDescriptorPath, registryFileUrl } from "./source";

const fixture = (name: string) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), "fixtures", name), "utf8");
const USDT_PATH = "registry/tether/calldata-usdt.json";
const usdt = fixture("calldata-usdt.json");
const HOUR = 60 * 60 * 1000;

/** A fake GitHub: text per path; an Error means "no answer". Records the requests. */
function fakeGitHub(files: Record<string, string | Error | (() => string | Error)>) {
  const requests: string[] = [];
  const inits: Array<RequestInit | undefined> = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const path = String(url).slice(registryFileUrl("").length);
    requests.push(path);
    inits.push(init);
    const file = files[path];
    const content = typeof file === "function" ? file() : file;
    if (content instanceof Error) throw content;
    return content === undefined ? new Response("", { status: 404 }) : new Response(content);
  }) as typeof fetch;
  return { fetchImpl, requests, inits };
}

const INDEX = "index.calldata.json";
const indexText = JSON.stringify(index.calldataIndex);

afterEach(() => vi.restoreAllMocks());

describe("isDescriptorPath", () => {
  it("accepts only descriptor files inside the registry", () => {
    for (const path of [USDT_PATH, "ercs/calldata-erc20-tokens.json", "registry/a/b/common-x.json"])
      expect(isDescriptorPath(path), path).toBe(true);
    for (const path of [
      "registry/../secrets.json",
      "../registry/x.json",
      "registry//x.json",
      "registry/./x.json",
      "/registry/x.json",
      "https://evil.example/registry/x.json",
      "registry/x.json?token=1",
      "registry/x.js",
      ".github/x.json",
      "index.calldata.json",
      "",
      null,
      7,
    ])
      expect(isDescriptorPath(path), String(path)).toBe(false);
  });
});

describe("createDescriptorLookup", () => {
  it("gives the descriptor of the contract, without following redirects", async () => {
    const { fetchImpl, requests, inits } = fakeGitHub({ [INDEX]: indexText, [USDT_PATH]: usdt });
    const lookup = createDescriptorLookup({ fetchImpl });
    expect(await lookup(1, USDT)).toEqual({
      status: "found",
      path: USDT_PATH,
      files: { [USDT_PATH]: JSON.parse(usdt) },
    });
    expect(requests).toEqual([INDEX, USDT_PATH]);
    for (const init of inits) expect(init?.redirect).toBe("error");
  });

  it("says 'none' for a contract that the index does not have, also for a name that every object has", async () => {
    const { fetchImpl, requests } = fakeGitHub({ [INDEX]: indexText });
    const lookup = createDescriptorLookup({ fetchImpl });
    expect(await lookup(1, USDC)).toEqual({ status: "none" });
    expect(await lookup(137, USDT)).toEqual({ status: "none" });
    expect(requests).toEqual([INDEX]);
  });

  it("gives the included files too, by the paths that the SDK asks for", async () => {
    const main = JSON.stringify({ ...JSON.parse(usdt), includes: "../../ercs/common.json" });
    const { fetchImpl } = fakeGitHub({
      [INDEX]: indexText,
      [USDT_PATH]: main,
      "ercs/common.json": JSON.stringify({ metadata: { owner: "x" } }),
    });
    const answer = await createDescriptorLookup({ fetchImpl })(1, USDT);
    expect(answer.status === "found" && Object.keys(answer.files)).toEqual([USDT_PATH, "ercs/common.json"]);
  });

  it("fails for an include outside the registry, and never asks for it", async () => {
    const main = JSON.stringify({ ...JSON.parse(usdt), includes: "../../.github/workflows/x.json" });
    const { fetchImpl, requests } = fakeGitHub({ [INDEX]: indexText, [USDT_PATH]: main });
    await expect(createDescriptorLookup({ fetchImpl })(1, USDT)).rejects.toThrow("Not a descriptor path");
    expect(requests).toEqual([INDEX, USDT_PATH]);
  });

  it("stops a long chain of includes, and a file that is too large", async () => {
    const chain = Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [`registry/tether/${i}.json`, JSON.stringify({ includes: `${i + 1}.json` })])
    );
    const long = fakeGitHub({
      [INDEX]: indexText,
      [USDT_PATH]: JSON.stringify({ ...JSON.parse(usdt), includes: "0.json" }),
      ...chain,
    });
    await expect(createDescriptorLookup({ fetchImpl: long.fetchImpl })(1, USDT)).rejects.toThrow("too many files");
    expect(long.requests.length).toBeLessThan(12);
    const large = fakeGitHub({ [INDEX]: indexText, [USDT_PATH]: `"${"x".repeat(1024 * 1024 + 1)}"` });
    await expect(createDescriptorLookup({ fetchImpl: large.fetchImpl })(1, USDT)).rejects.toThrow("too large");
  });

  it("keeps the answer for a contract for an hour: the SDK does not run again for each request", async () => {
    let time = 0;
    const { fetchImpl } = fakeGitHub({ [INDEX]: indexText, [USDT_PATH]: usdt });
    const lookup = createDescriptorLookup({ fetchImpl, now: () => time });
    const first = await lookup(1, USDT);
    time = HOUR - 1;
    // The same object, not an equal one: the lookup did not build it again. Any letter case is the same contract.
    expect(await lookup(1, USDT.toLowerCase())).toBe(first);
    time = HOUR + 1;
    const later = await lookup(1, USDT);
    expect(later).not.toBe(first);
    expect(later).toEqual(first);
  });

  it("keeps the index and the files for an hour, then loads them again", async () => {
    let time = 0;
    const { fetchImpl, requests } = fakeGitHub({ [INDEX]: indexText, [USDT_PATH]: usdt });
    const lookup = createDescriptorLookup({ fetchImpl, now: () => time });
    await lookup(1, USDT);
    time = HOUR - 1;
    await lookup(1, USDT);
    expect(requests).toHaveLength(2);
    time = HOUR + 1;
    await lookup(1, USDT);
    expect(requests).toHaveLength(4);
  });

  it("uses the last good index when a later download fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    let time = 0;
    let down = false;
    const { fetchImpl, requests } = fakeGitHub({
      [INDEX]: () => (down ? new Error("down") : indexText),
      [USDT_PATH]: usdt,
    });
    const lookup = createDescriptorLookup({ fetchImpl, now: () => time });
    await lookup(1, USDT);
    down = true;
    time = HOUR + 1;
    expect((await lookup(1, USDT)).status).toBe("found");
    // Not with every request: the next try is a minute later
    const count = requests.filter((path) => path === INDEX).length;
    await lookup(1, USDT);
    expect(requests.filter((path) => path === INDEX)).toHaveLength(count);
  });

  it("fails without an index, waits a minute, then tries again", async () => {
    let time = 0;
    let down = true;
    const { fetchImpl, requests } = fakeGitHub({ [INDEX]: () => (down ? new Error("down") : indexText) });
    const lookup = createDescriptorLookup({ fetchImpl, now: () => time });
    await expect(lookup(1, USDC)).rejects.toThrow("down");
    await expect(lookup(1, USDC)).rejects.toThrow("down");
    expect(requests).toHaveLength(1);
    down = false;
    time = 61_000;
    expect(await lookup(1, USDC)).toEqual({ status: "none" });
  });

  it("gives up when GitHub does not answer in time", async () => {
    const fetchImpl = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      })) as unknown as typeof fetch;
    await expect(createDescriptorLookup({ fetchImpl, timeoutMs: 20 })(1, USDT)).rejects.toThrow(/time/i);
  });

  it("downloads the index once for many requests at the same time", async () => {
    const { fetchImpl, requests } = fakeGitHub({ [INDEX]: indexText });
    const lookup = createDescriptorLookup({ fetchImpl });
    await Promise.all(Array.from({ length: 5 }, () => lookup(1, USDC)));
    expect(requests).toEqual([INDEX]);
  });
});

describe("answerRequest", () => {
  it("refuses a chain id and an address that are not ones, without a download", async () => {
    const { fetchImpl, requests } = fakeGitHub({ [INDEX]: indexText });
    const lookup = createDescriptorLookup({ fetchImpl });
    for (const [chainId, address] of [
      ["x", USDT],
      ["1", "0x12"],
      ["1", `${USDT}0`],
      ["-1", USDT],
      ["1", "../../etc"],
    ])
      expect((await answerRequest(lookup, chainId, address)).status, `${chainId} ${address}`).toBe(400);
    expect(requests).toEqual([]);
  });

  it("sends every other spelling of a contract to its one URL, without a download", async () => {
    const { fetchImpl, requests } = fakeGitHub({ [INDEX]: indexText });
    const lookup = createDescriptorLookup({ fetchImpl });
    const one = `/api/clear-signing/1/${USDT.toLowerCase()}`;
    for (const [chainId, address] of [
      ["1", USDT],
      ["1", USDT.toUpperCase().replace("0X", "0x")],
      ["01", USDT.toLowerCase()],
      ["0001", USDT],
    ]) {
      const response = await answerRequest(lookup, chainId, address);
      expect(response.status, `${chainId} ${address}`).toBe(308);
      expect(response.headers.get("Location")).toBe(one);
    }
    expect(requests).toEqual([]);
  });

  it("lets caches keep an answer, also 'none'", async () => {
    const { fetchImpl } = fakeGitHub({ [INDEX]: indexText });
    const response = await answerRequest(createDescriptorLookup({ fetchImpl }), "1", USDC.toLowerCase());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "none" });
    expect(response.headers.get("Cache-Control")).toContain("s-maxage=3600");
  });

  it("answers 503, not cached, when GitHub is down: not the same as 'none'", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { fetchImpl } = fakeGitHub({ [INDEX]: new Error("down") });
    const response = await answerRequest(createDescriptorLookup({ fetchImpl }), "1", USDT.toLowerCase());
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });
});
