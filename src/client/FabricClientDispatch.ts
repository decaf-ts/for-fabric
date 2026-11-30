import {
  Adapter,
  ContextualArgs,
  Dispatch,
  EventIds,
  UnsupportedError,
  PersistenceKeys,
} from "@decaf-ts/core";
import { PeerConfig } from "../shared/types";
import { Client } from "@grpc/grpc-js";
import { FabricClientAdapter } from "./FabricClientAdapter";
import { FabricClientContext } from "./FabricClientContext";
import {
  BulkCrudOperationKeys,
  InternalError,
  OperationKeys,
} from "@decaf-ts/db-decorators";
import {
  ChaincodeEvent,
  CloseableAsyncIterable,
} from "@hyperledger/fabric-gateway";
import { parseEventName } from "../shared/events";
import { Model } from "@decaf-ts/decorator-validation";
import { Constructor } from "@decaf-ts/decoration";

/**
 * @description Event dispatcher for Hyperledger Fabric chaincode events
 * @summary Listens for and processes events emitted by Fabric chaincode, dispatching them to registered observers
 * @template PeerConfig - Configuration type for connecting to a Fabric peer
 * @param client - gRPC client for connecting to the Fabric network
 * @class FabricClientDispatch
 * @example
 * ```typescript
 * // Create a new FabricDispatch instance
 * const client = await FabricAdapter.getClient(peerConfig);
 * const dispatch = new FabricDispatch(client);
 *
 * // Configure the dispatch with peer configuration
 * dispatch.configure(peerConfig);
 *
 * // Register an observer for a specific table and event
 * dispatch.observe('users', 'create', (id) => {
 *   console.log(`User created: ${id}`);
 * });
 *
 * // Start listening for events
 * await dispatch.start();
 * ```
 * @mermaid
 * sequenceDiagram
 *   participant Client
 *   participant FabricDispatch
 *   participant Gateway
 *   participant Network
 *   participant Chaincode
 *
 *   Client->>FabricDispatch: new FabricDispatch(client)
 *   Client->>FabricDispatch: configure(peerConfig)
 *   Client->>FabricDispatch: observe(table, event, callback)
 *   Client->>FabricDispatch: start()
 *   FabricDispatch->>FabricDispatch: initialize()
 *   FabricDispatch->>Gateway: getGateway(config, client)
 *   Gateway->>Network: getNetwork(channel)
 *   Network->>Network: getChaincodeEvents(chaincodeName)
 *   FabricDispatch->>FabricDispatch: handleEvents()
 *   loop For each event
 *     Chaincode-->>FabricDispatch: ChaincodeEvent
 *     FabricDispatch->>FabricDispatch: parseEventName(eventName)
 *     FabricDispatch->>FabricDispatch: parsePayload(payload)
 *     FabricDispatch->>FabricDispatch: updateObservers(table, event, id)
 *     FabricDispatch-->>Client: callback(id)
 *   end
 */
export class FabricClientDispatch extends Dispatch<FabricClientAdapter> {
  /**
   * @description Event listening stack for chaincode events
   */
  private listeningStack?: CloseableAsyncIterable<ChaincodeEvent>;

  /**
   * @description Text decoder for converting event payloads from bytes to strings
   */
  private decoder = new TextDecoder("utf8");

  /**
   * @description Creates a new FabricDispatch instance
   * @summary Initializes a dispatcher for Fabric chaincode events
   * @param {Client} client - gRPC client for connecting to the Fabric network
   */
  constructor(protected client: Client) {
    super();
  }

