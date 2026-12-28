import { describe, expect, it } from "vitest";
import { flattenVyperStorageLayout } from "./vyperStorageLayout";

// Output of Vyper 0.4.1 for a `main.vy` with `initializes: lib`
const storageLayout = {
  lib: { counter: { n_slots: 1, slot: 0, type: "uint256" } },
  owner: { n_slots: 1, slot: 1, type: "address" },
};
const transientStorageLayout = {
  "$.nonreentrant_key": { n_slots: 1, slot: 0, type: "nonreentrant lock" },
  lib: { lock: { n_slots: 1, slot: 1, type: "bool" } },
  scratch: { n_slots: 1, slot: 2, type: "uint256" },
};

describe("flattenVyperStorageLayout", () => {
  it("keeps a flat layout and sorts it by slot", () => {
    const rows = flattenVyperStorageLayout({
      b: { n_slots: 1, slot: 2, type: "uint256" },
      a: { n_slots: 2, slot: 0, type: "uint256[2]" },
    });
    expect(rows).toEqual([
      { name: "a", isTopLevel: true, n_slots: 2, slot: 0, type: "uint256[2]" },
      { name: "b", isTopLevel: true, n_slots: 1, slot: 2, type: "uint256" },
    ]);
  });

  it("puts the variables of a module in the rows, with the module name in front", () => {
    expect(flattenVyperStorageLayout(storageLayout)).toEqual([
      { name: "lib.counter", isTopLevel: false, n_slots: 1, slot: 0, type: "uint256" },
      { name: "owner", isTopLevel: true, n_slots: 1, slot: 1, type: "address" },
    ]);
  });

  it("handles a transient layout with a reentrancy lock and a module", () => {
    expect(flattenVyperStorageLayout(transientStorageLayout).map((row) => [row.slot, row.name, row.type])).toEqual([
      [0, "$.nonreentrant_key", "nonreentrant lock"],
      [1, "lib.lock", "bool"],
      [2, "scratch", "uint256"],
    ]);
  });

  it("handles a module that initializes another module", () => {
    const rows = flattenVyperStorageLayout({
      owner: { n_slots: 1, slot: 2, type: "address" },
      outer: {
        inner: { value: { n_slots: 1, slot: 0, type: "uint256" } },
        total: { n_slots: 1, slot: 1, type: "uint256" },
      },
    });
    expect(rows.map((row) => row.name)).toEqual(["outer.inner.value", "outer.total", "owner"]);
    expect(rows.map((row) => row.isTopLevel)).toEqual([false, false, true]);
  });

  it("reads a module variable with the name `slot` as a variable", () => {
    const rows = flattenVyperStorageLayout({
      lib: { slot: { n_slots: 1, slot: 0, type: "uint256" }, type: { n_slots: 1, slot: 1, type: "uint256" } },
    });
    expect(rows.map((row) => row.name)).toEqual(["lib.slot", "lib.type"]);
  });

  it("returns no rows for an empty layout or an empty module", () => {
    expect(flattenVyperStorageLayout({})).toEqual([]);
    expect(flattenVyperStorageLayout({ lib: {} })).toEqual([]);
  });
});
