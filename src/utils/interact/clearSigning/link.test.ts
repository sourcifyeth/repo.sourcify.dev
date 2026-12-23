import { describe, expect, it } from "vitest";
import {
  type InputField,
  type InputModel,
  type InputParameter,
  buildCalldata,
  getCalldataInputModels,
  resolveInputPath,
} from "@ethereum-sourcify/clear-signing/builder";
import { type AbiEntry, type Fn, type FormValue, emptyValue, encodeCall } from "../abi";
import { crossCheck, toSdkValues } from "./crossCheck";
import {
  AAVE_GATEWAY,
  ABIS,
  FORMATS,
  SEPOLIA_WETH,
  SWAP_ROUTER,
  USDC,
  USDT,
  WETH,
  functionOf,
  functionsOf,
  resolverOptions,
} from "./fixtures";
import {
  type LinkedItem,
  canonicalSignature,
  clearAmountsOfChangedTokens,
  hasUniqueNames,
  intentText,
  linkModel,
  linkModels,
  paramAt,
  positionSteps,
  startsAt,
  stepsKey,
  tokenAddressOf,
  valueAt,
  withValueAt,
} from "./link";

const modelsOf = async (chainId: number, address: string, standard?: "erc20" | "erc721") =>
  (
    await getCalldataInputModels(chainId, address, {
      descriptorResolverOptions: {
        ...resolverOptions,
        ...(standard ? { trustedTokens: { [chainId]: { [address]: standard } } } : {}),
      },
    })
  ).models ?? [];

const inputs = (items: LinkedItem[]) =>
  items.flatMap((item) => (item.kind === "input" ? [item] : item.kind === "group" ? inputsOfGroup(item.items) : []));
const inputsOfGroup = (items: LinkedItem[]): Array<Extract<LinkedItem, { kind: "input" }>> => inputs(items);
const SPENDER = "0x1234567890abcdef1234567890abcdef12345678";

/**
 * The SDK's model for a made-up descriptor with one function: the way to get the SDK's parsed inputs for any
 * signature. Without descriptor fields, the SDK appends every input.
 */
async function modelOf(signature: string, fields: Array<Record<string, unknown>> = []): Promise<InputModel> {
  const address = "0x00000000000000000000000000000000000a11ce";
  const descriptor = {
    context: { contract: { deployments: [{ chainId: 1, address }] } },
    metadata: { owner: "Test" },
    display: { formats: { [signature]: { intent: "Test", fields } } },
  };
  const { models, warnings } = await getCalldataInputModels(1, address, {
    descriptorResolverOptions: {
      type: "custom",
      resolver: {
        index: { calldataIndex: { [`eip155:1:${address}`]: "test.json" }, typedDataIndex: {} },
        fetchDescriptor: async () => descriptor as never,
      },
    },
  });
  if (!models?.[0]) throw new Error(`No model for ${signature}: ${JSON.stringify(warnings)}`);
  return models[0];
}

