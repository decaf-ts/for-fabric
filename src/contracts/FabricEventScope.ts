import { ChaincodeStub } from "fabric-shim-api";

/**
 * @description A buffered chaincode event candidate recorded during a transaction
 * @summary Captures the event name, serialized payload and selection metadata used by {@link withFabricEventScope} to choose the single event emitted for a transaction.
 * @typedef {Object} FabricEventCandidate
 * @property {string} name - The full Fabric event name to emit.
 * @property {Buffer} payload - The serialized event payload.
 * @property {boolean} custom - True when the event is a custom/unsupported event that takes priority over CRUD events.
 * @property {string} [table] - Optional table name associated with a supported CRUD event.
 * @property {string} [event] - Optional operation key associated with a supported CRUD event.
 * @memberOf module:for-fabric.contracts
 */
export type FabricEventCandidate = {
  name: string;
  payload: Buffer;
  custom: boolean;
  table?: string;
  event?: string;
};

/**
 * @description Preferences used to select the winning event for a Fabric event scope
 * @summary Supplies the contract model table and operation key that should be preferred when multiple event candidates were recorded in the same transaction.
 * @typedef {Object} FabricEventScopeOptions
 * @property {string} [preferredTable] - Table name of the primary contract model.
 * @property {string} [preferredEvent] - Execution operation key of the contract method.
 * @memberOf module:for-fabric.contracts
 */
export type FabricEventScopeOptions = {
  preferredTable?: string;
  preferredEvent?: string;
};

type FabricEventScopeFrame = FabricEventScopeOptions & {};

type FabricEventScopeState = {
  depth: number;
  events: FabricEventCandidate[];
  frames: FabricEventScopeFrame[];
  preferredTable?: string;
  preferredEvent?: string;
};

const activeScopes = new WeakMap<object, FabricEventScopeState>();

function isObjectKey(value: unknown): value is object {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}

/**
 * @description Records a chaincode event candidate for the active transaction scope
 * @summary Buffers the candidate on the scope associated with the stub instead of calling `stub.setEvent` immediately. Returns false when no active scope exists for the stub (for example when called directly in unit tests), allowing the caller to fall back to immediate emission.
 * @param {ChaincodeStub | undefined | null} stub - The chaincode stub keying the active scope
 * @param {FabricEventCandidate} candidate - The event candidate to buffer
 * @return {boolean} True when the candidate was buffered in an active scope; false when no scope is active
 * @function recordFabricEvent
 * @memberOf module:for-fabric.contracts
 */
export function recordFabricEvent(
  stub: ChaincodeStub | undefined | null,
  candidate: FabricEventCandidate
): boolean {
  if (!isObjectKey(stub)) return false;
  const scope = activeScopes.get(stub);
  if (!scope) return false;
  scope.events.push(candidate);
  return true;
}

function stableCandidateKey(candidate: FabricEventCandidate): string {
  return `${candidate.name}\u0000${candidate.payload.toString("base64")}`;
}

function pickDeterministicCandidate(
  candidates: FabricEventCandidate[]
): FabricEventCandidate | undefined {
  if (!candidates.length) return undefined;
  const sorted = [...candidates].sort((a, b) => {
    const ak = stableCandidateKey(a);
    const bk = stableCandidateKey(b);
    if (ak === bk) return 0;
    return ak < bk ? -1 : 1;
  });
  return sorted[sorted.length - 1];
}

function selectWinningEvent(
  scope: FabricEventScopeState
): FabricEventCandidate | undefined {
  const { events, frames } = scope;
  if (!events.length) return undefined;

  const customEvents = events.filter((event) => event.custom);
  if (customEvents.length) return pickDeterministicCandidate(customEvents);

  let candidates = events;
  const preferredTable =
    scope.preferredTable ??
    [...frames].reverse().find((frame) => frame.preferredTable)
      ?.preferredTable;
  if (preferredTable) {
    const byTable = candidates.filter(
      (event) => event.table === preferredTable
    );
    if (byTable.length) candidates = byTable;
  }

  const preferredEvent =
    scope.preferredEvent ??
    [...frames].reverse().find((frame) => frame.preferredEvent)
      ?.preferredEvent;
  if (preferredEvent) {
    const byEvent = candidates.filter(
      (event) => event.event === preferredEvent
    );
    if (byEvent.length) candidates = byEvent;
  }

  return pickDeterministicCandidate(candidates);
}

function rememberPreferences(
  scope: FabricEventScopeState,
  options: FabricEventScopeOptions
): void {
  if (options.preferredTable)
    scope.preferredTable = options.preferredTable;
  if (options.preferredEvent) scope.preferredEvent = options.preferredEvent;
}

/**
 * @description Runs a callback inside a deterministic Fabric chaincode event scope
 * @summary Buffers every event recorded through {@link recordFabricEvent} for the same stub and flushes exactly one winning event with `stub.setEvent` when the outermost scope succeeds. Nested scopes retain the most specific table/operation preference for the whole transaction. Selection prefers custom events, then candidates matching the preferred table and operation, then a deterministic name/payload tie-break. Nothing is emitted when the callback throws; if the stub is missing or not an object the callback runs without scoping.
 * @template T - The callback return type
 * @param {ChaincodeStub | undefined | null} stub - The chaincode stub keying the scope
 * @param {FabricEventScopeOptions} options - Preferred table and operation for this scope frame
 * @param {function(): Promise<T> | T} fn - Callback executed within the scope
 * @return {Promise<T>} The callback result
 * @function withFabricEventScope
 * @example
 * ```typescript
 * await withFabricEventScope(ctx.stub, { preferredTable: "audit", preferredEvent: "create" }, async () => {
 *   await repository.create(model, ctx);
 * });
 * ```
 * @mermaid
 * sequenceDiagram
 *   autonumber
 *   participant Contract
 *   participant Scope as withFabricEventScope
 *   participant Handler as ObservableHandler
 *   participant Stub
 *
 *   Contract->>Scope: withFabricEventScope(stub, options, fn)
 *   Scope->>Scope: push frame and remember preferences
 *   Scope->>Handler: fn()
 *   Handler->>Scope: recordFabricEvent(stub, candidate)
 *   Handler-->>Scope: buffered
 *   Scope->>Scope: selectWinningEvent() on outermost success
 *   Scope->>Stub: setEvent(winner.name, winner.payload)
 *   Scope-->>Contract: result
 * @memberOf module:for-fabric.contracts
 */
export async function withFabricEventScope<T>(
  stub: ChaincodeStub | undefined | null,
  options: FabricEventScopeOptions,
  fn: () => Promise<T> | T
): Promise<T> {
  if (!isObjectKey(stub)) return await fn();

  let scope = activeScopes.get(stub);
  if (!scope) {
    scope = { depth: 0, events: [], frames: [] };
    activeScopes.set(stub, scope);
  }
  const frame: FabricEventScopeFrame = {
    preferredTable: options.preferredTable,
    preferredEvent: options.preferredEvent,
  };
  scope.depth += 1;
  scope.frames.push(frame);
  rememberPreferences(scope, frame);

  let succeeded = false;
  try {
    const result = await fn();
    succeeded = true;
    return result;
  } finally {
    const current = activeScopes.get(stub);
    if (current === scope) {
      scope.depth -= 1;
      const index = scope.frames.lastIndexOf(frame);
      if (index !== -1) scope.frames.splice(index, 1);
      if (scope.depth <= 0) {
        activeScopes.delete(stub);
        if (succeeded) {
          const winner = selectWinningEvent(scope);
          if (winner) stub.setEvent(winner.name, winner.payload);
        }
        scope.frames.length = 0;
      }
    }
  }
}