  /**
   * @description Closes the event listening connection
   * @summary Stops listening for chaincode events and releases resources
   * @return {Promise<void>} Promise that resolves when the connection is closed
   */
  override async close(
    ...ctxArgs: ContextualArgs<FabricClientContext>
  ): Promise<void> {
    const { log, ctxArgs: loggedArgs } = (
      await this.logCtx(ctxArgs, PersistenceKeys.SHUTDOWN, true)
    ).for(this.close);
    try {
      await super.close(...loggedArgs);
    } catch (e: unknown) {
      log.error(`Failed to close Fabric proxies event listener`, e as Error);
    }
    if (this.listeningStack) {
      try {
        await this.listeningStack.close();
      } catch (e: unknown) {
        log.error(`Failed to close Fabric event listener`, e as Error);
      } finally {
        this.listeningStack = undefined;
      }
    }
  }

  /**
   * @description Parses event payload from binary format
   * @summary Converts a Uint8Array containing JSON to an object with an id property
   * @param {Uint8Array} jsonBytes - The binary payload from the chaincode event
   * @return {{ id: string }} The parsed payload containing the record ID
   */
  private parsePayload(jsonBytes: Uint8Array): { id: string; result?: any } {
    const json = this.decoder.decode(jsonBytes);
    return JSON.parse(json);
  }

  /**
   * @description Starts observing an adapter
   * @summary Connects this dispatch to an adapter to monitor its operations
   * @param {Adapter<any, any, any, any>} observer - The adapter to observe
   * @return {void}
   */
  override observe(observer: Adapter<any, any, any, any>): () => void {
    if (!(observer instanceof FabricClientAdapter))
      throw new UnsupportedError(
        "Only FabricClientAdapter can be observed by dispatch"
      );
    super.observe(observer as FabricClientAdapter);
    return () => this.unObserve(observer);
  }

  /**
   * @description Updates observers about a database event
   * @summary Notifies observers about a change in the database
   * @param {string} table - The name of the table where the change occurred
   * @param {OperationKeys|BulkCrudOperationKeys|string} event - The type of operation that occurred
   * @param {any} payload - The event payload
   * @return {Promise<void>} A promise that resolves when all observers have been notified
   */
  override async updateObservers(
    model: Constructor<any> | string,
    event: OperationKeys | BulkCrudOperationKeys | string,
    id: EventIds,
    ...args: ContextualArgs<FabricClientContext>
  ): Promise<void> {
    const { log, ctxArgs } = Adapter.logCtx<FabricClientContext>(
      this.updateObservers,
      event,
      false,
      ...args
    );
    if (!this.adapter) {
      log.verbose(
        `No adapter observed for dispatch; skipping observer update for ${typeof model === "string" ? model : Model.tableName(model)}:${event}`
      );
      return;
    }
    try {
      await this.adapter.refresh(model, event, id, ...ctxArgs);
    } catch (e: unknown) {
      throw new InternalError(`Failed to refresh dispatch: ${e}`);
    }
  }

