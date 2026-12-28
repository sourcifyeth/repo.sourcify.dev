/**
 * Links an input model of the clear signing SDK (one function of an ERC-7730 descriptor) to a function of the
 * verified ABI. The model says how each input looks (label, format, order). The values stay in the form of the
 * ABI (see abi.ts), so both forms of a function share one set of values and one encoder.
 *
 * The link is by argument position: the descriptor's names can differ from the names of the verified ABI.
 * The SDK gives the parsed arguments of the descriptor (`model.inputs`), the positions that a path names
 * (`resolveInputPath`), and which inputs it added itself (`appended`). This module walks the page's own ABI and
 * form values with those positions.
 * If anything does not fit (signature, a path, an input that the model does not show), there is no link,
 * and the function keeps its ABI form.
 */
import {
  type InputField,
  type InputFieldGroup,
  type InputModel,
  type InputParameter,
  type InputPathStep,
  resolveInputPath,
} from "@ethereum-sourcify/clear-signing/builder";
import { type AbiParam, type Fn, type FormValue, arrayOf, canonicalType, elementParam } from "../abi";

/** Where the token of a `tokenAmount` field is. */
export type TokenRef =
  /** The contract itself (`@.to`) */
  | { kind: "contract" }
  | { kind: "constant"; address: string }
  /** The address is the value of another input */
  | { kind: "input"; steps: InputPathStep[] }
  /** A map of the descriptor, with another input as the key */
  | { kind: "map"; steps: InputPathStep[]; values: Record<string, string> };

/** How one input looks in the descriptor form. */
export interface Presentation {
  label: string;
  /** False for an input that the descriptor does not describe: the label is then the name of the ABI */
  described: boolean;
  format?: string;
  /** `enum`: raw value → label */
  options?: Record<string, string>;
  /** `unit`: decimal places and the unit text, e.g. 4 and "%" */
  decimals?: number;
  base?: string;
  /** `tokenAmount`: where the token is; null if the page cannot find it */
  token?: TokenRef | null;
  /** `tokenAmount`: token addresses that mean the native currency of the chain */
  nativeAddresses?: string[];
  /** `tokenAmount`, `amount`: at or above this value a wallet shows `message` ("Unlimited") */
  threshold?: string;
  message?: string;
  /** `date`: "timestamp" (default) or "blockheight" */
  encoding?: string;
}

export type LinkedItem =
  /**
   * One input of the function, or a part of one, at `steps`: the positions from the arguments down through the
   * structs ([0, 4]: field 4 of argument 0). `param` is the ABI parameter there: a single value, or a whole
   * struct or list. `overlay`: for a list, how the values inside each element look.
   */
  | { kind: "input"; steps: number[]; param: AbiParam; presentation: Presentation; overlay?: Overlay }
  /** The native value of the transaction (`@.value`) */
  | { kind: "value"; presentation: Presentation }
  /** A fixed text of the descriptor; it takes no input */
  | { kind: "constant"; label: string; value: string }
  | { kind: "group"; label?: string; items: LinkedItem[] };

/** Presentations of the values inside a struct or list, by their steps from that value ("[].1"). */
export type Overlay = Map<string, Presentation>;

export interface LinkedModel {
  model: InputModel;
  /** The descriptor's short text for the function, e.g. "Approve" */
  intent?: string;
  /** The descriptor's own names and types of the arguments, for the SDK's encoder */
  inputs: InputParameter[];
  /** In the display order of the descriptor */
  items: LinkedItem[];
  /** True if the model has a field for the native value */
  hasValue: boolean;
}

/**
 * The intent as one line. A descriptor can give it as a text ("Approve") or as several named parts
 * ({ "Native Staking": "Withdraw", Rewards: "Consensus" }), which become "Native Staking: Withdraw, Rewards: Consensus".
 */
export function intentText(intent: string | Record<string, string> | undefined): string | undefined {
  const text =
    typeof intent === "string"
      ? intent
      : Object.entries(intent ?? {})
          .map(([name, value]) => `${name}: ${value}`)
          .join(", ");
  return text.trim() || undefined;
}

/* ---------------------------------------------------------------- steps */

/** Positions as steps: [0, 4] → field 4 of argument 0. */
export const positionSteps = (positions: number[]): InputPathStep[] =>
  positions.map((position) => ({ kind: "parameter", position }));

/** True if the steps begin with these positions: the value at the steps is the input at the positions, or inside it. */
export function startsAt(steps: InputPathStep[], positions: number[]): boolean {
  return positions.every((position, i) => {
    const step = steps[i];
    return step?.kind === "parameter" && step.position === position;
  });
}

/**
 * "0.4", "[].1", "2.[-1]": a text key for a list of steps. The form (ParamField) names the place of a value
 * inside a list in the same way.
 */
