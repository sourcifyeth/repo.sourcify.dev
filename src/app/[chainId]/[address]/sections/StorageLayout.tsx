import { StorageLayoutData, VyperStorageLayout, isSolidityStorageLayout } from "@/types/contract";
import { formatSourceHash } from "@/utils/sourceHash";
import { flattenVyperStorageLayout } from "@/utils/vyperStorageLayout";
import { VscFileCode } from "react-icons/vsc";

interface StorageLayoutProps {
  storageLayout: StorageLayoutData | VyperStorageLayout;
  // The main source file. Vyper layouts do not name the declaring file, so their links use this one.
  sourcePath?: string;
}

/**
 * A variable name with a file icon that links to its declaration in the
 * Source Code section (`#file=…&sym=Contract.variable`). The source view
 * opens the file and highlights the declaration.
 */
function VariableLink({ name, file, symbol }: { name: string; file?: string; symbol: string }) {
  if (!file) return <>{name}</>;
  return (
    <span className="inline-flex items-center gap-1.5">
      {name}
      <a
        href={formatSourceHash({ file, symbol })}
        className="inline-flex items-center rounded p-0.5 text-gray-400 hover:bg-gray-100 hover:text-cerulean-blue-600"
        aria-label={`Show the declaration of ${name} in the source code`}
        data-tooltip-id="global-tooltip"
        data-tooltip-content="Show the declaration in the source code"
      >
        <VscFileCode className="w-3.5 h-3.5" />
      </a>
    </span>
  );
}

export default function StorageLayout({ storageLayout, sourcePath }: StorageLayoutProps) {
  if (!storageLayout) return null;

  if (isSolidityStorageLayout(storageLayout)) {
    return <SolidityStorageLayout storageLayout={storageLayout} />;
  }

  return <VyperStorageLayoutTable storageLayout={storageLayout} sourcePath={sourcePath} />;
}

function SolidityStorageLayout({ storageLayout }: { storageLayout: StorageLayoutData }) {
  if (!storageLayout.types) return null;

  // Function to resolve type name from the types record
  const resolveTypeName = (type: string): string => {
    const typeInfo = storageLayout.types?.[type];
    if (!typeInfo) return type;

    if (typeInfo.key && typeInfo.value) {
      // Handle mappings
      const keyType = resolveTypeName(typeInfo.key);
      const valueType = resolveTypeName(typeInfo.value);
      return `mapping(${keyType} ⇒ ${valueType})`;
    }

    return typeInfo.label;
  };

  // Track background colors based on slot changes
  let currentSlot: string | null = null;
  let isCurrentSlotWhite = true;

  const getBackgroundColor = (slot: string) => {
    if (slot !== currentSlot) {
      currentSlot = slot;
      isCurrentSlotWhite = !isCurrentSlotWhite;
    }
    return isCurrentSlotWhite ? "bg-white" : "bg-gray-100";
  };

  return (
    <div className="overflow-x-auto rounded-lg shadow-md">
      <table className="min-w-full divide-y divide-gray-200 border border-gray-200 rounded-lg">
        <thead className="bg-gray-50">
          <tr>
            <th
              scope="col"
              className="px-2 py-3 text-center text-xs font-medium text-gray-500 uppercase tracking-wider"
            >
              Slot
            </th>
            <th
              scope="col"
              className="px-2 py-3 text-center text-xs font-medium text-gray-500 uppercase tracking-wider"
            >
              Offset
            </th>
            <th
              scope="col"
              className="px-2 py-3 text-center text-xs font-medium text-gray-500 uppercase tracking-wider"
            >
              Bytes
            </th>

            <th scope="col" className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
              Label
            </th>
            <th scope="col" className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
              Type
            </th>
            <th scope="col" className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
              Contract
            </th>
          </tr>
        </thead>
        <tbody className="bg-white divide-y divide-gray-200">
          {storageLayout.storage.map((item, index) => {
            const typeInfo = storageLayout.types?.[item.type];
            const bgColor = getBackgroundColor(item.slot);

            return (
              <tr key={index} className={bgColor}>
                <td className="px-2 py-2 text-center whitespace-nowrap text-sm text-gray-500">{item.slot}</td>
                <td className="px-2 py-2 text-center whitespace-nowrap text-sm text-gray-500">{item.offset}</td>
                <td className="px-2 py-2 text-center whitespace-nowrap text-sm text-gray-500">
                  {typeInfo?.numberOfBytes || "N/A"}
                </td>
                <td className="px-6 py-2 whitespace-nowrap text-sm text-gray-900">
                  {/* "contract" is a fully qualified name: "path/to/File.sol:ContractName" */}
                  <VariableLink
                    name={item.label}
                    file={
                      item.contract.includes(":") ? item.contract.slice(0, item.contract.lastIndexOf(":")) : undefined
                    }
                    symbol={`${item.contract.split(":").pop()}.${item.label}`}
                  />
                </td>
                <td className="px-6 py-2 whitespace-nowrap text-sm text-gray-500 font-mono">
                  {resolveTypeName(item.type)}
                </td>
                <td className="px-6 py-2 whitespace-nowrap text-sm text-gray-500">{item.contract}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function VyperStorageLayoutTable({
  storageLayout,
  sourcePath,
}: {
  storageLayout: VyperStorageLayout;
  sourcePath?: string;
}) {
  // One row per variable. The variables of a module (`initializes: lib`) are nested in the layout.
  const rows = flattenVyperStorageLayout(storageLayout);

  if (rows.length === 0) return null;

  // Track background colors based on slot changes
  let currentSlot: number | null = null;
  let isCurrentSlotWhite = true;

  const getBackgroundColor = (slot: number) => {
    if (slot !== currentSlot) {
      currentSlot = slot;
      isCurrentSlotWhite = !isCurrentSlotWhite;
    }
    return isCurrentSlotWhite ? "bg-white" : "bg-gray-100";
  };

  return (
    <div className="overflow-x-auto rounded-lg shadow-md">
      <table className="min-w-full divide-y divide-gray-200 border border-gray-200 rounded-lg">
        <thead className="bg-gray-50">
          <tr>
            <th
              scope="col"
              className="px-2 py-3 text-center text-xs font-medium text-gray-500 uppercase tracking-wider"
            >
              Slot
            </th>
            <th
              scope="col"
              className="px-2 py-3 text-center text-xs font-medium text-gray-500 uppercase tracking-wider"
            >
              N Slots
            </th>
            <th scope="col" className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
              Variable
            </th>
            <th scope="col" className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
              Type
            </th>
          </tr>
        </thead>
        <tbody className="bg-white divide-y divide-gray-200">
          {rows.map((row) => {
            const bgColor = getBackgroundColor(row.slot);
            // No link for a variable of a module: the layout does not name the file of the module.
            // No link for a name that the compiler makes (`$.nonreentrant_key`): the source does not declare it.
            const hasDeclaration = row.isTopLevel && !row.name.startsWith("$");

            return (
              <tr key={row.name} className={bgColor}>
                <td className="px-2 py-2 text-center whitespace-nowrap text-sm text-gray-500">{row.slot}</td>
                <td className="px-2 py-2 text-center whitespace-nowrap text-sm text-gray-500">{row.n_slots}</td>
                <td className="px-6 py-2 whitespace-nowrap text-sm text-gray-900">
                  <VariableLink name={row.name} file={hasDeclaration ? sourcePath : undefined} symbol={row.name} />
                </td>
                <td className="px-6 py-2 whitespace-nowrap text-sm text-gray-500 font-mono">{row.type}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