  /**
   * @description Processes incoming chaincode events
   * @summary Listens for events from the chaincode and dispatches them to registered observers
   * @return {Promise<void>} Promise that resolves when event handling stops
   * @mermaid
   * sequenceDiagram
   *   participant FabricDispatch
   *   participant EventStack
   *   participant EventParser
   *   participant Observers
   *
   *   FabricDispatch->>FabricDispatch: handleEvents()
   *   FabricDispatch->>EventStack: for await (const evt of listeningStack)
   *   EventStack-->>FabricDispatch: ChaincodeEvent
   *   FabricDispatch->>EventParser: parseEventName(evt.eventName)
   *   EventParser-->>FabricDispatch: { table, event, owner }
   *   FabricDispatch->>FabricDispatch: Check if event is for this MSP
   *   FabricDispatch->>FabricDispatch: parsePayload(evt.payload)
   *   FabricDispatch->>Observers: updateObservers(table, event, payload.id)
   *   Observers-->>FabricDispatch: Callbacks executed
   */
  protected async handleEvents(
    ctxArg?: FabricClientContext
  ): Promise<void> {
    if (!this.listeningStack)
      throw new InternalError(
        `Event stack not initialized. Ensure that "startListening" is called before attempting this operation.`
      );

    // This method runs detached from `initialize()`: a late stream can still
    // iterate after the last observer left. `Adapter.unObserve()` clears
    // `dispatch.adapter` synchronously, so the stream is ignored instead of
    // rejecting with an unhandled error.
    if (!this.adapter || !this.adapter.config) {
      this.log
        .for(this.handleEvents)
        .debug(`No adapter observed for dispatch; ignoring event stream`);
      return;
    }

    // Captured for the lifetime of the stream: `this.adapter` is cleared when
    // the last observer leaves and must not be dereferenced afterwards.
    const { chaincodeName, channel, mspEventOnly, mspId } =
      this.adapter.config;
    const ctx =
      ctxArg ||
      (await this.adapter.context(
        OperationKeys.READ,
        {
          correlationId: chaincodeName,
        },
        (this.models && this.models[0]) || (Model as unknown as Constructor)
      ));
    if (!this.adapter) return;
    const log = this.log.for(this.handleEvents);

    log.info(
      `Listening for incoming events on chaincode "${chaincodeName}" on channel "${channel}"...`
    );

    try {
      for await (const evt of this.listeningStack) {
        if (!this.adapter) break;
        const { table, event, owner } = parseEventName(evt.eventName);
        if (mspEventOnly && owner && owner !== mspId) continue;
        const payload: { id: string; result?: any } = this.parsePayload(
          evt.payload
        );
        try {
          const targetModel = table
            ? Model.get(table)
            : Model.get(this.models[0].name);
          const modelRef = targetModel ?? (table || this.models[0]?.name);
          const observerArgs = payload.result ? [payload.result, ctx] : [ctx];
          await this.updateObservers(
            modelRef as Constructor | string,
            event,
            payload.id as string,
            ...(observerArgs as ContextualArgs<any>)
          );
        } catch (e: unknown) {
          log.error(
            `Failed update observables for table ${table} event ${event} id: ${payload.id}: ${e}`
          );
        }
      }
    } catch (e: any) {
      log.error(
        `Failed to read event for chaincode "${chaincodeName}" on channel "${channel}": ${e}`
      );
      if (this.adapter) await this.close(ctx);
    }
  }