export const stepsKey = (steps: InputPathStep[]) =>
  steps
    .map((step) =>
      step.kind === "parameter"
        ? String(step.position)
        : step.kind === "element"
          ? step.index === undefined
            ? "[]"
            : `[${step.index}]`
          : "[:]"
    )
    .join(".");

/**
 * True if no two arguments, and no two components of one struct, have the same name. The page checks this
 * itself: the SDK resolves a name to the first parameter with that name, so a path could never reach the second.
 */
export function hasUniqueNames(params: InputParameter[]): boolean {
  const names = new Set(params.map((param) => param.name));
  if (names.size !== params.length) return false;
  return params.every((param) => !param.components || hasUniqueNames(param.components));
}

/**
 * `transfer(address,uint256)` from the descriptor's signature: the name before "(" and the canonical types of the
 * parsed arguments. The page compares it with the signature of the verified function, because the same selector
 * with other types is a selector collision or a broken descriptor. Null if the text has no function name.
 */
export function canonicalSignature(model: Pick<InputModel, "signature" | "inputs">): string | null {
  const name = model.signature.slice(0, Math.max(0, model.signature.indexOf("("))).trim();
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) return null;
  return `${name}(${model.inputs.map(canonicalType).join(",")})`;
}

/* ------------------------------------------------------------ value access */

// These walk the page's own ABI and form values; the SDK knows only the descriptor's side.

/** The ABI parameter at the steps. A step into a list gives the parameter of one element. */
export function paramAt(inputs: AbiParam[], steps: InputPathStep[]): AbiParam | null {
  let scope: AbiParam[] | undefined = inputs;
  let param: AbiParam | null = null;
  for (const step of steps) {
    if (step.kind === "parameter") {
      if (param) {
        if (param.type !== "tuple") return null;
        scope = param.components;
      }
      param = scope?.[step.position] ?? null;
      if (!param) return null;
    } else if (step.kind === "element") {
      if (!param || !arrayOf(param.type)) return null;
      param = elementParam(param);
    } else {
      // A byte slice is a part of a value, not a parameter
      return null;
    }
  }
  return param;
}

/** The form value at the steps. "Each element" of a list and a byte slice are not a single value: undefined. */
export function valueAt(values: FormValue[], steps: InputPathStep[]): FormValue | undefined {
  let current: FormValue | undefined = values;
  for (const step of steps) {
    if (!Array.isArray(current)) return undefined;
    if (step.kind === "parameter") current = current[step.position];
    else if (step.kind === "element" && step.index !== undefined) current = current.at(step.index);
    else return undefined;
  }
  return current;
}

/** A copy of the form values with the value at the positions replaced. */
export function withValueAt(values: FormValue[], steps: number[], next: FormValue): FormValue[] {
  const [head, ...rest] = steps;
  return values.map((value, i) =>
    i !== head ? value : rest.length === 0 ? next : withValueAt(Array.isArray(value) ? value : [], rest, next)
  );
}

/* ------------------------------------------------------------------- link */

const lower = (value: unknown) => (typeof value === "string" ? value.toLowerCase() : undefined);

/**
 * The steps of a path that names one whole value: a struct field, or one element of a list (`path.[-1]`).
 * Null for a path that names nothing, for "each element" of a list, and for a byte slice of a value.
 */
function singleValueSteps(inputs: InputParameter[], path: string): InputPathStep[] | null {
  const steps = resolveInputPath(inputs, path);
  if (!steps) return null;
  const single = steps.every(
    (step) => step.kind === "parameter" || (step.kind === "element" && step.index !== undefined)
  );
  return single ? steps : null;
}

function tokenRef(field: InputField, inputs: InputParameter[]): TokenRef | null {
  const params = field.params ?? {};
  if (typeof params.tokenPath === "string") {
    if (params.tokenPath === "@.to") return { kind: "contract" };
    if (params.tokenPath.startsWith("@.")) return null;
    const steps = singleValueSteps(inputs, params.tokenPath);
    return steps ? { kind: "input", steps } : null;
  }
  const token = params.token;
  if (typeof token === "string") return { kind: "constant", address: token };
  if (token && typeof token === "object" && "keyPath" in token) {
    if (token.keyPath.startsWith("@.")) return null;
    const steps = singleValueSteps(inputs, token.keyPath);
    if (!steps) return null;
    const values = Object.fromEntries(
      Object.entries(token.values).flatMap(([key, value]) =>
        typeof value === "string" ? [[key.toLowerCase(), value]] : []
      )
    );
    return { kind: "map", steps, values };
  }
  return null;
}

