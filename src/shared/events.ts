import { BulkCrudOperationKeys, OperationKeys } from "@decaf-ts/db-decorators";

/**
 * @description Generates a Fabric event name from components
 * @summary Creates a standardized event name by joining table, event, and optional owner with underscores
 * @param {string} table - The table/collection name
 * @param {OperationKeys | BulkCrudOperationKeys | string} event - The event type
 * @param {string} [owner] - Optional owner identifier
 * @return {string} The generated event name in format "table_event" or "table_event_owner"
 * @function generateFabricEventName
 * @memberOf module:for-fabric.shared
 */
export function generateFabricEventName(
  table: string,
  event: OperationKeys | BulkCrudOperationKeys | string,
  owner?: string
) {
  const params = [table, event];
  if (owner) params.push(owner);
  return params.join("_");
}

const KNOWN_EVENT_NAMES = new Set<string>([
  OperationKeys.CREATE,
  OperationKeys.READ,
  OperationKeys.UPDATE,
  OperationKeys.DELETE,
  BulkCrudOperationKeys.CREATE_ALL,
  BulkCrudOperationKeys.READ_ALL,
  BulkCrudOperationKeys.UPDATE_ALL,
  BulkCrudOperationKeys.DELETE_ALL,
]);

/**
 * @description Parses a Fabric event name into its components
 * @summary Scans underscore-separated segments from right to left for a known CRUD or bulk operation token, so table and owner names may themselves contain underscores. Custom or unrecognized event names are returned unchanged as `{ table: undefined, event: name, owner: undefined }` and never throw.
 * @param {string} name - The event name to parse.
 * @return {{table: string | undefined, event: OperationKeys | BulkCrudOperationKeys | string, owner: string | undefined}} The parsed table, operation token and optional owner.
 * @function parseEventName
 * @example
 * parseEventName("other_audit_create_OrgaMSP");
 * // => { table: "other_audit", event: "create", owner: "OrgaMSP" }
 * parseEventName("some_custom_event");
 * // => { table: undefined, event: "some_custom_event", owner: undefined }
 * @mermaid
 * sequenceDiagram
 *   autonumber
 *   participant Caller
 *   participant Parser as parseEventName
 *   Caller->>Parser: parseEventName(name)
 *   Parser->>Parser: split name by "_"
 *   loop from rightmost segment to leftmost
 *     Parser->>Parser: check segment against KNOWN_EVENT_NAMES
 *     alt known operation token found
 *       Parser-->>Caller: { table, event, owner? }
 *     end
 *   end
 *   Parser-->>Caller: { table: undefined, event: name, owner: undefined }
 * @memberOf module:for-fabric.shared
 */
export function parseEventName(name: string): {
  table?: string;
  event: OperationKeys | BulkCrudOperationKeys | string;
  owner?: string;
} {
  if (!name || !name.includes("_"))
    return { table: undefined, event: name, owner: undefined };
  const parts = name.split("_");
  for (let i = parts.length - 1; i > 0; i--) {
    if (!KNOWN_EVENT_NAMES.has(parts[i])) continue;
    const table = parts.slice(0, i).join("_");
    const ownerParts = parts.slice(i + 1);
    if (!table)
      return { table: undefined, event: name, owner: undefined };
    return {
      table,
      event: parts[i],
      owner: ownerParts.length ? ownerParts.join("_") : undefined,
    } as {
      table: string;
      event: OperationKeys | BulkCrudOperationKeys | string;
      owner?: string;
    };
  }
  return { table: undefined, event: name, owner: undefined };
}
