/**
 * Server side: finds the ERC-7730 descriptor of one contract in the registry on GitHub, with the files that it
 * includes. The route `/api/clear-signing/<chainId>/<address>` gives the answer to the browser, so a visitor's
 * browser neither contacts GitHub nor downloads the index of all contracts.
 */
import type { Descriptor } from "@ethereum-sourcify/clear-signing";
import { getCalldataInputModels } from "@ethereum-sourcify/clear-signing/builder";
import { CALLDATA_INDEX_FILE, type DescriptorAnswer, contractKey, isDescriptorPath, registryFileUrl } from "./source";

const HOUR_MS = 60 * 60 * 1000;
/** After a failed download of the index: how long to wait before the next try */
const RETRY_MS = 60 * 1000;
const TIMEOUT_MS = 8000;
/** Today the longest chain of includes has 4 files, and the largest descriptor has 240 kB */
const MAX_FILES = 8;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_INDEX_BYTES = 8 * 1024 * 1024;
const MAX_CACHED_FILES = 300;
const MAX_CACHED_ANSWERS = 500;

interface LookupOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

/** Loads JSON from the registry. It does not follow redirects: the server must not be led to another host. */
async function loadJson(path: string, maxBytes: number, fetchImpl: typeof fetch, timeoutMs: number): Promise<unknown> {
  const response = await fetchImpl(registryFileUrl(path), {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${path}`);
  const text = await response.text();
  if (text.length > maxBytes) throw new Error(`${path} is too large`);
  return JSON.parse(text);
}

/**
 * Makes the lookup function with its own memory:
 * - the index, for an hour. If a new download fails, the last good copy stays in use.
 * - the descriptor files, for an hour each.
 * It throws if GitHub does not answer. "The registry has no descriptor" is an answer, not a failure.
 */
export function createDescriptorLookup({
  fetchImpl = fetch,
  now = Date.now,
  timeoutMs = TIMEOUT_MS,
}: LookupOptions = {}) {
  let index: { entries: Record<string, unknown>; until: number } | null = null;
  let loading: Promise<Record<string, unknown>> | null = null;
  let failed: { error: unknown; until: number } | null = null;
  const files = new Map<string, { descriptor: unknown; until: number }>();
  // The answer for each contract in the registry, for as long as the index: the SDK does not run again for it
  const answers = new Map<string, { answer: DescriptorAnswer; until: number }>();

  async function loadIndex(): Promise<Record<string, unknown>> {
    if (index && now() < index.until) return index.entries;
    // GitHub did not answer a moment ago: do not let every request wait for the timeout again
    if (!index && failed && now() < failed.until) throw failed.error;
    // One download at a time, even if many requests arrive together
    loading ??= (async () => {
      try {
        const entries = await loadJson(CALLDATA_INDEX_FILE, MAX_INDEX_BYTES, fetchImpl, timeoutMs);
        if (!entries || typeof entries !== "object" || Object.keys(entries).length === 0)
          throw new Error("The index of the registry is empty");
        index = { entries: entries as Record<string, unknown>, until: now() + HOUR_MS };
        failed = null;
        return index.entries;
      } catch (error) {
        if (index) {
          console.error("Clear signing: the registry index could not be refreshed, using the last good copy:", error);
          index.until = now() + RETRY_MS;
          return index.entries;
        }
        failed = { error, until: now() + RETRY_MS };
        throw error;
      } finally {
        loading = null;
      }
    })();
    return loading;
  }

  async function loadFile(path: string): Promise<unknown> {
    if (!isDescriptorPath(path)) throw new Error(`Not a descriptor path: ${path}`);
    const cached = files.get(path);
    if (cached && now() < cached.until) return cached.descriptor;
    const descriptor = await loadJson(path, MAX_FILE_BYTES, fetchImpl, timeoutMs);
    if (files.size >= MAX_CACHED_FILES) files.delete(files.keys().next().value!);
    files.set(path, { descriptor, until: now() + HOUR_MS });
    return descriptor;
  }

  return async function lookup(chainId: number, address: string): Promise<DescriptorAnswer> {
    const entries = await loadIndex();
    const key = contractKey(chainId, address);
    const path = Object.hasOwn(entries, key) ? entries[key] : undefined;
    if (path === undefined) return { status: "none" };
    if (!isDescriptorPath(path)) throw new Error(`Not a descriptor path: ${String(path)}`);
    const known = answers.get(key);
    if (known && now() < known.until) return known.answer;

    // The SDK itself walks the includes: the browser later asks for exactly the paths that it asks for here
    const used: Record<string, unknown> = {};
    let problem: unknown = null;
    await getCalldataInputModels(chainId, address, {
      descriptorResolverOptions: {
        type: "custom",
        resolver: {
          index: { calldataIndex: { [key]: path }, typedDataIndex: {} },
          fetchDescriptor: async (file) => {
            try {
              if (Object.keys(used).length >= MAX_FILES) throw new Error(`${path} includes too many files`);
              used[file] = await loadFile(file);
              return used[file] as Descriptor;
            } catch (error) {
              problem = error;
              throw error;
            }
          },
        },
      },
    });
    if (problem) throw problem;
    const answer: DescriptorAnswer = { status: "found", path, files: used };
    if (answers.size >= MAX_CACHED_ANSWERS) answers.delete(answers.keys().next().value!);
    answers.set(key, { answer, until: now() + HOUR_MS });
    return answer;
  };
}

/**
 * The HTTP answer of the route. Found and "none" may be cached for as long as the server keeps its copy of the
 * registry. A failure is a 503 that nobody caches, so that the page can tell it from "none".
 */
export async function answerRequest(
  lookup: ReturnType<typeof createDescriptorLookup>,
  chainId: string,
  address: string
): Promise<Response> {
  if (!/^\d{1,12}$/.test(chainId) || !/^0x[0-9a-fA-F]{40}$/.test(address)) {
    return Response.json(
      { error: "The chain id must be a number, and the address 0x and 40 hex characters" },
      { status: 400 }
    );
  }
  // One URL for each contract: a decimal chain id without leading zeros, and a lower-case address. Every other
  // spelling goes there, so that a cache keeps one answer for a contract, not one for each spelling.
  const canonical = `${Number(chainId)}/${address.toLowerCase()}`;
  if (`${chainId}/${address}` !== canonical) {
    return new Response(null, {
      status: 308,
      headers: { Location: `/api/clear-signing/${canonical}`, "Cache-Control": "public, max-age=86400" },
    });
  }
  try {
    return Response.json(await lookup(Number(chainId), address), {
      headers: { "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400" },
    });
  } catch (error) {
    console.error("The ERC-7730 registry is not available:", error);
    return Response.json(
      { error: "The ERC-7730 registry is not available. Try again later." },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
}