function presentationOf(field: InputField, inputs: InputParameter[], abiName: string | undefined): Presentation {
  const params = field.params ?? {};
  // A field that a wallet hides (`visible: "never"`, here `hidden`) is a normal field of this form, on purpose.
  // A wallet can hide it because the value is already in the calldata. Here the user must type every value, and
  // a required field in a collapsed group would make it hard to see why Write is off.
  // The SDK appends each input that no descriptor field covers, and marks it. Such an input has the descriptor's
  // argument name as its label; the form shows the name of the verified ABI.
  const described = !field.appended;
  const native = params.nativeCurrencyAddress;
  return {
    label: described ? field.label : abiName || field.label,
    described,
    ...(field.format ? { format: field.format } : {}),
    ...(field.options ? { options: field.options } : {}),
    ...(typeof params.decimals === "number" ? { decimals: params.decimals } : {}),
    ...(typeof params.base === "string" ? { base: params.base } : {}),
    ...(field.format === "tokenAmount" ? { token: tokenRef(field, inputs) } : {}),
    ...(native
      ? { nativeAddresses: (Array.isArray(native) ? native : [native]).flatMap((address) => lower(address) ?? []) }
      : {}),
    ...(params.threshold !== undefined ? { threshold: String(params.threshold) } : {}),
    ...(typeof params.message === "string" ? { message: params.message } : {}),
    ...(typeof params.encoding === "string" ? { encoding: params.encoding } : {}),
  };
}

/** The values that a form must show: every single value and every list, outside of lists, by its steps. */
function formUnits(inputs: AbiParam[], prefix: number[] = []): number[][] {
  return inputs.flatMap((param, i) => {
    const steps = [...prefix, i];
    if (param.type === "tuple" && (param.components?.length ?? 0) > 0) return formUnits(param.components!, steps);
    return [steps];
  });
}

const startsWith = (steps: number[], prefix: number[]) => prefix.every((step, i) => steps[i] === step);

/**
 * The model linked to the function, or null if they do not fit. Null means "use the ABI form".
 * The caller matches model and function by selector first.
 */
export function linkModel(model: InputModel, fn: Fn): LinkedModel | null {
  if (!hasUniqueNames(model.inputs)) return null;
  // The same selector with other types is a selector collision, or a broken descriptor
  if (canonicalSignature(model) !== fn.signature) return null;

  const roots = new Map<string, Extract<LinkedItem, { kind: "input" }>>();
  const shown: number[][] = [];
  let hasValue = false;
  let failed = false;

  const itemOf = (field: InputField): LinkedItem | null => {
    if (field.path === undefined) {
      return field.constant === undefined
        ? null
        : { kind: "constant", label: field.label, value: String(field.constant) };
    }
    if (field.path === "@.value") {
      // A descriptor can name the value of a function that takes none: nothing to enter then
      if (fn.mutability !== "payable" || hasValue) return null;
      hasValue = true;
      return { kind: "value", presentation: presentationOf(field, model.inputs, undefined) };
    }
    const steps = field.path.startsWith("@.") ? undefined : resolveInputPath(model.inputs, field.path);
    // A field is a whole value, or a part of each element of a list. One fixed element (`list.[0]`) and a byte
    // slice are not inputs of the form.
    if (
      !steps ||
      steps.some((step) => step.kind === "slice" || (step.kind === "element" && step.index !== undefined))
    ) {
      failed = true;
      return null;
    }
    const firstList = steps.findIndex((step) => step.kind === "element");
    const root = firstList < 0 ? steps : steps.slice(0, firstList);
    // Before the first list, every step is a position
    const rootSteps = root.flatMap((step) => (step.kind === "parameter" ? [step.position] : []));
    const param = paramAt(fn.inputs, root);
    const leaf = paramAt(fn.inputs, steps);
    if (!param || !leaf) {
      failed = true;
      return null;
    }
    const presentation = presentationOf(field, model.inputs, leaf.name);
    if (firstList < 0) {
      shown.push(rootSteps);
      return { kind: "input", steps: rootSteps, param, presentation };
    }
    // A value inside a list: the list is one input with add and remove, and this field describes a part of each element.
    // A token that is another value of the same element cannot be found from here: the field then takes the raw number.
    const inner: Presentation =
      presentation.token && (presentation.token.kind === "input" || presentation.token.kind === "map")
        ? { ...presentation, token: null }
        : presentation;
    const key = stepsKey(root);
    const existing = roots.get(key);
    if (existing) {
      existing.overlay!.set(stepsKey(steps.slice(firstList)), inner);
      return null;
    }
    const list: Extract<LinkedItem, { kind: "input" }> = {
      kind: "input",
      steps: rootSteps,
      param,
      presentation: { label: param.name || field.label, described: false },
      overlay: new Map([[stepsKey(steps.slice(firstList)), inner]]),
    };
    roots.set(key, list);
    shown.push(rootSteps);
    return list;
  };

  const isGroup = (item: InputField | InputFieldGroup): item is InputFieldGroup => "fields" in item;
  const items: LinkedItem[] = [];
  for (const entry of model.fields) {
    if (isGroup(entry)) {
      const inner = entry.fields.flatMap((field) => itemOf(field) ?? []);
      if (inner.length > 0) items.push({ kind: "group", ...(entry.label ? { label: entry.label } : {}), items: inner });
    } else {
      const item = itemOf(entry);
      if (item) items.push(item);
    }
  }
  if (failed) return null;

  // Every value of the function must be in the form exactly once: a form that hides an input cannot be filled
  for (const unit of formUnits(fn.inputs)) {
    if (shown.filter((steps) => startsWith(unit, steps)).length !== 1) return null;
  }

  const intent = intentText(model.intent);
  return {
    model,
    ...(intent ? { intent } : {}),
    inputs: model.inputs,
    items: tokenInputsFirst(items),
    hasValue,
  };
}

