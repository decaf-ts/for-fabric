import {
  Adapter,
  ContextualArgs,
  Dispatch,
  EventIds,
  UnsupportedError,
  PersistenceKeys,
} from "@decaf-ts/core";
import "../shared/overrides";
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
  Gateway,
} from "@hyperledger/fabric-gateway";
import { parseEventName } from "../shared/events";
import { FabricFlavour } from "../shared/constants";
import { Model } from "@decaf-ts/decorator-validation";
import { Constructor } from "@decaf-ts/decoration";

/**
 * @description Event dispatcher for Hyperledger Fabric chaincode events
 * @summary Listens to a live Fabric Gateway chaincode-event subscription (native events), resolves the event model, builds a per-event FabricClientContext, hydrates segregated payloads through the observed adapter, and refreshes registered observers sequentially.
 * @param {Client} client - gRPC client for connecting to the Fabric network
 * @class FabricClientDispatch
 * @extends {Dispatch<FabricClientAdapter>}
 * @example
 * ```typescript
 * const client = FabricClientAdapter.getClient(peerConfig);
 * const dispatch = new FabricClientDispatch(client);
 * adapter.observe(dispatch);
 * adapter.refresh = dispatch.updateObservers.bind(dispatch);
 * // Register observers through the adapter, then start the event stream.
 * await adapter.dispatch.initialize();
 * ```
 * @mermaid
 * sequenceDiagram
 *   autonumber
 *   participant Client
 *   participant FabricClientDispatch
 *   participant Gateway
 *   participant Network
 *   participant Chaincode
 *
 *   Client->>FabricClientDispatch: observe(adapter)
 *   FabricClientDispatch->>FabricClientDispatch: initialize()
 *   FabricClientDispatch->>Gateway: getGateway(ctx, config, client)
 *   Gateway->>Network: getNetwork(channel)
 *   Network->>Network: getChaincodeEvents(chaincodeName)
 *   FabricClientDispatch->>FabricClientDispatch: handleEvents()
 *   loop each ChaincodeEvent
 *     Chaincode-->>FabricClientDispatch: ChaincodeEvent
 *     FabricClientDispatch->>FabricClientDispatch: parseEventName(eventName)
 *     FabricClientDispatch->>FabricClientDispatch: resolveEventModel(table)
 *     FabricClientDispatch->>FabricClientDispatch: adapter.context(event, model)
 *     FabricClientDispatch->>FabricClientDispatch: updateObservers(model, event, id)
 *   end
 */
export class FabricClientDispatch extends Dispatch<FabricClientAdapter> {
  /**
   * @description Event listening stack for chaincode events
   */
  private listeningStack?: CloseableAsyncIterable<ChaincodeEvent>;

  private gateway?: Gateway;

  /**
   * @description Text decoder for converting event payloads from bytes to strings
   */
  private decoder = new TextDecoder("utf8");

  /**
   * @description Creates a new FabricClientDispatch instance
   * @summary Initializes a dispatcher for Fabric chaincode events
   * @param {Client} client - gRPC client for connecting to the Fabric network
   */
  constructor(protected client: Client) {
    super();
  }

  /**
   * @description Closes the event listening connection
   * @summary Resets the initialized flag, clears the stored listener stack and gateway, closes the base dispatch and then closes the event iterator and gateway. Closing permits the dispatch to be subscribed again later.
   * @return {Promise<void>} Promise that resolves when the connection is closed
   */
  override async close(
    ...ctxArgs: ContextualArgs<FabricClientContext>
  ): Promise<void> {
    this.initialized = false;
    const stack = this.listeningStack;
    const gateway = this.gateway;
    this.listeningStack = undefined;
    this.gateway = undefined;
    const closing = super.close(
      ...([] as unknown as ContextualArgs<FabricClientContext>)
    );
    let log = this.log.for(this.close);
    try {
      const logged = (await this.logCtx(
        ctxArgs,
        PersistenceKeys.SHUTDOWN,
        true
      )).for(this.close);
      log = logged.log;
    } catch (e: unknown) {
      log.error(`Failed to prepare Fabric event listener shutdown`, e as Error);
    }
    try {
      await closing;
    } catch (e: unknown) {
      log.error(`Failed to close Fabric proxies event listener`, e as Error);
    }
    if (stack) {
      try {
        await stack.close();
      } catch (e: unknown) {
        log.error(`Failed to close Fabric event listener`, e as Error);
      }
    }
    if (gateway) {
      try {
        gateway.close();
      } catch (e: unknown) {
        log.error(`Failed to close Fabric gateway listener`, e as Error);
      }
    }
  }