describe("linkModels", () => {
  it("links the USDT descriptor to an ABI with other argument names, by position", async () => {
    const linked = linkModels(await modelsOf(1, USDT), functionsOf(ABIS.token));
    // The descriptor covers transfer and approve; the other functions keep the ABI form
    expect([...linked.keys()].sort()).toEqual(["own:approve(address,uint256)", "own:transfer(address,uint256)"]);
    const approve = linked.get("own:approve(address,uint256)")!;
    expect(approve.intent).toBe("Approve");
    expect(inputs(approve.items).map((item) => [item.presentation.label, item.steps, item.param.name])).toEqual([
      ["Spender", [0], "spender"],
      ["Amount", [1], "amount"],
    ]);
    const amount = inputs(approve.items)[1].presentation;
    expect(amount.format).toBe("tokenAmount");
    expect(amount.token).toEqual({ kind: "contract" });
    expect(amount.threshold).toBe("0x8000000000000000000000000000000000000000000000000000000000000000");
    // The order is the order of the descriptor: transfer shows the amount first
    const transfer = linked.get("own:transfer(address,uint256)")!;
    expect(inputs(transfer.items).map((item) => item.presentation.label)).toEqual(["Amount", "To"]);
  });

  it("links fields inside a struct, and a token that is another input", async () => {
    const fn = functionOf(ABIS.router, "exactInputSingle");
    const linked = linkModels(await modelsOf(1, SWAP_ROUTER), [fn]).get(fn.id)!;
    const items = inputs(linked.items);
    // The inputs that hold a token address come first: the amounts need them. The rest keeps the descriptor's order.
    expect(items.map((item) => [item.presentation.label, item.steps])).toEqual([
      ["tokenIn", [0, 0]],
      ["tokenOut", [0, 1]],
      ["Send", [0, 4]],
      ["Minimum to Receive", [0, 5]],
      ["Uniswap fee", [0, 2]],
      ["Beneficiary", [0, 3]],
      ["Price Limit", [0, 6]],
    ]);
    expect(items[2].presentation.token).toEqual({ kind: "input", steps: positionSteps([0, 0]) });
    expect(items[4].presentation).toMatchObject({ format: "unit", decimals: 4, base: "%" });
    // Inputs that the descriptor does not describe keep the name of the ABI
    expect(items[0].presentation.described).toBe(false);
    // The descriptor has no field for the value of this payable function
    expect(linked.hasValue).toBe(false);

    const values: FormValue[] = [[WETH, USDC, "3000", SPENDER, "1", "0", "0"]];
    expect(tokenAddressOf(items[2].presentation, values, SWAP_ROUTER)).toBe(WETH.toLowerCase());
    expect(tokenAddressOf(items[3].presentation, values, SWAP_ROUTER)).toBe(USDC.toLowerCase());
    expect(tokenAddressOf(items[2].presentation, [["", USDC, "", "", "", "", ""]], SWAP_ROUTER)).toBeNull();
  });

  it("finds a token that is the first or last element of a list", async () => {
    const fn = functionOf(ABIS.router, "swapExactTokensForTokens");
    const linked = linkModels(await modelsOf(1, SWAP_ROUTER), [fn]).get(fn.id)!;
    const items = inputs(linked.items);
    expect(items.map((item) => [item.presentation.label, item.steps, item.param.type])).toEqual([
      // The list that holds the token addresses comes first
      ["path", [2], "address[]"],
      ["Amount to Send", [0], "uint256"],
      ["Minimum to Receive", [1], "uint256"],
      ["Recipient", [3], "address"],
    ]);
    const values: FormValue[] = ["1", "0", [WETH, USDT, USDC], SPENDER];
    expect(tokenAddressOf(items[1].presentation, values, SWAP_ROUTER)).toBe(WETH.toLowerCase());
    expect(tokenAddressOf(items[2].presentation, values, SWAP_ROUTER)).toBe(USDC.toLowerCase());
    expect(tokenAddressOf(items[2].presentation, ["1", "0", [], SPENDER], SWAP_ROUTER)).toBeNull();
  });

  it("links the native value, hidden fields, and the native currency as a token", async () => {
    const models = await modelsOf(1, AAVE_GATEWAY);
    const deposit = functionOf(ABIS.gateway, "depositETH");
    const linked = linkModels(models, [deposit]).get(deposit.id)!;
    expect(linked.intent).toBe("Supply");
    expect(linked.hasValue).toBe(true);
    expect(linked.items[0]).toMatchObject({ kind: "value", presentation: { label: "Amount to supply" } });
    // Fields that a wallet hides are normal inputs here: the function needs their values
    expect(inputs(linked.items).map((item) => [item.presentation.label, item.steps])).toEqual([
      ["Collateral recipient", [1]],
      ["Referral Code", [2]],
      ["Pool", [0]],
    ]);
    const repay = functionOf(ABIS.gateway, "repayETH");
    const amount = inputs(linkModels(models, [repay]).get(repay.id)!.items)[0].presentation;
    expect(amount.message).toBe("All");
    expect(tokenAddressOf(amount, ["", "", ""], AAVE_GATEWAY)).toBe("native");
  });

  it("links a function without arguments", async () => {
    const linked = linkModels(await modelsOf(11155111, SEPOLIA_WETH), functionsOf(ABIS.weth));
    expect(linked.get("own:deposit()")).toMatchObject({ intent: "Wrap", hasValue: true });
    expect(linked.get("own:withdraw(uint256)")!.items).toHaveLength(1);
  });

  it("makes a list one input, with the descriptor's labels inside each element", async () => {
    const fn = functionOf(ABIS.formats, "schedule");
    const linked = linkModels(await modelsOf(1, FORMATS), [fn]).get(fn.id)!;
    const items = inputs(linked.items);
    expect(items.map((item) => [item.presentation.label, item.steps])).toEqual([
      ["Start date", [0]],
      ["Lock time", [1]],
      ["Rate", [2]],
      ["Interest mode", [3]],
      ["At block", [4]],
      ["orders", [5]],
    ]);
    expect(items[3].presentation.options).toEqual({ "0": "Stable", "1": "Variable" });
    expect(items[4].presentation.encoding).toBe("blockheight");
    const overlay = items[5].overlay!;
    expect([...overlay.keys()].sort()).toEqual(["[].0", "[].1"]);
    expect(overlay.get("[].1")).toMatchObject({ label: "Order amount", format: "tokenAmount", token: null });
    expect(overlay.get("[].0")).toMatchObject({ label: "Order token" });
  });

  it("uses the generic templates for a token without a descriptor", async () => {
    const token = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
    const linked = linkModels(await modelsOf(11155111, token, "erc20"), functionsOf(ABIS.token));
    expect([...linked.values()].map((link) => link.intent).sort()).toEqual(["Approve", "Send"]);
    expect(await modelsOf(11155111, token)).toEqual([]);
  });

  it("gives no link if the model does not fit the function", () => {
    const fn = functionOf(ABIS.token, "approve");
    // A model as the SDK gives it: `inputs` are the parsed arguments of the signature
    const model = (signature: string, fields: InputField[], types = ["address", "uint256"]): InputModel => ({
      signature,
      selector: fn.selector,
      inputs: [...signature.matchAll(/ (\w+)[,)]/g)].map((match, i) => ({ name: match[1], type: types[i] })),
      fields,
    });
    const spender = { label: "Spender", path: "_spender", type: "address" };
    const value = { label: "Amount", path: "_value", type: "uint256" };
    expect(linkModel(model("approve(address _spender, uint256 _value)", [spender, value]), fn)).not.toBeNull();
    // Other types (a selector collision or a wrong descriptor)
    expect(
      linkModel(model("approve(address _spender, uint128 _value)", [spender, value], ["address", "uint128"]), fn)
    ).toBeNull();
    // An input that the model does not show: the form could not be filled
    expect(linkModel(model("approve(address _spender, uint256 _value)", [spender]), fn)).toBeNull();
    // The same input twice
    expect(linkModel(model("approve(address _spender, uint256 _value)", [spender, value, value]), fn)).toBeNull();
    // A path that names nothing, and names that are not unique
    expect(
      linkModel(model("approve(address _spender, uint256 _value)", [spender, { ...value, path: "nope" }]), fn)
    ).toBeNull();
    expect(linkModel(model("approve(address a, uint256 a)", [spender, value]), fn)).toBeNull();
    expect(linkModel(model("not a signature", [spender, value]), fn)).toBeNull();
  });
});

