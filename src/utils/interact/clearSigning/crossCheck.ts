/**
 * The second encoder. viem builds the calldata from the verified ABI. The clear signing SDK builds it again
 * from the descriptor's own signature. The page sends only if both give the same bytes.
 *
 * This guards against a bug in one of the two encoders. It does not guard against a wrong descriptor: both encode
 * the same values, with a signature that `linkModel` already compared with the verified ABI.
 */
import type { BuildInputError, InputModel } from "@ethereum-sourcify/clear-signing/builder";
import { type AbiParam, type FormValue, arrayOf, elementParam } from "../abi";
import { type PathStep, type SigParam, resolvePath } from "./signature";

type BuildCalldata = (
  model: InputModel,
  values: Record<string, unknown>
) => { data: string } | { errors: BuildInputError[] };

function toSdkValue(sig: SigParam, param: AbiParam, value: FormValue | undefined): unknown {
  if (arrayOf(param.type)) {
    const element = elementParam(param);
    const inner: SigParam = { ...sig, dims: sig.dims.slice(0, -1) };
    return (Array.isArray(value) ? value : []).map((item) => toSdkValue(inner, element, item));
  }
  if (param.type === "tuple") {
    const fields = Array.isArray(value) ? value : [];
    return Object.fromEntries(
      (sig.components ?? []).map((component, i) => [
        component.name,
        toSdkValue(component, (param.components ?? [])[i], fields[i]),
      ])
    );
  }
  if (param.type === "bool") return value === true;
  if (param.type === "string") return typeof value === "string" ? value : "";
  const text = String(value ?? "").trim();
  if (param.type === "bytes" && text === "") return "0x";
  return text;
}

/**
 * The form values in the shape that `buildCalldata` of the SDK takes: an object with the descriptor's argument
 * names; a struct is an object, a list is an array, numbers are decimal text.
 */
export function toSdkValues(inputs: SigParam[], params: AbiParam[], values: FormValue[]): Record<string, unknown> {
  return Object.fromEntries(inputs.map((sig, i) => [sig.name, toSdkValue(sig, params[i], values[i])]));
}

/** A value that the SDK does not accept. `steps`: where it is in the form; null if it belongs to no single input. */
export interface RefusedValue {
  steps: PathStep[] | null;
  message: string;
}

export type CrossCheck =
  | { status: "ok" }
  /** The SDK did not encode: it does not accept a value. Normal validation, shown at the input. */
  | { status: "refused"; values: RefusedValue[] }
  /** Both encoded, with different bytes. One of them is wrong: nothing may be sent. */
  | { status: "mismatch" };

/** Encodes the same values with the SDK and compares with the calldata of viem. */
export function crossCheck(
  model: InputModel,
  inputs: SigParam[],
  params: AbiParam[],
  values: FormValue[],
  viemCalldata: string,
  build: BuildCalldata
): CrossCheck {
  let result: ReturnType<BuildCalldata>;
  try {
    result = build(model, toSdkValues(inputs, params, values));
  } catch (error) {
    return {
      status: "refused",
      values: [{ steps: null, message: error instanceof Error ? error.message : String(error) }],
    };
  }
  if ("errors" in result) {
    return {
      status: "refused",
      values: result.errors.map((error) => ({
        steps: error.path ? resolvePath(inputs, error.path) : null,
        message: error.message,
      })),
    };
  }
  return { status: result.data.toLowerCase() === viemCalldata.toLowerCase() ? "ok" : "mismatch" };
}