  /**
   * @description Initializes the event listener
   * @summary Sets up event dispatching for the observed adapter. When
   * `syntheticEvents` is true (the default) no gateway connection is opened;
   * instead every CRUD operation is wrapped with a Proxy that fires
   * `updateObservers` for **all** models. When `syntheticEvents` is false the
   * existing gateway-based chaincode-event subscription is established and the
   * local Proxy fallback is limited to fully-segregated (transient) models only.
   * @return {Promise<void>} Promise that resolves when initialization is complete
   */
  protected override async initialize(): Promise<void> {
    if (!this.adapter)
      throw new InternalError(`No adapter or config observed for dispatch`);

    // A close() (last observer leaving, shutdown) can supersede this start
    // while the gateway connection below is being established. Capture the
    // session and adapter/config so nothing is read from a cleared adapter.
    const generation = this.currentGeneration();
    const adapter = this.adapter;
    const config = adapter.config as PeerConfig;
    const syntheticEvents = config.syntheticEvents !== false;

    if (!syntheticEvents) {
      // Gateway-based chaincode-event subscription (non-synthetic path)
      const context = await adapter.context(
        "dispatch",
        {
          correlationId: config.chaincodeName,
        },
        Model as any
      );
      if (this.isSuperseded(generation) || !this.adapter) return;
      const { ctx } = this.logCtx([context], this.initialize);
      const gateway = await FabricClientAdapter.getGateway(
        ctx,
        config,
        this.client
      );
      if (this.isSuperseded(generation) || !this.adapter) {
        try {
          await (gateway as { close?: () => void }).close?.();
        } catch {
          // best effort: the session was abandoned
        }
        return;
      }
      const network = gateway.getNetwork(config.channel);
      const listeningStack = await network.getChaincodeEvents(
        config.chaincodeName
      );
      if (this.isSuperseded(generation) || !this.adapter) {
        try {
          await (listeningStack as { close?: () => void }).close?.();
        } catch {
          // best effort: the session was abandoned
        }
        return;
      }
      this.listeningStack = listeningStack;
      void this.handleEvents(ctx).catch((e: unknown) =>
        this.log
          .for(this.handleEvents)
          .error(`Failed to process chaincode events: ${e}`)
      );
    }

    // Proxy CRUD methods.
    // • syntheticEvents = true  → notify for ALL models (replaces gateway events entirely)
    // • syntheticEvents = false → notify only for fully-segregated (transient) models
    //   (the gateway subscription handles public models)
    (
      [
        OperationKeys.CREATE,
        OperationKeys.UPDATE,
        OperationKeys.DELETE,
        BulkCrudOperationKeys.CREATE_ALL,
        BulkCrudOperationKeys.UPDATE_ALL,
        BulkCrudOperationKeys.DELETE_ALL,
      ] as (keyof Adapter<any, any, any, any>)[]
    ).forEach((toWrap) => {
      if (!this.adapter)
        throw new InternalError(
          `No adapter provided for the fallback of fully segregated models`
        );
      if (!this.adapter[toWrap])
        throw new InternalError(
          `Method ${toWrap} not found in ${this.adapter.alias} adapter to bind Observables Dispatch`
        );

      let descriptor = Object.getOwnPropertyDescriptor(this.adapter, toWrap);
      let proto: any = this.adapter;
      while (!descriptor && proto !== Object.prototype) {
        proto = Object.getPrototypeOf(proto);
        descriptor = Object.getOwnPropertyDescriptor(proto, toWrap);
      }

      if (!descriptor || !descriptor.writable) {
        this.log.error(
          `Could not find method ${toWrap} to bind Observables Dispatch`
        );
        return;
      }
      function bulkToSingle(method: string) {
        switch (method) {
          case BulkCrudOperationKeys.CREATE_ALL:
            return OperationKeys.CREATE;
          case BulkCrudOperationKeys.UPDATE_ALL:
            return OperationKeys.UPDATE;
          case BulkCrudOperationKeys.DELETE_ALL:
            return OperationKeys.DELETE;
          default:
            return method;
        }
      }

      // @ts-expect-error because there are read only properties
      this.adapter[toWrap] = new Proxy(this.adapter[toWrap], {
        apply: async (
          target: any,
          thisArg: FabricClientAdapter,
          argArray: any[]
        ) => {
          // Run the original method unchanged so transient data is preserved
          const result = await target.apply(thisArg, argArray);

          const clazz: Constructor<any> = argArray[0];
          // When syntheticEvents is false, public models emit a chaincode event
          // on the contract side; skip the local fallback to avoid
          // double-notification. When syntheticEvents is true we handle all models.
          if (!syntheticEvents && !Model.isTransient(clazz)) return result;

          // Context is always the last element of argArray
          const { log, ctxArgs, ctx } = thisArg["logCtx"](
            argArray.slice(argArray.length - 1),
            target
          );
          const ids = argArray[1];
          const resultArgs: any[] = [clazz, bulkToSingle(toWrap), ids];

          if (ctx.getOrUndefined("observeFullResult")) {
            resultArgs.push(result);
          }
          this.updateObservers(
            resultArgs[0],
            resultArgs[1],
            resultArgs[2],
            ...resultArgs.slice(3),
            ...(ctxArgs as ContextualArgs<FabricClientContext>)
          ).catch((e: unknown) =>
            log.error(
              `Failed to dispatch observer refresh for ${toWrap} on ${clazz.name || clazz} for ${ids}: ${e}`
            )
          );
          return result;
        },
      });
    });
  }
}

if (FabricClientAdapter)
  FabricClientAdapter["_baseDispatch"] = FabricClientDispatch;