describe("value access", () => {
  const fn = functionOf(ABIS.router, "exactInputSingle");
  it("reads and replaces a value at its steps", () => {
    const values = fn.inputs.map(emptyValue);
    const next = withValueAt(values, [0, 4], "1000");
    expect(valueAt(next, positionSteps([0, 4]))).toBe("1000");
    expect(valueAt(values, positionSteps([0, 4]))).toBe("");
    expect(valueAt(next, positionSteps([0, 0]))).toBe("");
    const second = { kind: "parameter", position: 1 } as const;
    expect(valueAt(["1", ["a", "b"]], [second, { kind: "element", index: -1 }])).toBe("b");
    expect(valueAt(["1", []], [second, { kind: "element", index: 0 }])).toBeUndefined();
    // "Each element" of a list and a byte slice are not one value
    expect(valueAt(["1", ["a", "b"]], [second, { kind: "element" }])).toBeUndefined();
    expect(
      valueAt(
        ["0x1234"],
        [
          { kind: "parameter", position: 0 },
          { kind: "slice", start: 0, end: 1 },
        ]
      )
    ).toBeUndefined();
    expect(paramAt(fn.inputs, positionSteps([0, 4]))!.name).toBe("amountIn");
    expect(
      paramAt(functionOf(ABIS.formats, "schedule").inputs, [
        { kind: "parameter", position: 5 },
        { kind: "element" },
        second,
      ])!.name
    ).toBe("amount");
    expect(paramAt(fn.inputs, positionSteps([3]))).toBeNull();
    expect(
      paramAt(fn.inputs, [
        { kind: "parameter", position: 0 },
        { kind: "slice", start: 0 },
      ])
    ).toBeNull();
  });
});