/**
 * Puts the inputs that hold a token address before the other inputs. An amount field needs the decimals of
 * its token: if the token is another input ("tokenIn"), the user must fill that input first. A descriptor
 * often lists the amount first (the order a wallet shows), so the form moves the token inputs to the top.
 * The other inputs keep the order of the descriptor. Inside a group, the same rule holds for the group.
 */
export function tokenInputsFirst(items: LinkedItem[]): LinkedItem[] {
  const tokenPaths: InputPathStep[][] = [];
  const collect = (list: LinkedItem[]) => {
    for (const item of list) {
      if (item.kind === "group") collect(item.items);
      else if (item.kind === "input") {
        const token = item.presentation.token;
        if (token && (token.kind === "input" || token.kind === "map")) tokenPaths.push(token.steps);
      }
    }
  };
  collect(items);
  if (tokenPaths.length === 0) return items;
  // An input holds the token if the token's path starts with the input's own steps
  const holdsToken = (item: LinkedItem) =>
    item.kind === "input" && tokenPaths.some((path) => startsAt(path, item.steps));
  const order = (list: LinkedItem[]): LinkedItem[] => {
    const inner = list.map((item) => (item.kind === "group" ? { ...item, items: order(item.items) } : item));
    return [...inner.filter(holdsToken), ...inner.filter((item) => !holdsToken(item))];
  };
  return order(items);
}

/** The linked model of each function that has one, by function id. Model and function match by selector. */
export function linkModels(models: InputModel[], functions: Fn[]): Map<string, LinkedModel> {
  const bySelector = new Map(models.map((model) => [model.selector.toLowerCase(), model]));
  const linked = new Map<string, LinkedModel>();
  for (const fn of functions) {
    const model = fn.kind === "function" ? bySelector.get(fn.selector.toLowerCase()) : undefined;
    const link = model ? linkModel(model, fn) : null;
    if (link) linked.set(fn.id, link);
  }
  return linked;
}

/**
 * The token address of a `tokenAmount` field with the current form values, in lower case.
 * "native" for the chain's own currency. Null if the address is not known yet.
 */
export function tokenAddressOf(
  presentation: Presentation,
  values: FormValue[],
  contract: string
): string | "native" | null {
  const ref = presentation.token;
  if (!ref) return null;
  let address: string | undefined;
  if (ref.kind === "contract") address = contract;
  else if (ref.kind === "constant") address = ref.address;
  else {
    const value = valueAt(values, ref.steps);
    const text = typeof value === "string" ? value.trim().toLowerCase() : "";
    address = ref.kind === "input" ? text : ref.values[text];
  }
  if (!address || !/^0x[0-9a-fA-F]{40}$/.test(address)) return null;
  const normal = address.toLowerCase();
  return presentation.nativeAddresses?.includes(normal) ? "native" : normal;
}

/**
 * The new form values after an edit: an amount loses its value if the edit changes its token. "1" typed for a
 * token with 18 decimals is another raw number than "1" of a token with 6 decimals, and the page must not turn
 * one amount into another one. The edited input itself keeps its new value.
 */
export function clearAmountsOfChangedTokens(
  items: LinkedItem[],
  before: FormValue[],
  after: FormValue[],
  contract: string
): FormValue[] {
  let result = after;
  for (const item of items) {
    if (item.kind === "group") result = clearAmountsOfChangedTokens(item.items, before, result, contract);
    if (item.kind !== "input") continue;
    const token = item.presentation.token;
    if (!token || (token.kind !== "input" && token.kind !== "map")) continue;
    const was = tokenAddressOf(item.presentation, before, contract);
    if (was !== null && was !== tokenAddressOf(item.presentation, after, contract))
      result = withValueAt(result, item.steps, "");
  }
  return result;
}
