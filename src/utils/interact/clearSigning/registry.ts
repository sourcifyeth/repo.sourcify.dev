/**
 * The clear signing SDK in the browser: input models for the functions of a contract (the "reverse" direction),
 * and the text that a wallet shows for a transaction (the forward direction, for the round-trip check).
 *
 * The descriptor comes from our own route (see registryServer.ts); the browser does not contact GitHub. Nothing
 * here is needed to read or write: every failure and every timeout means "no models", and the page keeps its
 * ABI forms.
 */
import {
  type Descriptor,
  type DescriptorResolver,
  type DisplayModel,
  type ExternalDataProvider,
  format,
} from "@ethereum-sourcify/clear-signing";
import { type InputModel, getCalldataInputModels } from "@ethereum-sourcify/clear-signing/builder";
import { type DescriptorAnswer, contractKey } from "./source";
import type { TokenStandard } from "./tokenStandard";

/** The server can need two downloads of 8 s each when its memory is empty */
const ANSWER_TIMEOUT_MS = 18_000;
const SDK_TIMEOUT_MS = 8000;

/** Where the models of a contract come from: its descriptor in the registry, or a generic token template of the SDK. */
export type ModelSource = "registry" | TokenStandard;

export interface LoadedModels {
  models: InputModel[];
  /** Null if there are no models */
  source: ModelSource | null;
  /** True if the page could not find out whether the registry has a descriptor. Not the same as "it has none". */
  failed: boolean;
}

interface ClientOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const inDevelopment = process.env.NODE_ENV !== "production";

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No answer in ${ms} ms`)), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

// One request per contract and page: the form and the round-trip check (which runs on every change) share it
const answers = new Map<string, Promise<DescriptorAnswer>>();

/** Asks our route for the descriptor of the contract. A failure is thrown, and the next call tries again. */
export function loadDescriptor(
  chainId: number,
  address: string,
  { fetchImpl = fetch, timeoutMs = ANSWER_TIMEOUT_MS }: ClientOptions = {}
): Promise<DescriptorAnswer> {
  const key = contractKey(chainId, address);
  let load = answers.get(key);
  if (!load) {
    load = withTimeout(
      (async () => {
        const response = await fetchImpl(`/api/clear-signing/${chainId}/${address.toLowerCase()}`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const answer = (await response.json()) as DescriptorAnswer;
        if (answer?.status !== "none" && answer?.status !== "found") throw new Error("Unexpected answer");
        return answer;
      })(),
      timeoutMs
    );
    answers.set(key, load);
    load.catch(() => answers.delete(key));
  }
  return load;
}

/** For tests */
export function clearDescriptorCache() {
  answers.clear();
}

/**
 * The descriptor source for the SDK, for one contract. A contract with a descriptor in the registry uses it.
 * Any other contract that the page found to be an ERC-20 or ERC-721 token (from its verified ABI) gets the
 * generic template of the SDK, through a one-entry list of trusted tokens.
 *
 * `type: "custom"`, not the `type: "github"` that the SDK's README recommends: that one would contact GitHub
 * from the browser, and it has no cache, while `format()` runs on every change of the form.
 */
function resolverOptions(answer: DescriptorAnswer, chainId: number, address: string, standard: TokenStandard | null) {
  const found = answer.status === "found" ? answer : null;
  const resolver: DescriptorResolver = {
    index: { calldataIndex: found ? { [contractKey(chainId, address)]: found.path } : {}, typedDataIndex: {} },
    fetchDescriptor: async (path) => {
      if (!found || !Object.hasOwn(found.files, path)) throw new Error(`The answer has no file ${path}`);
      return found.files[path] as Descriptor;
    },
  };
  return {
    type: "custom" as const,
    resolver,
    ...(!found && standard ? { trustedTokens: { [chainId]: { [address.toLowerCase()]: standard } } } : {}),
  };
}

/**
 * The input models of the contract's functions. A token template needs no network, so a token gets its template
 * also when the registry could not be asked (`failed` is then true).
 */
export async function loadInputModels(
  chainId: number,
  address: string,
  standard: TokenStandard | null,
  options?: ClientOptions
): Promise<LoadedModels> {
  let answer: DescriptorAnswer = { status: "none" };
  let failed = false;
  try {
    answer = await loadDescriptor(chainId, address, options);
  } catch (error) {
    console.warn("Clear signing: the descriptor could not be loaded.", error);
    failed = true;
  }
  const inRegistry = answer.status === "found";
  if (!inRegistry && !standard) return { models: [], source: null, failed };
  try {
    const { models, warnings } = await withTimeout(
      getCalldataInputModels(chainId, address, {
        descriptorResolverOptions: resolverOptions(answer, chainId, address, standard),
      }),
      SDK_TIMEOUT_MS
    );
    // A function whose format the SDK cannot use has no model, and keeps its ABI form: say why, for developers
    if (inDevelopment && warnings?.length) console.debug("Clear signing: warnings of the SDK.", warnings);
    if (!models || models.length === 0) return { models: [], source: null, failed };
    return { models, source: inRegistry ? "registry" : standard, failed };
  } catch (error) {
    console.warn("Clear signing: no input models.", error);
    return { models: [], source: null, failed: true };
  }
}

export interface PreviewTransaction {
  chainId: number;
  to: string;
  data: string;
  value?: bigint;
  from?: string;
}

/**
 * What a wallet with clear signing shows for the transaction: the forward direction of the same descriptor.
 * Null if the SDK cannot format it fully (a warning, or a fallback to raw calldata), and on any failure.
 */
export async function walletPreview(
  tx: PreviewTransaction,
  standard: TokenStandard | null,
  externalDataProvider: ExternalDataProvider,
  options?: ClientOptions
): Promise<DisplayModel | null> {
  try {
    const answer = await loadDescriptor(tx.chainId, tx.to, options).catch((): DescriptorAnswer => ({ status: "none" }));
    const display = await withTimeout(
      format(tx, {
        descriptorResolverOptions: resolverOptions(answer, tx.chainId, tx.to, standard),
        externalDataProvider,
      }),
      SDK_TIMEOUT_MS
    );
    if (display.rawCalldataFallback || (display.warnings?.length ?? 0) > 0) {
      if (inDevelopment) console.debug("Clear signing: no wallet preview.", display.warnings);
      return null;
    }
    return display;
  } catch (error) {
    if (inDevelopment) console.debug("Clear signing: no wallet preview.", error);
    return null;
  }
}