describe("the descriptor's side: what the page still checks itself", () => {
  const SWAP =
    "exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params)";

  it("builds the canonical signature from the SDK's parsed inputs, to compare it with the verified ABI", async () => {
    expect(canonicalSignature(await modelOf("transfer(address _to, uint256 _value)"))).toBe(
      "transfer(address,uint256)"
    );
    expect(canonicalSignature(await modelOf(SWAP))).toBe(
      "exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))"
    );
    expect(
      canonicalSignature(await modelOf("f((address token, uint256[2][] amounts)[] orders, bytes32[4] proof)"))
    ).toBe("f((address,uint256[2][])[],bytes32[4])");
    expect(canonicalSignature(await modelOf("deposit()"))).toBe("deposit()");
    // A text without a function name is no signature
    expect(canonicalSignature({ signature: "(address)", inputs: [{ name: "a", type: "address" }] })).toBeNull();
    expect(canonicalSignature({ signature: "not a signature", inputs: [] })).toBeNull();
  });

  it("finds repeated names: the SDK would resolve a path to the first one only", () => {
    const a: InputParameter = { name: "a", type: "address" };
    expect(hasUniqueNames([a, { name: "b", type: "uint256" }])).toBe(true);
    expect(hasUniqueNames([a, { name: "a", type: "uint256" }])).toBe(false);
    expect(hasUniqueNames([{ name: "s", type: "tuple", components: [a, { name: "a", type: "uint256" }] }])).toBe(false);
  });

  it("names the place of a value as the form does, from the SDK's steps", async () => {
    const lists = (await modelOf("f((address token, uint256 amount)[] orders, address[] path, address to)")).inputs;
    const swap = (await modelOf(SWAP)).inputs;
    expect(stepsKey(resolveInputPath(swap, "params.amountIn")!)).toBe("0.4");
    expect(stepsKey(resolveInputPath(lists, "orders.[].amount")!)).toBe("0.[].1");
    expect(stepsKey(resolveInputPath(lists, "orders.[].amount")!.slice(1))).toBe("[].1");
    expect(stepsKey(resolveInputPath(lists, "path.[-1]")!)).toBe("1.[-1]");
    expect(startsAt(resolveInputPath(lists, "path.[-1]")!, [1])).toBe(true);
    expect(startsAt(resolveInputPath(lists, "path.[-1]")!, [0])).toBe(false);
    expect(startsAt(resolveInputPath(swap, "params.amountIn")!, [0, 4])).toBe(true);
    expect(startsAt(resolveInputPath(swap, "params.amountIn")!, [0, 4, 0])).toBe(false);
  });

  it("does not take one element of a list, or a byte slice, as an input or as the place of a token", async () => {
    const abi = [
      {
        type: "function",
        name: "f",
        inputs: [
          { type: "address[]", name: "route" },
          { type: "bytes", name: "packed" },
          { type: "uint256", name: "amount" },
        ],
        outputs: [],
      },
    ];
    const fn = functionsOf(abi)[0];
    const signature = "f(address[] path, bytes data, uint256 amount)";
    const amount = (params: Record<string, unknown>) => ({
      path: "amount",
      label: "Amount",
      format: "tokenAmount",
      params,
    });
    const tokenOf = async (params: Record<string, unknown>) => {
      const linked = linkModel(await modelOf(signature, [amount(params)]), fn)!;
      return inputs(linked.items).find((item) => item.presentation.label === "Amount")!.presentation.token;
    };
    // One element of a list is one value: the token can be there
    expect(await tokenOf({ tokenPath: "path.[-1]" })).toEqual({
      kind: "input",
      steps: [
        { kind: "parameter", position: 0 },
        { kind: "element", index: -1 },
      ],
    });
    // Each element of a list, and a slice of bytes, are not one address: the amount takes the raw number
    expect(await tokenOf({ tokenPath: "path.[]" })).toBeNull();
    expect(await tokenOf({ tokenPath: "data.[-20:]" })).toBeNull();
    expect(await tokenOf({ tokenPath: "nope" })).toBeNull();
  });
});

