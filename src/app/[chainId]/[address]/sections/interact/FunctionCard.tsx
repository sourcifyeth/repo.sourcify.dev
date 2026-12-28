"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IoBookOutline, IoChevronForward } from "react-icons/io5";
import type { Fn } from "@/utils/interact/abi";
import type { CallContext } from "@/utils/interact/types";
import { TokenReadsContext } from "./DescriptorForm";
import FunctionPanel, { type FormKind } from "./FunctionPanel";
import { FunctionDetails, FunctionName } from "./FunctionRow";
import { FunctionDocsContext } from "./NatSpecDisplay";
import type { ClearSigning } from "./useClearSigning";
import { KindBadge, SelectorChip, buttonQuiet } from "./ui";

/*
 * A card moves: to another column when a search or a filter changes the list, and to another group when the
 * clear signing forms arrive. React builds a component again when it moves to another parent, and its inputs, its
 * result and its running transaction would be lost. So the content of each opened card lives in its own element
 * (a "home") that FunctionList keeps for the whole visit. The content is rendered into the home with a portal,
 * always from the same place in the React tree; the card only holds the home.
 */

interface KeptFocus {
  element: HTMLElement;
  selection: [number, number] | null;
  at: number;
}

export interface CardHome {
  node: HTMLDivElement;
  /** The focused element inside the home at the moment its card left the page, to give the focus back after a move */
  focus: KeptFocus | null;
}

/** The homes of the opened cards, by function id. */
export function useCardHomes() {
  const homes = useRef(new Map<string, CardHome>());
  return (id: string): CardHome => {
    let home = homes.current.get(id);
    if (!home) {
      home = { node: document.createElement("div"), focus: null };
      homes.current.set(id, home);
    }
    return home;
  };
}

function focusIn(node: HTMLElement): KeptFocus | null {
  const element = document.activeElement;
  if (!(element instanceof HTMLElement) || !node.contains(element)) return null;
  const isText = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;
  const selection: [number, number] | null =
    isText && element.selectionStart !== null ? [element.selectionStart, element.selectionEnd ?? 0] : null;
  return { element, selection, at: performance.now() };
}

/** The place in a card where its content shows. */
function HomeSlot({ home }: { home: CardHome }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    ref.current?.appendChild(home.node);
    const kept = home.focus;
    home.focus = null;
    // The browser drops the focus when an element leaves the page, also if it comes back at once in another place
    if (kept && performance.now() - kept.at < 200 && document.activeElement === document.body) {
      kept.element.focus({ preventScroll: true });
      if (kept.selection) (kept.element as HTMLInputElement).setSelectionRange(...kept.selection);
    }
    return () => {
      home.focus = focusIn(home.node);
    };
  }, [home]);
  return <div ref={ref} />;
}

