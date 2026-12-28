import { VyperStorageLayout, VyperStorageLayoutEntry, isVyperStorageLayoutEntry } from "../types/contract";

export interface VyperStorageLayoutRow extends VyperStorageLayoutEntry {
  /** The variable name. A variable of a module has the module names in front: `lib.counter`. */
  name: string;
  /** True if the compiled contract declares the variable itself, false if a module declares it. */
  isTopLevel: boolean;
}

/**
 * Returns one row per variable, sorted by slot. A Vyper layout nests the variables
 * of a module (`initializes: lib`) under the module name, and a module can
 * initialize other modules.
 */
export function flattenVyperStorageLayout(layout: VyperStorageLayout, prefix = ""): VyperStorageLayoutRow[] {
  const rows: VyperStorageLayoutRow[] = [];
  for (const [key, entry] of Object.entries(layout)) {
    const name = prefix + key;
    if (isVyperStorageLayoutEntry(entry)) {
      rows.push({ ...entry, name, isTopLevel: prefix === "" });
    } else if (entry && typeof entry === "object") {
      rows.push(...flattenVyperStorageLayout(entry, `${name}.`));
    }
  }
  return rows.sort((a, b) => a.slot - b.slot);
}
