/**
 * Where the ERC-7730 descriptors come from. The one place that names the repository and the branch: the index,
 * the descriptor files and the link to the disclaimer all use it.
 */
export const REGISTRY_SOURCE = { repo: "ethereum/clear-signing-erc7730-registry", ref: "master" } as const;

/** The registry's own text about what inclusion in the registry means, and about attestations */
export const REGISTRY_DISCLAIMER_URL = `https://github.com/${REGISTRY_SOURCE.repo}#disclaimer`;

/** The index that the registry publishes: "eip155:<chainId>:<address>" → path of the descriptor */
export const CALLDATA_INDEX_FILE = "index.calldata.json";

export const registryFileUrl = (path: string) =>
  `https://raw.githubusercontent.com/${REGISTRY_SOURCE.repo}/${REGISTRY_SOURCE.ref}/${path}`;

/** The key of a contract in the index. */
export const contractKey = (chainId: number, address: string) => `eip155:${chainId}:${address.toLowerCase()}`;

/**
 * True for the path of a descriptor inside the registry. Paths come from the index and from the "includes" of
 * descriptors, i.e. from a file that anybody can propose: no "..", no other host, no other file type.
 */
export const isDescriptorPath = (path: unknown): path is string =>
  typeof path === "string" &&
  /^(registry|ercs)\/[\w.@/-]+\.json$/.test(path) &&
  !path.split("/").some((segment) => segment === "" || segment === "." || segment === "..");

/** What `/api/clear-signing/<chainId>/<address>` answers. */
export type DescriptorAnswer =
  /** The registry has no descriptor for this contract */
  | { status: "none" }
  /** `files`: the descriptor at `path` and the files that it includes, by their path */
  | { status: "found"; path: string; files: Record<string, unknown> };
