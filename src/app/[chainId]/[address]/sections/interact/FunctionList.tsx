"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { IoWarningOutline } from "react-icons/io5";
import { type Fn, isRead } from "@/utils/interact/abi";
import { DataSources, useSources } from "./DataSources";
import { ProxyNote, keepSelectedTabInView, useOpenRows } from "./Frame";
import { CardContent, FunctionCard, useCardHomes } from "./FunctionCard";
import { EmptyFunctions } from "./FunctionRow";
import { useClearSigning } from "./useClearSigning";
import { type ContractInteractionProps, useContractFunctions } from "./useContractFunctions";
import { SafetyLine, WalletChip, useWallet } from "./Wallet";
import { Segmented, SearchInput, buttonQuiet, matchesSearch } from "./ui";

type Filter = "all" | "read" | "write";

/** The part that the two proxy tabs switch */
const FUNCTIONS_ID = "interact-functions";

/**
 * The functions of the contract, in the manner of Blockscout: one list with an All / Read / Write filter.
 * Each row shows the name, a read or write mark and the selector, and opens in place.
 * The list has no height limit: it scrolls with the page.
 */
export default function FunctionList(props: ContractInteractionProps) {
  const sources = useSources();
  const wallet = useWallet();
  const set = useContractFunctions(props, sources.chain?.explorers[0]);
  const clearSigning = useClearSigning(props.chainId, props.address, set);
  const rows = useOpenRows();
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const tabsRef = useRef<HTMLDivElement>(null);
  // Rows that the user opened one at a time. Only these read at once: "Expand all" must not start a read for every row.
  const [openedOne, setOpenedOne] = useState<Set<string>>(new Set());
  useEffect(() => keepSelectedTabInView(tabsRef.current), [set.source]);
  const ordered = [...set.functions].sort((a, b) => a.name.localeCompare(b.name));
  const byKind = ordered.filter((fn) => filter === "all" || (filter === "read") === isRead(fn));
  const visible = byKind.filter((fn) => matchesSearch(fn, query));
  const anyOpen = visible.some((fn) => rows.open.has(fn.id));
  const homeOf = useCardHomes();

  // The clear signing forms came while cards were open: an open card stays where it is (its group and its column)
  // until it is closed. Otherwise it would jump away while the user works in it. The new group above it would also
  // push it down: the page scrolls by the same distance.
  const [placed, setPlaced] = useState<{
    models: object | null;
    columns: Map<string, number>;
    anchor: { element: Element; top: number } | null;
  }>({ models: null, columns: new Map(), anchor: null });
  if (placed.models !== clearSigning.models) {
    const half = Math.ceil(visible.length / 2);
    const open = visible.flatMap((fn, i): Array<[string, number]> =>
      rows.open.has(fn.id) ? [[fn.id, i < half ? 0 : 1]] : []
    );
    // The page still has the old list here. Null if the focus is not in a card
    const element = document.activeElement?.closest(`#${FUNCTIONS_ID} li`) ? document.activeElement : null;
    setPlaced({
      models: clearSigning.models,
      columns: new Map(open),
      anchor: element && { element, top: element.getBoundingClientRect().top },
    });
  }
  useLayoutEffect(() => {
    if (!placed.anchor?.element.isConnected) return;
    window.scrollBy({
      top: placed.anchor.element.getBoundingClientRect().top - placed.anchor.top,
      behavior: "instant",
    });
  }, [placed]);
  const stays = (fn: Fn) => rows.open.has(fn.id) && placed.columns.has(fn.id);
  const isClearGroup = (fn: Fn) => !!clearSigning.of(fn.id) && !stays(fn);
  // Functions with a clear signing form come first, as their own group. The other group always has the same key:
  // it is not built again when the first one appears.
  const withClear = visible.filter(isClearGroup);
  const withoutClear = visible.filter((fn) => !isClearGroup(fn));
  const groups = [
    { key: "clear", title: "ERC-7730 Clear Signing", functions: withClear },
    { key: "abi", title: withClear.length > 0 ? "ABI Encoded" : null, functions: withoutClear },
  ].filter((group) => group.functions.length > 0);
  const columnsOf = (functions: Fn[]): Fn[][] => {
    if (functions.length === 1) return [functions];
    const half = Math.ceil(functions.length / 2);
    const columns: Fn[][] = [[], []];
    functions.forEach((fn, i) => {
      const kept = query.trim() === "" && stays(fn) ? placed.columns.get(fn.id) : undefined;
      columns[kept ?? (i < half ? 0 : 1)].push(fn);
    });
    return columns;
  };
  const proxyChoice = set.isProxy && set.implementationVerified;

  return (
    <>
      {/* Once for the whole tab, above the list: not repeated in each function */}
      <div className="mb-3">
        <SafetyLine />
      </div>
      <div className="rounded-lg border border-gray-200 bg-white shadow-sm">
        {/* Which contract's ABI, and the two section-wide controls */}
        <div className="flex flex-wrap items-center gap-2 border-b border-gray-200 px-4 py-3">
          {proxyChoice ? (
            <div
              ref={tabsRef}
              role="tablist"
              aria-label="Which ABI"
              onKeyDown={(e) => {
                // As tabs work everywhere: the arrow keys go to the other tab, and only the chosen one is a tab stop
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
                e.preventDefault();
                const toLast = e.key === "End" || (e.key !== "Home" && set.source === "implementation");
                set.setSource(toLast ? "own" : "implementation");
                e.currentTarget.querySelectorAll("button")[toLast ? 1 : 0]?.focus();
              }}
              className="-mx-1 flex max-w-full flex-nowrap gap-1.5 overflow-x-auto px-1 [mask-image:linear-gradient(to_right,black_85%,transparent)] sm:mx-0 sm:flex-wrap sm:px-0 sm:[mask-image:none]"
            >
              {(
                [
                  ["implementation", "Read/Write as proxy", set.counts.implementation],
                  ["own", "Read/Write contract", set.counts.own],
                ] as const
              ).map(([value, label, count]) => (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  id={`abi-tab-${value}`}
                  aria-selected={set.source === value}
                  aria-controls={FUNCTIONS_ID}
                  tabIndex={set.source === value ? 0 : -1}
                  onClick={() => set.setSource(value)}
                  className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border px-3 text-sm transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-cerulean-blue-500 ${
                    set.source === value
                      ? "border-cerulean-blue-200 bg-cerulean-blue-100 font-medium text-cerulean-blue-700"
                      : "border-gray-300 bg-white text-gray-700 hover:bg-gray-50"
                  }`}
                >
                  {label}
                  <span className="text-xs text-gray-500">{count}</span>
                </button>
              ))}
            </div>
          ) : (
            <h3 className="text-sm font-medium text-gray-800">Contract functions</h3>
          )}
          <div className="flex w-full items-center gap-2 sm:ml-auto sm:w-auto">
            <DataSources compact />
            <WalletChip chainName={set.ctx.chainName} />
          </div>
        </div>

        <div
          id={FUNCTIONS_ID}
          role={proxyChoice ? "tabpanel" : undefined}
          aria-labelledby={proxyChoice ? `abi-tab-${set.source}` : undefined}
        >
          <div className="space-y-2.5 px-4 py-3">
            {wallet.problem && (
              <p
                role="alert"
                className="rounded-md border border-yellow-200 bg-yellow-50 px-3 py-1.5 text-sm text-yellow-900"
              >
                {wallet.problem}
              </p>
            )}
            {props.warnings.map((warning) => (
              <p key={warning} className="flex items-start gap-1.5 text-sm leading-5 text-amber-800">
                <IoWarningOutline className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                {warning}
              </p>
            ))}
            {set.isProxy && <ProxyNote set={set} />}
            {clearSigning.failed && (
              <p className="text-sm leading-5 text-gray-500">
                The Clear Signing forms of the ERC-7730 registry could not be loaded. Every function still works without
                them.{" "}
                <button type="button" className={buttonQuiet} onClick={clearSigning.retry}>
                  Try again
                </button>
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Segmented
                label="Show"
                value={filter}
                onChange={setFilter}
                options={[
                  { value: "all", label: <>All {set.functions.length}</> },
                  { value: "read", label: <>Read {set.reads.length}</> },
                  { value: "write", label: <>Write {set.writes.length}</> },
                ]}
              />
              <SearchInput
                value={query}
                onChange={setQuery}
                placeholder="Search by name or selector"
                className="w-full sm:w-72"
              />
              {visible.length > 0 && (
                <button
                  type="button"
                  className={`${buttonQuiet} ml-auto whitespace-nowrap`}
                  onClick={() =>
                    rows.toggle(
                      visible.map((fn) => fn.id),
                      !anyOpen
                    )
                  }
                >
                  {anyOpen ? "Collapse all" : "Expand all"}
                </button>
              )}
            </div>
          </div>

          {set.implementation.status === "loading" ? (
            <p className="border-t border-gray-200 px-4 py-10 text-center text-sm text-gray-500">
              Loading the functions…
            </p>
          ) : set.functions.length === 0 ? (
            <EmptyFunctions kind="any" />
          ) : visible.length === 0 ? (
            <EmptyFunctions kind={filter === "all" ? "any" : filter} query={query || undefined} />
          ) : (
            <div className="relative rounded-b-lg border-t border-gray-200">
              {groups.map((group, index) => (
                // A group: a title with a line under it over the full width, then its cards. Space sets the groups apart.
                <section
                  key={group.key}
                  aria-label={group.title ?? undefined}
                  className={index > 0 ? "mt-8" : undefined}
                >
                  {group.title && (
                    <h3 className="flex items-baseline gap-2 border-b border-gray-300 px-4 pb-2 pt-4 text-[15px] font-semibold text-gray-900">
                      {group.title}
                      <span className="text-sm font-normal text-gray-500">{group.functions.length}</span>
                    </h3>
                  )}
                  {/* Each function is a card. The cards sit inside the box, with space around and between them.
                    From 1024 px the cards of a group are in two columns, the first half on the left and the
                    second half on the right. Each column is its own stack, so an open card pushes down only
                    the cards under it. */}
                  <div className="grid items-start gap-2.5 px-2 py-3 sm:px-4 lg:grid-cols-2">
                    {columnsOf(group.functions).map((column, columnIndex) => (
                      <ol key={columnIndex} className="min-w-0 space-y-2.5">
                        {column.map((fn) => (
                          <FunctionCard
                            key={fn.id}
                            fn={fn}
                            home={rows.mounted.has(fn.id) ? homeOf(fn.id) : null}
                            isOpen={rows.open.has(fn.id)}
                            isClear={!!clearSigning.of(fn.id)}
                            onToggle={() => {
                              const opening = !rows.open.has(fn.id);
                              rows.toggle([fn.id], opening);
                              if (opening) setOpenedOne((current) => new Set(current).add(fn.id));
                            }}
                          />
                        ))}
                      </ol>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* The contents of all cards that were opened, also of those that the search, the filter or the other ABI hides
          now: their inputs, their results and their running transactions stay (see FunctionCard.tsx) */}
      {set.allFunctions
        .filter((fn) => rows.mounted.has(fn.id))
        .map((fn) => (
          <CardContent
            key={fn.id}
            fn={fn}
            home={homeOf(fn.id)}
            ctx={set.ctx}
            isOpen={rows.open.has(fn.id)}
            openedOne={openedOne.has(fn.id)}
            clear={clearSigning.of(fn.id)}
          />
        ))}
    </>
  );
}