  /**
   * @description Parses event payload from binary format
   * @summary Converts a Uint8Array containing JSON to an object with an id property
   * @param {Uint8Array} jsonBytes - The binary payload from the chaincode event
   * @return {object} The parsed payload containing the record ID and optional public result projection
   */
  private parsePayload(
    jsonBytes: Uint8Array
  ): { id: EventIds; result?: any } {
    const json = this.decoder.decode(jsonBytes);
    return JSON.parse(json);
  }

  /**
   * @description Starts observing an adapter
   * @summary Binds this dispatch to a FabricClientAdapter and returns an unsubscribe callback. Only FabricClientAdapter instances are supported.
   * @param {Adapter<any, any, any, any>} observer - The adapter to observe
   * @return {function(): void} Function that removes the observer from this dispatch
   * @throws {UnsupportedError} When the observer is not a FabricClientAdapter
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
   * @summary Refreshes the observed adapter for the resolved model or table, which in turn notifies registered repository observers. Returns without action when no adapter is observed.
   * @param {Constructor<any> | string} model - The model constructor or table name affected by the event
   * @param {OperationKeys|BulkCrudOperationKeys|string} event - The type of operation that occurred
   * @param {EventIds} id - The event record identifier or identifiers
   * @param {...ContextualArgs} args - Additional contextual arguments
   * @return {Promise<void>} A promise that resolves when all observers have been notified
   * @throws {InternalError} When refreshing the observed adapter fails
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
   * @summary Consumes the live gateway event iterator sequentially: parses each event name and payload, applies optional `mspEventOnly` owner filtering, resolves the model by registered or `@table` name, creates a per-event context when none is supplied, hydrates `@privateData`/`@sharedData` create/update payloads through authorized adapter reads (never delete), then refreshes observers. Malformed or unknown-model events are logged and skipped so the stream keeps running. On a stream error it closes the dispatch only if the session is still current.
   * @param {FabricClientContext} [ctxArg] - Optional pre-built context shared by all events; a fresh per-event context is created when omitted.
   * @param {number} [generation=this.currentGeneration()] - Session generation used to detect superseded subscriptions.
   * @return {Promise<void>} Promise that resolves when event handling stops
   * @throws {InternalError} When the event stack has not been initialized
   * @mermaid
   * sequenceDiagram
   *   autonumber
   *   participant FabricClientDispatch
   *   participant EventStack
   *   participant Adapter
   *   participant Observers
   *
   *   FabricClientDispatch->>EventStack: for await (const evt of listeningStack)
   *   EventStack-->>FabricClientDispatch: ChaincodeEvent
   *   FabricClientDispatch->>FabricClientDispatch: parseEventName(evt.eventName)
   *   FabricClientDispatch->>FabricClientDispatch: parsePayload(evt.payload)
   *   FabricClientDispatch->>Adapter: context(event, model)
   *   alt segregated create/update
   *     FabricClientDispatch->>Adapter: read / readAll(payload.id)
   *     Adapter-->>FabricClientDispatch: hydrated result
   *   end
   *   FabricClientDispatch->>Observers: updateObservers(model, event, payload.id)
   *   Observers-->>FabricClientDispatch: callbacks executed
   */
  protected async handleEvents(
    ctxArg?: FabricClientContext,
    generation: number = this.currentGeneration()
  ): Promise<void> {
    const stack = this.listeningStack;
    if (!stack)
      throw new InternalError(
        `Event stack not initialized. Ensure that "startListening" is called before attempting this operation.`
      );

    if (!this.adapter || !this.adapter.config) {
      this.log
        .for(this.handleEvents)
        .debug(`No adapter observed for dispatch; ignoring event stream`);
      return;
    }

    const { chaincodeName, channel, mspEventOnly, mspId } =
      this.adapter.config;
    const log = this.log.for(this.handleEvents);
    const isCurrent = () =>
      !this.isSuperseded(generation) &&
      this.listeningStack === stack &&
      !!this.adapter;

    log.info(
      `Listening for incoming events on chaincode "${chaincodeName}" on channel "${channel}"...`
    );

    try {
      for await (const evt of stack) {
        if (!isCurrent()) break;
        try {
          const { table, event, owner } = parseEventName(evt.eventName);
          if (mspEventOnly && owner && owner !== mspId) continue;
          const model = this.resolveEventModel(table);
          if (!table && !model) {
            log.debug(
              `Ignoring Fabric event without a known model: ${evt.eventName}`
            );
            continue;
          }
          const payload = this.parsePayload(evt.payload);
          const adapter = this.adapter;
          if (!adapter || !isCurrent()) break;
          let eventCtx = ctxArg;
          if (!eventCtx) {
            const contextModel = (model ??
              this.models?.[0]) as Constructor<any>;
            eventCtx = await adapter.context(
              event as any,
              { correlationId: chaincodeName },
              contextModel
            );
            if (!isCurrent()) break;
          }
          const context = eventCtx as FabricClientContext;
          let result = payload.result;
          if (
            model &&
            this.isSegregatedModel(model) &&
            event !== OperationKeys.DELETE &&
            event !== BulkCrudOperationKeys.DELETE_ALL
          ) {
            try {
              result = Array.isArray(payload.id)
                ? await adapter.readAll(model, payload.id, context)
                : await adapter.read(model, payload.id, context);
            } catch (e: unknown) {
              log.debug(
                `Could not resolve ${event} event payload for ${table ?? model.name}: ${e}`
              );
            }
          }
          if (!isCurrent()) break;
          const modelRef = (model ?? table) as Constructor | string;
          const observerArgs =
            result !== undefined ? [result, context] : [context];
          await this.updateObservers(
            modelRef,
            event,
            payload.id,
            ...(observerArgs as ContextualArgs<any>)
          );
        } catch (e: unknown) {
          log.error(
            `Failed update observables for event ${evt?.eventName}: ${e}`
          );
        }
      }
    } catch (e: any) {
      log.error(
        `Failed to read event for chaincode "${chaincodeName}" on channel "${channel}": ${e}`
      );
      if (isCurrent())
        await this.close(
          ...((ctxArg ? [ctxArg] : []) as unknown as ContextualArgs<FabricClientContext>)
        );
    }
  }

