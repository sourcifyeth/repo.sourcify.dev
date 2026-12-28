"use client";

import { IoWarning } from "react-icons/io5";
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useState } from "react";
import {
  type AbiParam,
  type Fn,
  type FormValue,
  arrayOf,
  decimalOf,
  emptyValue,
  groupDigits,
  leafError,
} from "@/utils/interact/abi";
import type { InputPathStep } from "@ethereum-sourcify/clear-signing/builder";
import type { RefusedValue } from "@/utils/interact/clearSigning/crossCheck";
import {
  type LinkedItem,
  type LinkedModel,
  type Presentation,
  clearAmountsOfChangedTokens,
  positionSteps,
  startsAt,
  tokenAddressOf,
  valueAt,
  withValueAt,
} from "@/utils/interact/clearSigning/link";
import {
  DURATION_UNITS,
  dateTexts,
  isPastDate,
  amountProblem,
  amountToRaw,
  dateToRaw,
  durationProblem,
  durationToRaw,
  enumIndex,
  enumOptions,
  leaveLimit,
  maxOfType,
  rawToDate,
  reachesThreshold,
  storedToAmount,
  storedToDuration,
} from "@/utils/interact/clearSigning/parsers";
import type { ModelSource } from "@/utils/interact/clearSigning/registry";
import { REGISTRY_DISCLAIMER_URL } from "@/utils/interact/clearSigning/source";
import { type TokenInfo, readTokenInfo } from "@/utils/interact/clearSigning/token";
import type { CallContext } from "@/utils/interact/types";
import { useSources } from "./DataSources";
import { useReportProblem } from "./FormProblems";
import ParamField, { Field, FieldError, type FieldProps, Hint, LeafField, displayTypeWithBase } from "./ParamField";
import { buttonQuiet, buttonSmall, inputBorder, inputClass, selectClass } from "./ui";

/* ------------------------------------------------------------------ tokens */

/**
 * False in a card that only "Expand all" opened: it reads no token until the user selects something in it.
 * (One click must not send requests for every token function of a contract.)
 */
export const TokenReadsContext = createContext(true);

export type TokenState =
  /** The page does not know which token it is (for example, the token is another input that is still empty) */
  | { status: "unknown" }
  /** The read waits for the user (see TokenReadsContext) */
  | { status: "waiting" }
  | { status: "loading" }
  | ({ status: "ready" } & TokenInfo)
  | { status: "failed" };

/**
 * The decimals and symbol of the token of an amount field, and a function that reads them again after a
 * failure. `token` is an address, "native" for the chain's own currency, or null.
 */