/** One function as a card: the title, and under it the content when it is open. */
export function FunctionCard({
  fn,
  home,
  isOpen,
  onToggle,
  isClear,
}: {
  fn: Fn;
  /** The content, once the card was open */
  home: CardHome | null;
  isOpen: boolean;
  onToggle: () => void;
  /** True if the function has a clear signing form */
  isClear: boolean;
}) {
  const panelId = `panel-${fn.id}`;
  return (
    // The open card has the grey fill and a darker border
    <li
      className={`rounded-lg border transition-colors ${isOpen ? "border-gray-400 bg-gray-100" : "border-gray-300 bg-white hover:border-gray-400"}`}
    >
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={home ? panelId : undefined}
        onClick={onToggle}
        className={`flex w-full cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cerulean-blue-500 ${isOpen ? "rounded-t-[7px] hover:bg-gray-200/60" : "rounded-[7px] hover:bg-gray-50"} min-h-10 px-3 py-2 sm:px-4`}
      >
        <FunctionName fn={fn} mono size="text-[13px]" bold={isOpen} />
        <KindBadge fn={fn} />
        {isClear && (
          <span
            className="inline-flex shrink-0 items-center rounded bg-green-50 px-1.5 text-xs leading-5 text-green-800"
            data-tooltip-id="global-tooltip"
            data-tooltip-content="This function has a Clear Signing form: its inputs have the labels and formats of an ERC-7730 descriptor"
          >
            Clear Signing
          </span>
        )}
        <IoChevronForward
          className={`h-4 w-4 shrink-0 text-gray-500 transition-transform motion-reduce:transition-none ${isOpen ? "rotate-90" : ""}`}
        />
      </button>
      {home && (
        // The panel slides open: the grid row grows from 0fr to 1fr, so the height of the content need not be known.
        // `starting:` animates the first open too (the panel mounts open). A closed panel is inert: no focus, no screen reader.
        <div
          id={panelId}
          inert={!isOpen}
          className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ${
            isOpen
              ? "grid-rows-[1fr] opacity-100 starting:grid-rows-[0fr] starting:opacity-0"
              : "grid-rows-[0fr] opacity-0"
          }`}
        >
          <div className="min-h-0 overflow-hidden">
            <HomeSlot home={home} />
          </div>
        </div>
      )}
    </li>
  );
}

/** The content of a card that was opened. It stays for the visit, wherever its card goes. */
export function CardContent({
  fn,
  home,
  ctx,
  openedOne,
  isOpen,
  clear,
}: {
  fn: Fn;
  home: CardHome;
  ctx: CallContext;
  isOpen: boolean;
  /** The user opened this card itself, not with "Expand all": only then it reads without another click */
  openedOne: boolean;
  clear?: ClearSigning;
}) {
  // The NatSpec notes of this function are hidden until the user clicks "Show Docs"
  const [docsOpen, setDocsOpen] = useState(false);
  // A function with a descriptor shows its clear signing form first; the switch in the card turns it off
  const [wantedForm, setWantedForm] = useState<FormKind>("clear");
  // True when the focus was in the content: the user works with this card
  const [touched, setTouched] = useState(false);
  const [hadClear, setHadClear] = useState(!!clear);
  if (hadClear !== !!clear) {
    setHadClear(!!clear);
    // The descriptor came while the user filled the ABI form: do not replace the fields under their hands
    if (clear && touched) setWantedForm("abi");
  }
  const hasDocs =
    !!fn.notice || !!fn.dev || Object.keys(fn.paramDocs).length > 0 || Object.keys(fn.returnDocs).length > 0;
  const isClearForm = wantedForm === "clear";

  return createPortal(
    // The card's border holds the content, so it starts at the name's left edge
    <div className="px-3 pb-4 sm:px-4" onFocusCapture={touched ? undefined : () => setTouched(true)}>
      <FunctionDocsContext.Provider value={docsOpen}>
        <TokenReadsContext.Provider value={openedOne || touched}>
          <div className="max-w-2xl">
            {/* One line: the selector at the left; the form switch and the docs link at the right */}
            {(fn.selector || hasDocs || clear) && (
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                {fn.selector && <SelectorChip fn={fn} onGrey />}
                <span className="ml-auto inline-flex flex-wrap items-center gap-x-4 gap-y-1">
                  {clear && (
                    <button
                      type="button"
                      role="switch"
                      aria-checked={isClearForm}
                      onClick={() => setWantedForm(isClearForm ? "abi" : "clear")}
                      data-tooltip-id="global-tooltip"
                      data-tooltip-content={
                        isClearForm
                          ? "On: the inputs have the labels and formats of the contract's ERC-7730 descriptor. Both forms edit the same values"
                          : "Off: the inputs have the names and types of the verified ABI. Both forms edit the same values"
                      }
                      className="inline-flex cursor-pointer items-center gap-2 rounded text-sm text-gray-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-cerulean-blue-500 focus-visible:ring-offset-2"
                    >
                      Clear Signing
                      <span
                        className={`relative inline-block h-4 w-7 rounded-full transition-colors ${isClearForm ? "bg-green-600" : "bg-gray-300"}`}
                        aria-hidden="true"
                      >
                        <span
                          className={`absolute top-0.5 h-3 w-3 rounded-full bg-white shadow transition-[left] motion-reduce:transition-none ${isClearForm ? "left-3.5" : "left-0.5"}`}
                        />
                      </span>
                    </button>
                  )}
                  {hasDocs && (
                    <button
                      type="button"
                      aria-expanded={docsOpen}
                      onClick={() => setDocsOpen(!docsOpen)}
                      className={buttonQuiet}
                    >
                      <IoBookOutline className="h-3.5 w-3.5" />
                      {docsOpen ? "Hide Docs" : "Show Docs"}
                    </button>
                  )}
                </span>
              </div>
            )}
            <FunctionDetails fn={fn} showSelector={false} />
          </div>
          <FunctionPanel
            fn={fn}
            ctx={ctx}
            autoRead={isOpen && openedOne}
            clear={clear}
            wantedForm={wantedForm}
            onFormChange={setWantedForm}
          />
        </TokenReadsContext.Provider>
      </FunctionDocsContext.Provider>
    </div>,
    home.node
  );
}