  private resolveEventModel(
    table?: string
  ): Constructor<any> | undefined {
    if (!table) return undefined;
    const registered = Model.get(table);
    if (registered) return registered as unknown as Constructor<any>;
    const match = (models: Constructor<any>[]) =>
      models.find((model) => {
        try {
          return model?.name === table || Model.tableName(model) === table;
        } catch {
          return false;
        }
      });
    const current = match((this.models || []) as Constructor<any>[]);
    if (current) return current;
    try {
      return match(Adapter.models(FabricFlavour) as Constructor<any>[]);
    } catch {
      return undefined;
    }
  }

  private isSegregatedModel(model: Constructor<any>): boolean {
    const anyModel = Model as any;
    try {
      if (
        typeof anyModel.isPrivate === "function" &&
        anyModel.isPrivate(model)
      )
        return true;
      if (
        typeof anyModel.isShared === "function" &&
        anyModel.isShared(model)
      )
        return true;
      return !!Model.isTransient(model);
    } catch {
      return false;
    }
  }

  /**
   * @description Initializes the event listener
   * @summary Opens a real Fabric Gateway chaincode-event subscription for the observed adapter's configured channel and chaincode, stores the gateway and listener stack, marks the dispatch initialized and starts `handleEvents` for the current session generation. Superseded generations close the newly created gateway/listener stack and exit without starting the stream. Synthetic proxy-based event emission is no longer supported.
   * @return {Promise<void>} Promise that resolves when initialization is complete
   * @throws {InternalError} When no adapter or config has been observed
   * @throws {Error} Propagates gateway or chaincode-event subscription failures after closing the gateway
   */
  protected override async initialize(): Promise<void> {
    if (!this.adapter)
      throw new InternalError(`No adapter or config observed for dispatch`);
    if (this.initialized || this.listeningStack) return;

    const generation = this.currentGeneration();
    const adapter = this.adapter;
    const config = adapter.config as PeerConfig;
    const context = await adapter.context(
      "dispatch",
      {
        correlationId: config.chaincodeName,
      },
      (this.models && this.models[0]) as any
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
        gateway.close();
      } catch (e: unknown) {
        void e;
      }
      return;
    }
    try {
      const network = gateway.getNetwork(config.channel);
      const listeningStack = await network.getChaincodeEvents(
        config.chaincodeName
      );
      if (this.isSuperseded(generation) || !this.adapter) {
        try {
          await listeningStack.close();
        } catch (e: unknown) {
          void e;
        }
        try {
          gateway.close();
        } catch (e: unknown) {
          void e;
        }
        return;
      }
      this.gateway = gateway;
      this.listeningStack = listeningStack;
      this.initialized = true;
      void this.handleEvents(undefined, generation).catch((e: unknown) =>
        this.log
          .for(this.handleEvents)
          .error(`Failed to process chaincode events: ${e}`)
      );
    } catch (e: unknown) {
      try {
        gateway.close();
      } catch (err: unknown) {
        void err;
      }
      throw e;
    }
  }
}

if (FabricClientAdapter)
  FabricClientAdapter["_baseDispatch"] = FabricClientDispatch;