describe("the two encoders", () => {
  const cases: Array<{ name: string; chainId: number; address: string; fn: Fn; values: FormValue[] }> = [
    {
      name: "USDT approve",
      chainId: 1,
      address: USDT,
      fn: functionOf(ABIS.token, "approve"),
      values: [SPENDER, "1500000"],
    },
    {
      name: "exactInputSingle (a struct)",
      chainId: 1,
      address: SWAP_ROUTER,
      fn: functionOf(ABIS.router, "exactInputSingle"),
      values: [[WETH, USDC, "3000", SPENDER, "1000000000000000", "0", "0"]],
    },
    {
      name: "swapExactTokensForTokens (a list)",
      chainId: 1,
      address: SWAP_ROUTER,
      fn: functionOf(ABIS.router, "swapExactTokensForTokens"),
      values: ["1000000", "0x0", [WETH, USDT, USDC], SPENDER],
    },
    {
      name: "depositETH",
      chainId: 1,
      address: AAVE_GATEWAY,
      fn: functionOf(ABIS.gateway, "depositETH"),
      values: ["0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2", SPENDER, "0"],
    },
    { name: "deposit()", chainId: 11155111, address: SEPOLIA_WETH, fn: functionOf(ABIS.weth, "deposit"), values: [] },
    {
      name: "schedule (a list of structs)",
      chainId: 1,
      address: FORMATS,
      fn: functionOf(ABIS.formats, "schedule"),
      values: [
        "1795687200",
        "5400",
        "250",
        "1",
        "21000000",
        [
          [USDT, "1500000"],
          [USDC, "7"],
        ],
      ],
    },
  ];

  for (const { name, chainId, address, fn, values } of cases) {
    it(`give the same calldata: ${name}`, async () => {
      const linked = linkModels(await modelsOf(chainId, address), [fn]).get(fn.id)!;
      const calldata = encodeCall(fn, values)!;
      expect(crossCheck(linked.model, linked.inputs, fn.inputs, values, calldata, buildCalldata)).toEqual({
        status: "ok",
      });
    });
  }

  it("uses the descriptor's names for the SDK, also for arguments without a name", async () => {
    const fn = functionOf(ABIS.token, "approve");
    const linked = linkModels(await modelsOf(1, USDT), [fn]).get(fn.id)!;
    expect(toSdkValues(linked.inputs, fn.inputs, [SPENDER, "5"])).toEqual({ _spender: SPENDER, _value: "5" });
    // depositETH: the verified ABI has no name for the first argument; the descriptor calls it `pool`
    const deposit = functionOf(ABIS.gateway, "depositETH");
    const gateway = linkModels(await modelsOf(1, AAVE_GATEWAY), [deposit]).get(deposit.id)!;
    expect(Object.keys(toSdkValues(gateway.inputs, deposit.inputs, ["", "", ""]))).toEqual([
      "pool",
      "onBehalfOf",
      "referralCode",
    ]);
  });

  it("takes a descriptor that writes `uint` for `uint256`", async () => {
    // Since SDK 0.5.0 the SDK reads `uint` as `uint256` before it hashes. Before, it gave such a key the selector
    // of "f(uint)", so the function got no clear signing form.
    const abi = [{ type: "function", name: "f", inputs: [{ type: "uint256", name: "value" }], outputs: [] }];
    const fn = functionsOf(abi)[0];
    const model = await modelOf("f(uint amount)", [{ path: "amount", label: "Amount", format: "raw" }]);
    expect(model.selector).toBe(fn.selector);
    expect(model.inputs).toEqual([{ name: "amount", type: "uint256" }]);
    const link = linkModels([model], [fn]).get(fn.id)!;
    expect(inputs(link.items).map((item) => [item.presentation.label, item.steps])).toEqual([["Amount", [0]]]);
    expect(crossCheck(model, link.inputs, fn.inputs, ["1"], encodeCall(fn, ["1"])!, buildCalldata)).toEqual({
      status: "ok",
    });
  });

  it("gives the same calldata for nested lists, fixed lists, and arguments without a name", async () => {
    const id = `0x${"ab".repeat(32)}`;
    const cases: Array<[string, AbiEntry["inputs"], FormValue[]]> = [
      [
        "f(uint256[2] pair, int256 delta, bool flag, string note, bytes4 sel, bytes data, address[] list)",
        [
          { type: "uint256[2]", name: "pair" },
          { type: "int256", name: "delta" },
          { type: "bool", name: "flag" },
          { type: "string", name: "note" },
          { type: "bytes4", name: "sel" },
          { type: "bytes", name: "data" },
          { type: "address[]", name: "list" },
        ],
        [["1", "2"], "-5", true, "héllo", "0x12345678", "", []],
      ],
      [
        "g((address, uint256 x) y, uint256)",
        [
          {
            type: "tuple",
            name: "y",
            components: [
              { type: "address", name: "" },
              { type: "uint256", name: "x" },
            ],
          },
          { type: "uint256", name: "" },
        ],
        [[SPENDER, "7"], "9"],
      ],
      [
        "h(uint256 amount, (uint8 kind, (bytes32 id, int24 tick)[] items)[2] groups)",
        [
          { type: "uint256", name: "amount" },
          {
            type: "tuple[2]",
            name: "groups",
            components: [
              { type: "uint8", name: "kind" },
              {
                type: "tuple[]",
                name: "items",
                components: [
                  { type: "bytes32", name: "id" },
                  { type: "int24", name: "tick" },
                ],
              },
            ],
          },
        ],
        [
          "0x10",
          [
            ["1", [[id, "-100"]]],
            ["2", []],
          ],
        ],
      ],
    ];
    for (const [signature, inputs, values] of cases) {
      const fn = functionsOf([{ type: "function", name: signature[0], inputs, outputs: [] }])[0];
      // The SDK's own parse of the signature gives the names for its encoder
      const model = await modelOf(signature);
      const check = crossCheck(model, model.inputs, fn.inputs, values, encodeCall(fn, values)!, buildCalldata);
      expect(check, signature).toEqual({ status: "ok" });
    }
  });

  it("tells different calldata (an alarm) from values that the SDK refuses (normal validation)", async () => {
    const fn = functionOf(ABIS.token, "approve");
    const linked = linkModels(await modelsOf(1, USDT), [fn]).get(fn.id)!;
    const values: FormValue[] = [SPENDER, "1500000"];
    const calldata = encodeCall(fn, values)!;
    const check = (build: Parameters<typeof crossCheck>[5], data = calldata) =>
      crossCheck(linked.model, linked.inputs, fn.inputs, values, data, build);
    expect(check(() => ({ data: calldata.slice(0, -1) + "1" }))).toEqual({ status: "mismatch" });
    expect(check(buildCalldata, calldata.slice(0, -2) + "00")).toEqual({ status: "mismatch" });
    const refused = (path: string) => check(() => ({ errors: [{ path, code: "OUT_OF_RANGE", message: "Too large" }] }));
    // The message goes to the input that the SDK names; an error on the whole call belongs to no input
    expect(refused("_value")).toEqual({
      status: "refused",
      values: [{ steps: positionSteps([1]), message: "Too large" }],
    });
    expect(refused("")).toEqual({ status: "refused", values: [{ steps: null, message: "Too large" }] });
    expect(crossCheck(linked.model, linked.inputs, fn.inputs, ["0x12", "1"], calldata, buildCalldata)).toMatchObject({
      status: "refused",
      values: [{ steps: positionSteps([0]), message: "Address must be 20 bytes" }],
    });
    expect(
      check(() => {
        throw new Error("boom");
      })
    ).toEqual({ status: "refused", values: [{ steps: null, message: "boom" }] });
    // The case of the hex digits does not matter
    expect(check(() => ({ data: calldata.toUpperCase().replace("0X", "0x") }))).toEqual({ status: "ok" });
  });
});

