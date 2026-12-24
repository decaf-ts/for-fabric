import { BulkCrudOperationKeys, OperationKeys } from "@decaf-ts/db-decorators";
import {
  Adapter,
  ContextualArgs,
  EventIds,
  ObserverHandler,
} from "@decaf-ts/core";
import { Model } from "@decaf-ts/decorator-validation";
import "../shared/overrides";
import { generateFabricEventName } from "../shared/events";
import { FabricContractContext } from "./ContractContext";
import { Constructor } from "@decaf-ts/decoration";
import { recordFabricEvent } from "./FabricEventScope";

/**
 * @description Observer handler for Fabric chaincode events
 * @summary Emits native chaincode events for public, partially segregated and fully segregated models. Supported CRUD events use the model table name and project payloads to public fields only; custom events pass their payload through unchanged. Emission is buffered into the active {@link withFabricEventScope} when present, otherwise `stub.setEvent` is called immediately.
 * @class FabricContractRepositoryObservableHandler
 * @extends {ObserverHandler}
 * @example
 * ```typescript
 * import { OperationKeys } from "@decaf-ts/db-decorators";
 * import { FabricContractRepositoryObservableHandler } from "@decaf-ts/for-fabric/contracts";
 *
 * const handler = new FabricContractRepositoryObservableHandler();
 * await handler.updateObservers(
 *   "assets",
 *   OperationKeys.CREATE,
 *   "asset1",
 *   "Org1MSP",
 *   { id: "asset1", name: "Asset" },
 *   context
 * );
 * ```
 * @mermaid
 * sequenceDiagram
 *   autonumber
 *   participant Repository
 *   participant ObservableHandler
 *   participant Scope as FabricEventScope
 *   participant Stub
 *   participant Ledger
 *
 *   Repository->>ObservableHandler: updateObservers(clazz, event, id, owner?, payload?, ctx)
 *   ObservableHandler->>ObservableHandler: resolve table and supported/custom event
 *   alt supported CRUD event
 *     ObservableHandler->>ObservableHandler: generateFabricEventName(table, event, owner)
 *     ObservableHandler->>ObservableHandler: project payload with toPublicEventPayload()
 *   else custom event
 *     ObservableHandler->>ObservableHandler: use event name and payload unchanged
 *   end
 *   ObservableHandler->>Scope: recordFabricEvent(stub, candidate)
 *   alt active scope
 *     Scope-->>ObservableHandler: buffered true
 *   else no active scope
 *     ObservableHandler->>Stub: setEvent(eventName, payload)
 *   end
 *   Scope->>Stub: setEvent(winner) at transaction end
 *   Stub->>Ledger: Record event
 */
export class FabricContractRepositoryObservableHandler extends ObserverHandler {
  /**
   * @description Creates a new FabricContractRepositoryObservableHandler instance
   * @summary Initializes the handler with a list of supported events
   * @param {Array<OperationKeys | BulkCrudOperationKeys | string>} [supportedEvents] - Events that will trigger Fabric events
   */
  constructor(
    private supportedEvents: (
      | OperationKeys
      | BulkCrudOperationKeys
      | string
    )[] = [
      OperationKeys.CREATE,
      OperationKeys.UPDATE,
      OperationKeys.DELETE,
      BulkCrudOperationKeys.CREATE_ALL,
      BulkCrudOperationKeys.UPDATE_ALL,
      BulkCrudOperationKeys.DELETE_ALL,
    ]
  ) {
    super();
  }

  /**
   * @description Updates observers by emitting Fabric events
   * @summary Builds the chaincode event for the given model/table and event, recording it into the active transaction event scope (or calling `stub.setEvent` immediately when no scope is active). Supported CRUD events derive the table from `Model.tableName` (falling back to the class name) and, when `observeFullResult` is set and a payload is provided, project that payload to its public fields plus primary key; custom events are emitted under the supplied event name with their payload unchanged.
   * @param {string | Constructor<any>} clazz - The model constructor or table name for the event
   * @param {OperationKeys | BulkCrudOperationKeys | string} event - The event type or custom event name
   * @param {EventIds} id - The event identifier or identifiers
   * @param {...ContextualArgs<FabricContractContext>} args - Contextual arguments; may include the optional owner identifier and payload before the contract context
   * @return {Promise<void>} Promise that resolves when the event is emitted or buffered
   */
  override async updateObservers(
    clazz: string | Constructor<any>,
    event: OperationKeys | BulkCrudOperationKeys | string,
    id: EventIds,
    ...args: ContextualArgs<FabricContractContext>
  ): Promise<void> {
    const { log, ctx } = Adapter.logCtx<FabricContractContext>(
      this.updateObservers,
      event,
      false,
      ...args
    );
    if (!ctx.stub) return;
    const { stub } = ctx;
    const nonCtxArgs = args.slice(0, -1);
    const [owner, payload] = nonCtxArgs;
    const table =
      typeof clazz === "string"
        ? clazz
        : Model.tableName(clazz) || clazz.name;
    const supported = this.supportedEvents.indexOf(event) !== -1;
    let eventName: string;
    let eventPayload: Buffer;
    if (supported) {
      log.debug(`Emitting ${event} event`);
      eventName = generateFabricEventName(table, event, owner);
      const eventData: Record<string, unknown> = { id: id };
      if (ctx.getOrUndefined("observeFullResult") && payload !== undefined) {
        eventData.result = this.toPublicEventPayload(clazz, payload);
      }
      eventPayload = Buffer.from(JSON.stringify(eventData));
    } else {
      eventName = event;
      const customPayload = payload !== undefined ? payload : owner;
      eventPayload = Buffer.from(JSON.stringify(customPayload));
    }
    const buffered = recordFabricEvent(stub, {
      name: eventName,
      payload: eventPayload,
      custom: !supported,
      table,
      event,
    });
    if (!buffered) {
      stub.setEvent(eventName, eventPayload);
    }
  }

  private toPublicEventPayload(
    clazz: string | Constructor<any>,
    payload: any
  ): any {
    const project = (entry: any): any => {
      if (Array.isArray(entry)) return entry.map(project);
      if (!entry || typeof entry !== "object") return entry;
      let candidate = entry;
      if (typeof clazz === "function" && !Model.isModel(entry)) {
        try {
          candidate = new clazz(entry);
        } catch {
          candidate = entry;
        }
      }
      if (!Model.isModel(candidate) || !Model.isTransient(candidate)) {
        return entry;
      }
      const split = (Model as any).segregate(candidate);
      const projected = Object.assign({}, split?.public || {});
      let pk: string | undefined;
      try {
        const ctor =
          typeof clazz === "function"
            ? clazz
            : (candidate.constructor as Constructor<any>);
        pk = Model.pk(ctor as any) as unknown as string;
      } catch {
        pk = undefined;
      }
      if (!pk) pk = "id";
      const pkValue = entry[pk];
      if (pkValue !== undefined && projected[pk] === undefined) {
        projected[pk] = pkValue;
      }
      return projected;
    };
    return project(payload);
  }
}