function useTokenInfo(chainId: string, token: string | "native" | null): [TokenState, () => void] {
  const sources = useSources();
  const mayRead = useContext(TokenReadsContext);
  const [attempt, setAttempt] = useState(0);
  const urls = sources.selected.map((endpoint) => endpoint.url);
  const key = token && token !== "native" && urls.length > 0 ? `${attempt} ${token} ${urls.join(" ")}` : null;
  const [read, setRead] = useState<{ key: string; info: TokenInfo | null } | null>(null);

  useEffect(() => {
    if (!key || !token || !mayRead) return;
    let cancelled = false;
    readTokenInfo(chainId, token, urls).then(
      (info) => !cancelled && setRead({ key, info }),
      () => !cancelled && setRead({ key, info: null })
    );
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` holds the token and the endpoints
  }, [chainId, key, mayRead]);

  const retry = useCallback(() => setAttempt((current) => current + 1), []);
  const state = (): TokenState => {
    if (token === null) return { status: "unknown" };
    if (token === "native") {
      if (sources.status === "loading") return { status: "loading" };
      const currency = sources.chain?.nativeCurrency;
      return { status: "ready", decimals: currency?.decimals ?? 18, symbol: currency?.symbol ?? "ETH" };
    }
    if (!key) return sources.status === "loading" ? { status: "loading" } : { status: "failed" };
    if (read?.key === key) return read.info ? { status: "ready", ...read.info } : { status: "failed" };
    return { status: mayRead ? "loading" : "waiting" };
  };
  return [state(), retry];
}

/* ------------------------------------------------- text that stands for raw */

/**
 * The draft of a control whose value is stored in another form (the raw value of the ABI): the text "1.5" for
 * 1500000, and for a duration also its unit.
 * - The form stores only a raw value, or "" while the text cannot become one. The text itself stays here.
 * - A stored value that changes from outside (Reset, JSON, a button) replaces the draft.
 * - Another `version` (other decimals) also does: a text is never read again with another meaning.
 * - `fromRaw` gives null for a stored text that is not a raw value (typed in the ABI form). It is removed.
 */
function useRawDraft<Draft extends { text: string }>(
  raw: string,
  onChange: (raw: string) => void,
  toRaw: (draft: Draft) => string | null,
  fromRaw: (raw: string) => Draft | null,
  empty: Draft,
  version = ""
): [Draft, (draft: Draft) => void] {
  const [state, setState] = useState(() => ({ draft: fromRaw(raw) ?? empty, raw, version }));
  let current = state;
  if (state.raw !== raw || state.version !== version) {
    current = { draft: fromRaw(raw) ?? empty, raw, version };
    setState(current);
  }
  const edit = (draft: Draft) => {
    const value = draft.text.trim() === "" ? "" : (toRaw(draft) ?? "");
    setState({ draft, raw: value, version });
    onChange(value);
  };
  const unusable = raw !== "" && fromRaw(raw) === null;
  useEffect(() => {
    if (unusable) onChange("");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the stored text becomes unusable
  }, [unusable]);
  return [current.draft, edit];
}

/* ------------------------------------------------------------------ fields */

interface DescribedProps extends FieldProps {
  presentation: Presentation;
  /** The token of a `tokenAmount` field with the current values (see tokenAddressOf) */
  token: string | "native" | null;
  /** The label of the input that holds the token's address, if the token is another input */
  tokenInput?: string;
  chainId: string;
}

const isInteger = (type: string) => /^u?int\d*$/.test(type);

/** The name in the verified ABI, if the descriptor gave the input another label. */
function paramNameOf(param: AbiParam, presentation: Presentation): string | undefined {
  return presentation.described && param.name && param.name !== presentation.label ? param.name : undefined;
}

function SentValue({ param, raw }: { param: AbiParam; raw: string }) {
  return (
    <Hint>
      Sent value ({param.type}): <span className="break-all font-mono">{groupDigits(decimalOf(raw))}</span>
    </Hint>
  );
}

/**
 * A number with decimal places: a token amount, a native amount, or a `unit` value such as a percentage.
 * The person types "1.5"; the form stores the integer. With `decimals: null` the field is locked: the page does
 * not know yet what "1.5" or "100" would mean. `locked` then says what it waits for.
 */
function DecimalField({
  param,
  value,
  onChange,
  doc,
  presentation,
  decimals,
  locked,
  suffix,
  suffixHelp,
}: FieldProps & {
  presentation: Presentation;
  decimals: number | null;
  locked?: string;
  suffix: string;
  suffixHelp?: string;
}) {
  const id = useId();
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const raw = typeof value === "string" ? value : "";
  const isLocked = decimals === null;
  const [{ text }, edit] = useRawDraft(
    raw,
    onChange,
    (draft) => (isLocked ? null : amountToRaw(draft.text, decimals)),
    (stored) => {
      const amount = isLocked ? "" : storedToAmount(stored, decimals);
      return amount === null ? null : { text: amount };
    },
    { text: "" },
    String(decimals)
  );
  const top = maxOfType(param.type);
  // "Unlimited", "All": at or above the descriptor's threshold a wallet shows this word, not the number
  const limitWord =
    presentation.threshold !== undefined && top && reachesThreshold(top, presentation.threshold)
      ? presentation.message || "Unlimited"
      : null;
  const atLimit = !isLocked && limitWord !== null && reachesThreshold(decimalOf(raw), presentation.threshold);
  const unusable = isLocked ? null : amountProblem(text, decimals);
  const error = isLocked ? null : (unusable ?? leafError(param.type, raw));
  useReportProblem(isLocked ? "locked" : unusable ? "wrong" : null);

  return (
    <Field
      htmlFor={id}
      name={presentation.label}
      paramName={paramNameOf(param, presentation)}
      type={displayTypeWithBase(param)}
      doc={doc}
    >
      <div className="flex gap-2">
        <span className="relative min-w-0 flex-1">
          <input
            id={id}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            // At the limit the field shows the word that a wallet shows. Any edit leaves the limit
            value={atLimit ? limitWord : text}
            // Locked, but not `disabled`: it keeps the focus, and the user can type as soon as the decimals are there
            readOnly={isLocked}
            aria-disabled={isLocked || undefined}
            placeholder={isLocked ? "" : decimals > 0 ? "0.0" : "0"}
            aria-invalid={!!error}
            aria-describedby={error ? errorId : isLocked ? hintId : undefined}
            onChange={(e) => edit({ text: atLimit ? leaveLimit(limitWord, e.target.value) : e.target.value })}
            className={`${inputClass} ${inputBorder(!!error)} ${suffix ? "pr-20" : ""} ${atLimit ? "font-sans" : ""} ${isLocked ? "cursor-not-allowed bg-gray-200/60!" : ""}`}
          />
          {suffix && (
            <span
              className="pointer-events-auto absolute inset-y-0 right-2.5 flex max-w-[45%] items-center truncate text-xs text-gray-500"
              data-tooltip-id={suffixHelp ? "global-tooltip" : undefined}
              data-tooltip-content={suffixHelp}
            >
              {suffix}
            </span>
          )}
        </span>
        {limitWord && !isLocked && (
          <button
            type="button"
            className={`${buttonSmall} h-8`}
            data-tooltip-id="global-tooltip"
            data-tooltip-content={
              atLimit
                ? "Enter a number instead"
                : `Sets the largest ${param.type}. A wallet shows it as “${limitWord}”.`
            }
            onClick={() => onChange(atLimit ? "" : top!)}
          >
            {atLimit ? "Clear" : limitWord}
          </button>
        )}
      </div>
      <FieldError id={errorId} message={error} />
      {isLocked && (
        <p id={hintId} className="mt-1 text-sm leading-5 text-gray-500">
          {locked}
        </p>
      )}
      {!isLocked && !error && raw !== "" && <SentValue param={param} raw={raw} />}
    </Field>
  );
}

const RAW_NOTE = "raw amount, no decimals";

/**
 * A token amount. The field is locked until the page knows the token's decimals: the same text means another
 * amount with other decimals. If the decimals cannot be read, the field takes the raw amount and says so.
 */
function AmountField(props: DescribedProps) {
  const { presentation, param, chainId, value, onChange } = props;
  const [info, retry] = useTokenInfo(chainId, presentation.format === "amount" ? "native" : props.token);
  const isRawField = info.status === "failed" || (info.status === "unknown" && !presentation.token);

  // A raw amount that the user typed must not turn into a decimal amount when the decimals arrive after all
  const [wasRaw, setWasRaw] = useState(isRawField);
  useLayoutEffect(() => {
    if (wasRaw === isRawField) return;
    setWasRaw(isRawField);
    if (wasRaw && value !== "") onChange("");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the kind of field changes
  }, [isRawField]);

  if (isRawField || wasRaw) {
    return (
      <div className="min-w-0">
        <LeafField
          {...props}
          label={presentation.label}
          paramName={paramNameOf(param, presentation)}
          typeNote={RAW_NOTE}
        />
        <Hint>
          {info.status === "failed" ? (
            <>
              The decimals of the token could not be read, so this field takes the raw amount, in the smallest unit of
              the token.{" "}
              <button type="button" className={buttonQuiet} onClick={retry}>
                Read the decimals again
              </button>
            </>
          ) : (
            "The page does not know the token here, so this field takes the raw amount, in the smallest unit of the token."
          )}
        </Hint>
      </div>
    );
  }
  const ready = info.status === "ready" ? info : null;
  return (
    <DecimalField
      {...props}
      decimals={ready ? ready.decimals : null}
      locked={
        info.status === "loading"
          ? "Reading the decimals of the token…"
          : info.status === "waiting"
            ? "Select this field to read the decimals of the token."
            : `Fill ${props.tokenInput ? `“${props.tokenInput}”` : "the token address"} first. Then this field takes a decimal amount.`
      }
      suffix={ready?.symbol ?? ""}
      suffixHelp={ready ? `${ready.symbol || "This token"} has ${ready.decimals} decimals` : undefined}
    />
  );
}

/** A date and time in UTC, stored as a Unix timestamp in seconds. */
function DateField({ param, value, onChange, doc, presentation }: DescribedProps) {
  const id = useId();
  const errorId = `${id}-error`;
  const raw = typeof value === "string" ? value : "";
  const [{ text }, edit] = useRawDraft(
    raw,
    onChange,
    (draft) => dateToRaw(draft.text),
    (stored) => (stored.trim() === "" ? { text: "" } : toDraft(rawToDate(decimalOf(stored)))),
    { text: "" }
  );
  const unusable = text !== "" && dateToRaw(text) === null ? "Enter a date and a time." : null;
  const error = unusable ?? leafError(param.type, raw);
  useReportProblem(unusable ? "wrong" : null);
  // The field takes UTC. Under it, the same moment shows in UTC and in the user's own time zone.
  const times = !error && raw !== "" ? dateTexts(decimalOf(raw)) : null;
  const past = times !== null && isPastDate(decimalOf(raw), Date.now());
  return (
    <Field
      htmlFor={id}
      name={presentation.label}
      paramName={paramNameOf(param, presentation)}
      type={`${displayTypeWithBase(param)} · enter the date and time in UTC`}
      doc={doc}
    >
      <input
        id={id}
        type="datetime-local"
        step={1}
        value={text}
        aria-invalid={!!error}
        aria-describedby={error ? errorId : undefined}
        onChange={(e) => edit({ text: e.target.value })}
        className={`${inputClass} ${inputBorder(!!error)} max-w-xs`}
      />
      <FieldError id={errorId} message={error} />
      {times && (
        <Hint>
          UTC: <span className="font-mono">{times.utc}</span>
          <br />
          Your time: <span className="font-mono">{times.local}</span> ({times.zone})
        </Hint>
      )}
      {past && (
        <p className="mt-1 flex items-start gap-1.5 text-sm leading-5 text-amber-800">
          <IoWarning className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
          This date is in the past. A deadline or an expiry in the past makes the transaction fail.
        </p>
      )}
      {!error && raw !== "" && <SentValue param={param} raw={raw} />}
    </Field>
  );
}

const toDraft = (text: string | null) => (text === null ? null : { text });

/** A length of time, stored in seconds. */
function DurationField({ param, value, onChange, doc, presentation }: DescribedProps) {
  const id = useId();
  const errorId = `${id}-error`;
  const raw = typeof value === "string" ? value : "";
  const [{ text, unitSeconds }, edit] = useRawDraft(
    raw,
    onChange,
    (draft) => durationToRaw(draft.text, draft.unitSeconds),
    storedToDuration,
    { text: "", unitSeconds: 1 }
  );
  const unusable = durationProblem(text, unitSeconds);
  const error = unusable ?? leafError(param.type, raw);
  useReportProblem(unusable ? "wrong" : null);
  return (
    <Field
      htmlFor={id}
      name={presentation.label}
      paramName={paramNameOf(param, presentation)}
      type={displayTypeWithBase(param)}
      doc={doc}
    >
      <div className="flex gap-2">
        <input
          id={id}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={text}
          placeholder="0"
          aria-invalid={!!error}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => edit({ text: e.target.value, unitSeconds })}
          className={`${inputClass} ${inputBorder(!!error)}`}
        />
        <select
          aria-label={`Unit of ${presentation.label}`}
          value={unitSeconds}
          onChange={(e) => edit({ text, unitSeconds: Number(e.target.value) })}
          className={`${selectClass} w-[6.5rem]`}
        >
          {DURATION_UNITS.map((unit) => (
            <option key={unit.seconds} value={unit.seconds}>
              {unit.label}
            </option>
          ))}
        </select>
      </div>
      <FieldError id={errorId} message={error} />
      {!error && raw !== "" && unitSeconds !== 1 && <SentValue param={param} raw={raw} />}
    </Field>
  );
}

/** One of the named values of the descriptor. */
function EnumField({ param, value, onChange, doc, presentation }: DescribedProps) {
  const id = useId();
  const options = enumOptions(presentation.options ?? {}, param.type);
  const stored = typeof value === "boolean" ? value : typeof value === "string" ? value : "";
  const index = enumIndex(options, stored);
  // A value from the other form that has no name stays in the list, so that the select does not change it
  const other = index < 0 && typeof stored === "string" && stored.trim() !== "" ? stored : null;
  const error = typeof stored === "string" ? leafError(param.type, stored) : null;
  return (
    <Field
      htmlFor={id}
      name={presentation.label}
      paramName={paramNameOf(param, presentation)}
      type={displayTypeWithBase(param)}
      doc={doc}
    >
      <select
        id={id}
        value={other !== null ? "other" : index}
        aria-invalid={!!error}
        onChange={(e) => {
          const choice = options[Number(e.target.value)];
          if (choice) onChange(choice.value);
          else if (e.target.value === "-1") onChange("");
        }}
        className={`${selectClass} h-8 w-full max-w-md text-sm`}
      >
        {param.type !== "bool" && <option value={-1}>Choose…</option>}
        {options.map((option, i) => (
          <option key={i} value={i}>
            {option.label} ({String(option.value)})
          </option>
        ))}
        {other !== null && <option value="other">{other} (no name in the descriptor)</option>}
      </select>
      <FieldError id={`${id}-error`} message={error} />
    </Field>
  );
}

/**
 * One value with the label and the input control of its descriptor field. A format that the page has no
 * control for, or that does not fit the type, gets the normal field of the type with the descriptor's label.
 */
export function DescribedField(props: DescribedProps) {
  const { presentation, param } = props;
  const { format } = presentation;
  const integer = isInteger(param.type);
  if ((format === "tokenAmount" || format === "amount") && integer) return <AmountField {...props} />;
  if (format === "unit" && integer && presentation.decimals !== undefined)
    return <DecimalField {...props} decimals={presentation.decimals} suffix={presentation.base ?? ""} />;
  if (format === "date" && integer && presentation.encoding !== "blockheight") {
    const raw = typeof props.value === "string" ? props.value : "";
    // A stored value that is not a date (too large) keeps its number field: a date field could not show it
    if (raw === "" || rawToDate(decimalOf(raw)) !== null) return <DateField {...props} />;
  }
  if (format === "duration" && integer) return <DurationField {...props} />;
  if (format === "enum" && presentation.options && (integer || param.type === "bool")) return <EnumField {...props} />;
  return (
    <LeafField
      {...props}
      label={presentation.label}
      paramName={paramNameOf(param, presentation)}
      // An integer that the descriptor describes, but not as an amount (a count, a chain id, a salt), is a plain
      // number: a unit select would multiply it by 10^18 on a wrong click. Inputs that the descriptor does not
      // describe keep the unit select of the ABI form.
      notAmount={props.notAmount || presentation.described}
    />
  );
}

/* -------------------------------------------------------------------- form */

interface DescriptorFormProps {
  link: LinkedModel;
  source: ModelSource;
  fn: Fn;
  ctx: CallContext;
  values: FormValue[];
  setValues: (update: (current: FormValue[]) => FormValue[]) => void;
  /** The values that the SDK's encoder does not accept (see crossCheck.ts) */
  refused: RefusedValue[];
  /** The native value field. Without a label it says "Send native ETH" (with the chain's currency). */
  valueField: (label?: string) => React.ReactNode;
}

/** Where the labels come from, and what that does not mean. */
export function SourceNote({ source, className = "-mt-2" }: { source: ModelSource; className?: string }) {
  if (source !== "registry") {
    const standard = source === "erc20" ? "ERC-20" : "ERC-721";
    return (
      <p className={`${className} text-xs leading-[18px] text-gray-500`}>
        This is a generic {standard} form. The page shows it because the contract has the {standard} functions, not
        because someone described or checked this contract. Clear Signing does not mean that the contract is safe.
      </p>
    );
  }
  return (
    <p className={`${className} text-xs leading-[18px] text-gray-500`}>
      Labels come from the ERC-7730 registry. This page does not check attestations (reviews) of the descriptor.{" "}
      <a
        href={REGISTRY_DISCLAIMER_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="whitespace-nowrap underline hover:text-gray-700"
      >
        Learn more
      </a>
    </p>
  );
}

/**
 * The inputs of a function as its ERC-7730 descriptor shows them: the descriptor's labels and order, and for each
 * display format a control that takes what a person reads ("1.5 USDT", a date). The values are the same values
 * as in the ABI form (see utils/interact/clearSigning/link.ts), so the two forms can be switched at any time.
 */
export default function DescriptorForm({
  link,
  source,
  fn,
  ctx,
  values,
  setValues,
  refused,
  valueField,
}: DescriptorFormProps) {
  // The label of the input at (or around) the steps: for "fill the token first"
  const inputs = link.items.flatMap((entry) => (entry.kind === "group" ? entry.items : [entry]));
  const labelAt = (steps: InputPathStep[]): string | undefined => {
    for (const entry of inputs) {
      if (entry.kind === "input" && startsAt(steps, entry.steps)) return entry.presentation.label;
    }
    return undefined;
  };
  // `positions`: where an input is in the form
  const isAt = (positions: number[], value: RefusedValue) => value.steps !== null && startsAt(value.steps, positions);
  const noInput = refused.filter(
    (value) => !inputs.some((entry) => entry.kind === "input" && isAt(entry.steps, value))
  );

  const item = (entry: LinkedItem, key: string): React.ReactNode => {
    if (entry.kind === "group") {
      return (
        <div key={key} className="flex min-w-0 flex-col gap-5">
          {entry.label && <p className="-mb-2 text-sm font-medium text-gray-800">{entry.label}</p>}
          {entry.items.map((inner, i) => item(inner, `${key}-${i}`))}
        </div>
      );
    }
    if (entry.kind === "constant") {
      return (
        <div key={key} className="min-w-0 text-sm leading-5">
          <p className="font-medium text-gray-800">{entry.label}</p>
          <p className="break-words text-gray-700">{entry.value}</p>
        </div>
      );
    }
    if (entry.kind === "value") return <div key={key}>{valueField(entry.presentation.label)}</div>;

    const { steps, param, presentation, overlay } = entry;
    const value = valueAt(values, positionSteps(steps)) ?? emptyValue(param);
    const onChange = (next: FormValue) =>
      setValues((current) =>
        clearAmountsOfChangedTokens(link.items, current, withValueAt(current, steps, next), ctx.address)
      );
    const problems = refused.filter((other) => isAt(steps, other));
    const errors = problems.map((problem, i) => (
      <FieldError key={i} id={`${fn.id}-${key}-refused-${i}`} message={problem.message} />
    ));
    // NatSpec @param notes belong to the arguments of the function, not to the fields of a struct
    const doc = steps.length === 1 ? fn.paramDocs[fn.inputs[steps[0]].name] : undefined;
    const described = (leaf: Presentation, props: FieldProps) => (
      <DescribedField
        {...props}
        presentation={leaf}
        token={tokenAddressOf(leaf, values, ctx.address)}
        tokenInput={leaf.token && "steps" in leaf.token ? labelAt(leaf.token.steps) : undefined}
        chainId={ctx.chainId}
        // A number of an ERC-721 contract is a token id, not an amount
        notAmount={source === "erc721"}
      />
    );
    if (arrayOf(param.type) || param.type === "tuple") {
      return (
        <div key={key}>
          <ParamField
            param={param}
            value={value}
            onChange={onChange}
            doc={doc}
            label={presentation.described ? presentation.label : undefined}
            fallbackName={presentation.label}
            renderLeaf={
              overlay
                ? (at, props) => {
                    const leaf = overlay.get(at);
                    if (!leaf) return undefined;
                    // The elements of a list share one descriptor label: add the position ("Path 1", "Path 2")
                    const numbered =
                      at.endsWith("[]") && props.index !== undefined
                        ? { ...leaf, label: `${leaf.label} ${props.index + 1}` }
                        : leaf;
                    return described(numbered, props);
                  }
                : undefined
            }
            defaultOpen={param.type === "tuple" && fn.inputs.length === 1 && steps.length === 1}
          />
          {errors}
        </div>
      );
    }
    return (
      <div key={key}>
        {described(presentation, { param, value, onChange, doc })}
        {errors}
      </div>
    );
  };

  return (
    <>
      {link.items.map((entry, i) => item(entry, String(i)))}
      {fn.mutability === "payable" && !link.hasValue && valueField()}
      {noInput.length > 0 && (
        <div className="rounded-md border border-yellow-200 bg-yellow-50 px-3 py-2 text-sm text-yellow-900">
          The clear signing SDK does not accept these inputs: {noInput.map((value) => value.message).join("; ")}. Turn
          off Clear Signing to use the ABI form.
        </div>
      )}
      <SourceNote source={source} />
    </>
  );
}