describe("intentText", () => {
  it("shows a text, and the parts of a structured intent in one line", () => {
    expect(intentText(" Approve ")).toBe("Approve");
    expect(intentText({ "Native Staking": "Withdraw", Rewards: "Consensus" })).toBe(
      "Native Staking: Withdraw, Rewards: Consensus"
    );
    for (const nothing of [undefined, "", "  ", {}]) expect(intentText(nothing)).toBeUndefined();
  });
});

describe("clearAmountsOfChangedTokens", () => {
  it("clears only the amounts whose token changes", async () => {
    const fn = functionOf(ABIS.router, "exactInputSingle");
    const { items } = linkModels(await modelsOf(1, SWAP_ROUTER), [fn]).get(fn.id)!;
    const before: FormValue[] = [[WETH, USDC, "3000", SPENDER, "1000000000000000000", "2500000", "0"]];
    const withTokenIn = (token: string) =>
      clearAmountsOfChangedTokens(items, before, withValueAt(before, [0, 0], token), SWAP_ROUTER);
    // 1 WETH must not become 1,000,000,000,000 USDC
    expect(withTokenIn(USDC)).toEqual([[USDC, USDC, "3000", SPENDER, "", "2500000", "0"]]);
    // Also while the address is incomplete: the amount has no token then
    expect(withTokenIn("0xA0b8")).toEqual([["0xA0b8", USDC, "3000", SPENDER, "", "2500000", "0"]]);
    // The same address in another case is the same token; another field changes nothing
    expect(withTokenIn(WETH.toLowerCase())).toEqual([[WETH.toLowerCase(), ...(before[0] as FormValue[]).slice(1)]]);
    const fee = withValueAt(before, [0, 2], "500");
    expect(clearAmountsOfChangedTokens(items, before, fee, SWAP_ROUTER)).toEqual(fee);
  });

  it("follows a token that is the last element of a list", async () => {
    const fn = functionOf(ABIS.router, "swapExactTokensForTokens");
    const { items } = linkModels(await modelsOf(1, SWAP_ROUTER), [fn]).get(fn.id)!;
    const before: FormValue[] = ["1", "2", [WETH, USDC], SPENDER];
    const after: FormValue[] = ["1", "2", [WETH, USDC, USDT], SPENDER];
    expect(clearAmountsOfChangedTokens(items, before, after, SWAP_ROUTER)).toEqual(["1", "", after[2], SPENDER]);
  });

  it("keeps an amount whose token was not known before: it was not typed as a decimal amount", async () => {
    const fn = functionOf(ABIS.router, "exactInputSingle");
    const { items } = linkModels(await modelsOf(1, SWAP_ROUTER), [fn]).get(fn.id)!;
    const before: FormValue[] = [["", "", "", "", "5", "", ""]];
    const after = withValueAt(before, [0, 0], WETH);
    expect(clearAmountsOfChangedTokens(items, before, after, SWAP_ROUTER)).toEqual(after);
  });
});
