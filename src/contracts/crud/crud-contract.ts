import "../bootstrap";
import "../../shared/overrides";
import {
  FabricContextualizedArgs,
  FabricContractAdapter,
} from "../ContractAdapter";
import {
  Context as Ctx,
  Contract,
  Object as FabricObject,
} from "fabric-contract-api";
import { Model, Serializer } from "@decaf-ts/decorator-validation";
import {
  AllOperationKeys,
  AuthorizationError,
  Condition,
  ContextualArgs,
  DirectionLimitOffset,
  EventIds,
  ForbiddenError,
  isOperationBlocked,
  MaybeContextualArg,
  MethodOrOperation,
  Observer,
  OrderDirection,
  PersistenceKeys,
  PersistenceObserver,
  PreparedStatementKeys,
  Repository,
  SerializedPage,
} from "@decaf-ts/core";
import { FabricContractRepository } from "../FabricContractRepository";
import { DeterministicSerializer } from "../../shared/DeterministicSerializer";
import { MangoQuery } from "@decaf-ts/for-couchdb";
import { Checkable, healthcheck } from "../../shared/interfaces/Checkable";
import { Constructor } from "@decaf-ts/decoration";
import { FabricContractContext } from "../ContractContext";
import {
  BulkCrudOperationKeys,
  InternalError,
  OperationKeys,
  PrimaryKeyType,
  SerializationError,
} from "@decaf-ts/db-decorators";
import {
  FabricFlags,
  FabricModelKeys,
  MissingContextError,
} from "../../shared/index";
import { extractMspId } from "../../shared/decorators";
import { mspIdMatches } from "../../shared/msp";
import { PACKAGE_NAME, VERSION } from "../../version";
import { withFabricEventScope } from "../FabricEventScope";

FabricObject()(Date);

const CONTRACT_EVENT_DISPATCH_OBSERVER = {
  async refresh(): Promise<void> {}
};

const CONTRACT_EVENT_BY_METHOD: Record<string, string> = {
  create: OperationKeys.CREATE,
  createAll: OperationKeys.CREATE,
  update: OperationKeys.UPDATE,
  updateAll: OperationKeys.UPDATE,
  delete: OperationKeys.DELETE,
  deleteAll: OperationKeys.DELETE,
};
/**
 * @description Base contract class for CRUD operations in Fabric chaincode
 * @summary Provides standard create, read, update, and delete operations for models in Fabric chaincode. Enforces model `@BlockOperations` on CRUD/bulk methods, runs mutations inside a deterministic Fabric event scope so one event is emitted per transaction, and returns only public model fields (plus primary key) from mutation results.
 * @template M - Type extending Model
 * @class FabricCrudContract
 * @extends {Contract}
 * @example
 * ```typescript
 * import { Model, model } from "@decaf-ts/decorator-validation";
 * import { column, pk, table } from "@decaf-ts/core";
 *
 * @uses(FabricFlavour)
 * @table("assets")
 * @model()
 * class Asset extends Model {
 *   @pk()
 *   id!: string;
 *
 *   @column()
 *   data!: string;
 * }
 *
 * export class AssetContract extends FabricCrudContract<Asset> {
 *   constructor() {
 *     super("AssetContract", Asset);
 *   }
 * }
 * ```
 * @mermaid
 * sequenceDiagram
 *   autonumber
 *   participant Client
 *   participant Contract
 *   participant Scope as FabricEventScope
 *   participant Repository
 *   participant Adapter
 *   participant StateDB
 *
 *   Client->>Contract: create(ctx, model)
 *   Contract->>Contract: assertOperationAllowed(CREATE)
 *   Contract->>Scope: withEventScope(stub, preferred table/event)
 *   Contract->>Repository: create(model, ctx)
 *   Repository->>Adapter: create(tableName, id, record, transient, ctx)
 *   Adapter->>StateDB: putState(id, serializedData)
 *   StateDB-->>Adapter: Success
 *   Adapter-->>Repository: record
 *   Repository-->>Contract: model
 *   Scope->>StateDB: setEvent(winner) at transaction end
 *   Contract-->>Client: public model
 */
export abstract class FabricCrudContract<M extends Model>
  extends Contract
  implements
    Checkable,
    PersistenceObserver<FabricContractContext>,
    Observer<
      [
        table: Constructor<M> | string,
        event: AllOperationKeys,
        id: EventIds,
        ...args: ContextualArgs<FabricContractContext>,
      ]
    >
{
  /**
   * @description Shared adapter instance for all contract instances
   */
  protected static adapter: FabricContractAdapter = new FabricContractAdapter();

  protected static readonly serializer = new DeterministicSerializer();

  protected initialized: boolean = false;

  private _repo?: FabricContractRepository<M>;

  /**
   * @description The repository bound to this contract's model
   * @summary Lazily resolves the repository for the contract model and registers an internal event-dispatch observer so deployed contracts activate native contract event emission. Duplicate observer registration is tolerated.
   * @return {FabricContractRepository<M>} The contract repository
   */
  protected get repo() {
    if (!this._repo) {
      this._repo = Repository.forModel(this.clazz);
      try {
        this._repo.observe(CONTRACT_EVENT_DISPATCH_OBSERVER);
      } catch (err: unknown) {
        if (
          !(
            err instanceof InternalError &&
            err.message.includes("Observer already registered")
          )
        ) {
          throw err;
        }
      }
    }
    return this._repo;
  }

  /**
   * @description Creates a new FabricCrudContract instance
   * @summary Initializes a contract with a name and model class
   * @param {string} name - The name of the contract
   * @param {Constructor<M>} clazz - The model constructor
   */
  protected constructor(
    name: string,
    protected readonly clazz: Constructor<M>
  ) {
    super(name);
  }

  /**
   * @description Observer callback invoked by the repository event pipeline
   * @summary Logs the event notification. Observable dispatch is wired separately; registering this observer is what kickstarts native contract event emission for the model repository.
   * @param {Constructor<M> | string} table - The model constructor or table name
   * @param {AllOperationKeys} event - The operation key
   * @param {EventIds} id - The event identifier or identifiers
   * @param {...ContextualArgs<FabricContractContext>} args - Contextual arguments
   * @return {Promise<void>} Promise that resolves immediately
   */
  async refresh(
    table: Constructor<M> | string,
    event: AllOperationKeys,
    id: EventIds,
    ...args: ContextualArgs<FabricContractContext>
  ): Promise<void> {
    const { log } = this.logCtx(args, this.refresh);
    log.verbose(`Pushing ${event} event on table ${table}, id(s) ${id}`);
    // do nothing. all we needed was an observer to kickstart the process
  }

  /**
   * @description Runs a callback inside the contract's deterministic event scope
   * @summary Creates a Fabric event scope keyed by the context stub with the contract model table as preferred table and the supplied operation as preferred event, so the transaction flushes a single deterministic chaincode event.
   * @template T - The callback return type
   * @param {Ctx | FabricContractContext | undefined} ctx - The chaincode context supplying the stub
   * @param {string | undefined} event - Preferred operation key for event selection
   * @param {function(): Promise<T>} fn - Callback executed within the scope
   * @return {Promise<T>} The callback result
   */
  protected async withEventScope<T>(
    ctx: Ctx | FabricContractContext | undefined,
    event: string | undefined,
    fn: () => Promise<T>
  ): Promise<T> {
    const stub = ctx ? ((ctx as any).stub as any) : undefined;
    return await withFabricEventScope(
      stub,
      {
        preferredTable: Model.tableName(this.clazz),
        preferredEvent: event,
      },
      fn
    );
  }

  /**
   * @description Wraps transaction execution in the contract event scope
   * @summary Derives the preferred operation from the transaction method name (`create`/`createAll`/`update`/`updateAll`/`delete`/`deleteAll`) and runs the base transaction around-hook inside {@link withEventScope}.
   * @param {Ctx} ctx - The Fabric chaincode transaction context
   * @param {unknown} fn - The transaction callback function or method name
   * @param {any} parameters - The transaction parameters
   * @return {Promise<void>} Promise that resolves when the transaction completes
   */
  override async aroundTransaction(
    ctx: Ctx,
    fn: unknown,
    parameters: any
  ): Promise<void> {
    const methodName =
      typeof fn === "string" ? fn : (fn as { name?: string } | undefined)?.name;
    const event = methodName ? CONTRACT_EVENT_BY_METHOD[methodName] : undefined;
    return (await this.withEventScope(ctx, event, async () =>
      super.aroundTransaction(ctx, fn as never, parameters)
    )) as void;
  }

  async listBy(
    ctx: Ctx | FabricContractContext,
    key: string | keyof M,
    order: string,
    ...args: any[]
  ): Promise<M[] | string> {
    const { ctxArgs, log } = (
      await this.logCtx([...args, ctx], PreparedStatementKeys.LIST_BY, true)
    ).for(this.listBy);
    log.info(
      `Running listBy key ${key as string}, order ${order} and args ${ctxArgs}`
    );
    return this.repo.listBy(
      key as keyof M,
      order as OrderDirection,
      ...ctxArgs
    );
  }

  async paginateBy(
    ctx: Ctx | FabricContractContext,
    key: string | keyof M,
    order: string,
    ref: Omit<DirectionLimitOffset, "direction"> | string = {
      offset: 1,
      limit: 10,
    },
    ...args: any[]
  ): Promise<SerializedPage<M> | string> {
    const { ctxArgs, log } = (
      await this.logCtx([...args, ctx], PreparedStatementKeys.PAGE_BY, true)
    ).for(this.paginateBy);
    log.info(
      `Running paginateBy key ${key as string}, order ${order} with size ${(ref as any).limit} and args ${ctxArgs}`
    );
    return this.repo.paginateBy(
      key as keyof M,
      order as any,
      ref as any,
      ...ctxArgs
    );
  }

  async page(
    ctx: Ctx | FabricContractContext,
    value: string,
    direction: string | OrderDirection = OrderDirection.ASC,
    ref: Omit<DirectionLimitOffset, "direction"> | string = {
      offset: 1,
      limit: 10,
    },
    ...args: any[]
  ): Promise<SerializedPage<M> | string> {
    const { ctxArgs, log } = (
      await this.logCtx([...args, ctx], PreparedStatementKeys.PAGE, true)
    ).for(this.page);
    log.info(
      `Paging ${Model.tableName(this.clazz)} by default query attributes`
    );
    const reference =
      typeof ref === "string"
        ? (JSON.parse(ref) as Omit<DirectionLimitOffset, "direction">) ||
          ({} as Omit<DirectionLimitOffset, "direction">)
        : ref;
    return this.repo.page(
      value,
      direction as OrderDirection,
      reference as Omit<DirectionLimitOffset, "direction">,
      ...ctxArgs
    );
  }

  async findOneBy(
    ctx: Ctx | FabricContractContext,
    key: string | keyof M,
    value: any,
    ...args: any[]
  ): Promise<M | string> {
    const { ctxArgs, log } = (
      await this.logCtx([...args, ctx], PreparedStatementKeys.FIND_ONE_BY, true)
    ).for(this.findOneBy);
    log.info(
      `Running findOneBy key ${key as string}, value: ${value} with args ${ctxArgs}`
    );
    return this.repo.findOneBy(key as keyof M, value, ...ctxArgs);
  }

  async statement(
    ctx: Ctx | FabricContractContext,
    method: string,
    ...args: any[]
  ): Promise<any> {
    const { ctxArgs, log } = (
      await this.logCtx([...args, ctx], PersistenceKeys.STATEMENT, true)
    ).for(this.statement);
    log.info(`Running statement ${method} with args ${ctxArgs}`);
    return this.repo.statement(method, ...ctxArgs);
  }

  async countOf(
    ctx: Ctx | FabricContractContext,
    key?: string | keyof M,
    ...args: any[]
  ): Promise<number | string> {
    const { ctxArgs, log } = (
      await this.logCtx([...args, ctx], PreparedStatementKeys.COUNT_OF, true)
    ).for(this.countOf);
    log.info(`Running countOf${key ? ` key ${key as string}` : ""}`);
    return this.repo.countOf(key as keyof M | undefined, ...ctxArgs);
  }

  async maxOf(
    ctx: Ctx | FabricContractContext,
    key: string | keyof M,
    ...args: any[]
  ): Promise<M[keyof M] | string> {
    const { ctxArgs, log } = (
      await this.logCtx([...args, ctx], PreparedStatementKeys.MAX_OF, true)
    ).for(this.maxOf);
    log.info(`Running maxOf key ${key as string}`);
    return this.repo.maxOf(key as keyof M, ...ctxArgs);
  }

  async minOf(
    ctx: Ctx | FabricContractContext,
    key: string | keyof M,
    ...args: any[]
  ): Promise<M[keyof M] | string> {
    const { ctxArgs, log } = (
      await this.logCtx([...args, ctx], PreparedStatementKeys.MIN_OF, true)
    ).for(this.minOf);
    log.info(`Running minOf key ${key as string}`);
    return this.repo.minOf(key as keyof M, ...ctxArgs);
  }

  async avgOf(
    ctx: Ctx | FabricContractContext,
    key: string | keyof M,
    ...args: any[]
  ): Promise<number | string> {
    const { ctxArgs, log } = (
      await this.logCtx([...args, ctx], PreparedStatementKeys.AVG_OF, true)
    ).for(this.avgOf);
    log.info(`Running avgOf key ${key as string}`);
    return this.repo.avgOf(key as keyof M, ...ctxArgs);
  }

  async sumOf(
    ctx: Ctx | FabricContractContext,
    key: string | keyof M,
    ...args: any[]
  ): Promise<number | string> {
    const { ctxArgs, log } = (
      await this.logCtx([...args, ctx], PreparedStatementKeys.SUM_OF, true)
    ).for(this.sumOf);
    log.info(`Running sumOf key ${key as string}`);
    return this.repo.sumOf(key as keyof M, ...ctxArgs);
  }

  async distinctOf(
    ctx: Ctx | FabricContractContext,
    key: string | keyof M,
    ...args: any[]
  ): Promise<M[keyof M][] | string> {
    const { ctxArgs, log } = (
      await this.logCtx([...args, ctx], PreparedStatementKeys.DISTINCT_OF, true)
    ).for(this.distinctOf);
    log.info(`Running distinctOf key ${key as string}`);
    return this.repo.distinctOf(key as keyof M, ...ctxArgs);
  }

  async groupOf(
    ctx: Ctx | FabricContractContext,
    key: string | keyof M,
    ...args: any[]
  ): Promise<Record<string, M[]> | string> {
    const { ctxArgs, log } = (
      await this.logCtx([...args, ctx], PreparedStatementKeys.GROUP_OF, true)
    ).for(this.groupOf);
    log.info(`Running groupOf key ${key as string}`);
    return this.repo.groupOf(key as keyof M, ...ctxArgs);
  }

  /**
   * @description Creates a single model in the state database
   * @summary Enforces `@BlockOperations` for create, merges transient data, creates the model through the repository inside the deterministic event scope and returns the public projection of the created model.
   * @param {Ctx} ctx - The Fabric chaincode context
   * @param {string | M} model - The model instance or serialized model JSON
   * @param {...any[]} args - Additional arguments
   * @return {Promise<string | M>} Promise resolving to the created public model
   * @throws {ForbiddenError} When create is blocked by `@BlockOperations`
   * @throws {AuthorizationError} When the caller is not allowed to write mirrored data
   */
  async create(
    context: Ctx | FabricContractContext,
    model: string | M,
    ...args: any[]
  ): Promise<string | M> {
    this.assertOperationAllowed(
      OperationKeys.CREATE,
      BulkCrudOperationKeys.CREATE_ALL
    );
    if (typeof model === "string") model = this.deserialize<M>(model) as M;
    const { log, ctxArgs, ctx } = (
      await this.logCtx(
        [...args, context],
        OperationKeys.CREATE,
        true
      )
    ).for(this.create);
    return await this.withEventScope(ctx, OperationKeys.CREATE, async () => {
      this.ensureMirrorWritePermissions(ctx);
      log.info(`CONTRACT CREATE, ${ctxArgs}`);

      log.info(`Creating model: ${JSON.stringify(model)}`);

      const transient = this.getTransientData(ctx);

      log.info(`Merging transient data...`);
      model = Model.merge(model, transient, this.clazz) as M;

      try {
        log.info(
          `CREATE materialized model for ${this.clazz.name}: ${JSON.stringify(
            model
          )}`
        );
        log.info(
          `CREATE materialized pk for ${this.clazz.name}: ${String(
            Model.pk(model as M, true)
          )}`
        );
      } catch (e) {
        log.warn(
          `CREATE materialized model logging failed for ${this.clazz.name}: ${e}`
        );
      }

      const created = await this.repo.create(model, ...ctxArgs);

      return this.toPublicResult(created);
    });
  }

  /**
   * @description Reads a single model from the state database
   * @summary Enforces `@BlockOperations` for read and delegates to the repository's read method.
   * @param {Ctx} ctx - The Fabric chaincode context
   * @param {PrimaryKeyType | string} key - The key of the model to read
   * @param {...any[]} args - Additional arguments
   * @return {Promise<M | string>} Promise resolving to the retrieved model
   * @throws {ForbiddenError} When read is blocked by `@BlockOperations`
   */
  async read(
    ctx: Ctx | FabricContractContext,
    key: PrimaryKeyType | string,
    ...args: any[]
  ): Promise<M | string> {
    this.assertOperationAllowed(
      OperationKeys.READ,
      BulkCrudOperationKeys.READ_ALL
    );
    const { log, ctxArgs } = (
      await this.logCtx([...args, ctx], OperationKeys.READ, true)
    ).for(this.create);
    log.info(`reading entry with pk ${key} `);

    return this.repo.read(key, ...ctxArgs);
  }

  protected getTransientData(ctx: FabricContractContext): any {
    const transientMap = ctx.stub.getTransient();
    let transient: any = {};

    if (transientMap.has(this.repo["tableName"])) {
      transient = JSON.parse(
        (
          transientMap.get(this.repo["tableName"]) as unknown as Buffer
        )?.toString("utf8") as string
      );
    }

    return transient;
  }

  protected deserializeBulkModels(models: string): M[] {
    const parsed = JSON.parse(models);
    if (!Array.isArray(parsed))
      throw new SerializationError(
        new Error("Bulk payload must be an array of serialized models")
      );
    const hydrated = parsed.map((entry: string | Record<string, any>) => {
      const serialized =
        typeof entry === "string"
          ? entry
          : JSON.stringify(
              Object.fromEntries(
                Object.entries(entry).filter(
                  ([key]) => key !== FabricModelKeys.OVERRIDES
                )
            )
          );
      return new this.clazz(this.deserialize(serialized));
    }) as M[];
    return hydrated;
  }

  /**
   * @description Updates a single model in the state database
   * @summary Enforces `@BlockOperations` for update, merges transient data, updates the model through the repository inside the deterministic event scope and returns the public projection of the updated model.
   * @param {Ctx} ctx - The Fabric chaincode context
   * @param {string | M} model - The model instance or serialized model JSON
   * @param {...any[]} args - Additional arguments
   * @return {Promise<string | M>} Promise resolving to the updated public model
   * @throws {ForbiddenError} When update is blocked by `@BlockOperations`
   * @throws {AuthorizationError} When the caller is not allowed to write mirrored data
   */
  async update(
    context: Ctx | FabricContractContext,
    model: string | M,
    ...args: any[]
  ): Promise<string | M> {
    this.assertOperationAllowed(
      OperationKeys.UPDATE,
      BulkCrudOperationKeys.UPDATE_ALL
    );
    if (typeof model === "string") model = this.deserialize<M>(model) as M;

    const { log, ctxArgs, ctx } = (
      await this.logCtx(
        [...args, context],
        OperationKeys.UPDATE,
        true
      )
    ).for(this.update);
    return await this.withEventScope(ctx, OperationKeys.UPDATE, async () => {
      this.ensureMirrorWritePermissions(ctx);

      log.info(`Updating model: ${JSON.stringify(model)}`);

      const transient = this.getTransientData(ctx);

      log.info(`Merging transient data...`);
      model = Model.merge(model, transient, this.clazz) as M;
      const updated = await this.repo.update(model, ...ctxArgs);
      return this.toPublicResult(updated);
    });
  }

  /**
   * @description Deletes a single model from the state database
   * @summary Enforces `@BlockOperations` for delete and removes the model through the repository inside the deterministic event scope.
   * @param {Ctx} ctx - The Fabric chaincode context
   * @param {PrimaryKeyType | string} key - The key of the model to delete
   * @param {...any[]} args - Additional arguments
   * @return {Promise<M | string>} Promise resolving to the deleted model
   * @throws {ForbiddenError} When delete is blocked by `@BlockOperations`
   * @throws {AuthorizationError} When the caller is not allowed to write mirrored data
   */
  async delete(
    ctx: Ctx | FabricContractContext,
    key: PrimaryKeyType | string,
    ...args: any[]
  ): Promise<M | string> {
    this.assertOperationAllowed(
      OperationKeys.DELETE,
      BulkCrudOperationKeys.DELETE_ALL
    );
    const {
      log,
      ctxArgs,
      ctx: fabricCtx,
    } = (await this.logCtx([...args, ctx], OperationKeys.DELETE, true)).for(
      this.delete
    );
    return await this.withEventScope(
      fabricCtx,
      OperationKeys.DELETE,
      async () => {
        this.ensureMirrorWritePermissions(fabricCtx);
        log.info(`deleting entry with pk ${key} `);
        return this.repo.delete(String(key), ...ctxArgs);
      }
    );
  }

  /**
   * @description Deletes multiple models from the state database
   * @summary Enforces `@BlockOperations` for bulk delete, deletes through the repository inside the deterministic event scope and returns public projections of the deleted models.
   * @param {Ctx} ctx - The Fabric chaincode context
   * @param {PrimaryKeyType[] | string} keys - The keys of the models to delete, or their JSON array serialization
   * @param {...any[]} args - Additional arguments
   * @return {Promise<M[] | string>} Promise resolving to the deleted public models
   * @throws {ForbiddenError} When bulk delete is blocked by `@BlockOperations`
   * @throws {AuthorizationError} When the caller is not allowed to write mirrored data
   */
  async deleteAll(
    ctx: Ctx | FabricContractContext,
    keys: PrimaryKeyType[] | string,
    ...args: any[]
  ): Promise<M[] | string> {
    this.assertOperationAllowed(
      OperationKeys.DELETE,
      BulkCrudOperationKeys.DELETE_ALL
    );
    if (typeof keys === "string") keys = JSON.parse(keys) as string[];
    const { ctxArgs, ctx: fabricCtx } = (
      await this.logCtx([...args, ctx], BulkCrudOperationKeys.DELETE_ALL, true)
    ).for(this.deleteAll);
    return await this.withEventScope(
      fabricCtx,
      OperationKeys.DELETE,
      async () => {
        this.ensureMirrorWritePermissions(fabricCtx);
        const deleted = await this.repo.deleteAll(keys, ...ctxArgs);
        return deleted.map((c) => this.toPublicResult(c));
      }
    );
  }

  /**
   * @description Reads multiple models from the state database
   * @summary Enforces `@BlockOperations` for bulk read and delegates to the repository's readAll method.
   * @param {Ctx} ctx - The Fabric chaincode context
   * @param {PrimaryKeyType[] | string} keys - The keys of the models to read, or their JSON array serialization
   * @param {...any[]} args - Additional arguments
   * @return {Promise<M[] | string>} Promise resolving to the retrieved models
   * @throws {ForbiddenError} When bulk read is blocked by `@BlockOperations`
   */
  async readAll(
    ctx: Ctx | FabricContractContext,
    keys: PrimaryKeyType[] | string,
    ...args: any[]
  ): Promise<M[] | string> {
    this.assertOperationAllowed(
      OperationKeys.READ,
      BulkCrudOperationKeys.READ_ALL
    );
    if (typeof keys === "string") keys = JSON.parse(keys) as string[];
    const { ctxArgs } = (
      await this.logCtx([...args, ctx], BulkCrudOperationKeys.READ_ALL, true)
    ).for(this.create);
    return this.repo.readAll(keys, ...ctxArgs);
  }

  /**
   * @description Updates multiple models in the state database
   * @summary Enforces `@BlockOperations` for bulk update, merges transient data, updates through the repository inside the deterministic event scope and returns public projections of the updated models.
   * @param {Ctx} ctx - The Fabric chaincode context
   * @param {string | M[]} models - The models to update, or their JSON array serialization
   * @param {...any[]} args - Additional arguments
   * @return {Promise<string | M[]>} Promise resolving to the updated public models
   * @throws {ForbiddenError} When bulk update is blocked by `@BlockOperations`
   * @throws {AuthorizationError} When the caller is not allowed to write mirrored data
   */
  async updateAll(
    context: Ctx | FabricContractContext,
    models: string | M[],
    ...args: any[]
  ): Promise<string | M[]> {
    this.assertOperationAllowed(
      OperationKeys.UPDATE,
      BulkCrudOperationKeys.UPDATE_ALL
    );
    if (typeof models === "string") models = this.deserializeBulkModels(models);
    const { log, ctxArgs, ctx } = (
      await this.logCtx(
        [...args, context],
        BulkCrudOperationKeys.UPDATE_ALL,
        true
      )
    ).for(this.updateAll);
    return await this.withEventScope(ctx, OperationKeys.UPDATE, async () => {
      this.ensureMirrorWritePermissions(ctx);

      const transient = this.getTransientData(ctx);

      log.info(`Merging transient data...`);
      models = (models as M[]).map((m, i) => {
        const t = Array.isArray(transient) ? transient[i] : transient;
        return Model.merge(m, t || {}, this.clazz) as M;
      });

      log.info(`adding ${models.length} entries to the table`);

      const updated = await this.repo.updateAll(
        models as unknown as M[],
        ...ctxArgs
      );
      return updated.map((c) => this.toPublicResult(c));
    });
  }

  /**
   * @description Executes a query with the specified conditions and options.
   * @summary Provides a simplified way to query the database with common query parameters.
   * @param {Condition<M>} condition - The condition to filter records.
   * @param orderBy - The field to order results by.
   * @param {OrderDirection} [order=OrderDirection.ASC] - The sort direction.
   * @param {OrderDirection} [order=OrderDirection.ASC] - The sort direction.
   * @param {number} [limit] - Optional maximum number of results to return.
   * @param {number} [skip] - Optional number of results to skip.
   * @return {Promise<M[]>} The query results as model instances.
   */
  async query(
    context: Ctx | FabricContractContext,
    condition: Condition<M> | string,
    orderBy: string | keyof M,
    order: OrderDirection | string = OrderDirection.ASC,
    limit?: number,
    skip?: number,
    ...args: any[]
  ): Promise<M[] | string> {
    const { ctxArgs } = (
      await this.logCtx([...args, context], PersistenceKeys.QUERY, true)
    ).for(this.create);
    return this.repo.query(
      condition as Condition<M>,
      orderBy as keyof M,
      order as OrderDirection,
      limit,
      skip,
      ...ctxArgs
    );
  }

  /**
   * @description Executes a raw query against the state database
   * @summary Delegates to the repository's raw method
   * @param {Ctx} ctx - The Fabric chaincode context
   * @param {any} rawInput - The query to execute
   * @param {boolean} docsOnly - Whether to return only documents
   * @param {...any[]} args - Additional arguments
   * @return {Promise<any>} Promise resolving to the query results
   */
  async raw(
    ctx: Ctx | FabricContractContext,
    rawInput: MangoQuery,
    docsOnly: boolean,
    ...args: any[]
  ): Promise<any> {
    const { ctxArgs } = (await this.logCtx([...args, ctx], "raw", true)).for(
      this.raw
    );
    return FabricCrudContract.adapter.raw(rawInput, docsOnly, ...ctxArgs);
  }

  protected serialize(model: M): string {
    return FabricCrudContract.serializer.serialize(model);
  }

  protected deserialize<M extends Model>(str: string): M {
    return (
      FabricCrudContract.serializer as unknown as Serializer<M>
    ).deserialize(str);
  }

  protected async init(ctx: Ctx | FabricContractContext): Promise<void> {
    const { log } = (
      await this.logCtx([ctx], PersistenceKeys.INITIALIZATION, true)
    ).for(this.init);
    log.info(`Running contract ${this.getName()} initialization...`);
    this.initialized = true;
    log.info(`Contract initialization completed.`);
  }

  async healthcheck(
    ctx: Ctx | FabricContractContext
  ): Promise<string | healthcheck> {
    const { log } = (await this.logCtx([ctx], "healthcheck", true)).for(
      this.healthcheck
    );
    log.info(`Running Healthcheck: ${this.initialized}...`);
    return {
      healthcheck: this.initialized,
      version: VERSION,
      package: PACKAGE_NAME,
    };
  }

  /**
   * @description Creates multiple models in the state database
   * @summary Enforces `@BlockOperations` for bulk create, merges transient data, creates through the repository inside the deterministic event scope and returns public projections of the created models.
   * @param {Ctx} ctx - The Fabric chaincode context
   * @param {string | M[]} models - The models to create, or their JSON array serialization
   * @param {...any[]} args - Additional arguments
   * @return {Promise<string | M[]>} Promise resolving to the created public models
   * @throws {ForbiddenError} When bulk create is blocked by `@BlockOperations`
   * @throws {AuthorizationError} When the caller is not allowed to write mirrored data
   */
  async createAll(
    context: Ctx | FabricContractContext,
    models: string | M[],
    ...args: any[]
  ): Promise<string | M[]> {
    this.assertOperationAllowed(
      OperationKeys.CREATE,
      BulkCrudOperationKeys.CREATE_ALL
    );
    if (typeof models === "string") models = this.deserializeBulkModels(models);
    const { log, ctxArgs, ctx } = (
      await this.logCtx(
        [...args, context],
        BulkCrudOperationKeys.CREATE_ALL,
        true
      )
    ).for(this.createAll);
    return await this.withEventScope(ctx, OperationKeys.CREATE, async () => {
      this.ensureMirrorWritePermissions(ctx);

      const transient = this.getTransientData(ctx);

      log.info(`Merging transient data...`);
      models = (models as M[]).map((m, i) => {
        const t = Array.isArray(transient) ? transient[i] : transient;
        return Model.merge(m, t || {}, this.clazz) as M;
      });

      log.info(`adding ${models.length} entries to the table`);

      const created = await this.repo.createAll(
        models as unknown as M[],
        ...ctxArgs
      );
      return created.map((c) => this.toPublicResult(c));
    });
  }

  /**
   * @description Projects a model to its public result shape
   * @summary Segregates the model to its public fields and re-attaches the primary key when segregation omitted it, preserving the primary key in create/update/bulk responses for fully segregated models.
   * @param {M} model - The full model instance
   * @return {M} A new model instance containing only public fields plus the primary key
   */
  protected toPublicResult(model: M): M {
    const publicModel = (Model.segregate(model).model || {}) as Record<
      string,
      any
    >;
    const pk = Model.pk(this.clazz) as keyof M;
    const pkValue = model[pk];
    if (
      publicModel[pk as string] === undefined &&
      pkValue !== undefined &&
      pkValue !== null
    ) {
      publicModel[pk as string] = pkValue;
    }
    return new this.clazz(publicModel);
  }

  /**
   * @description Verifies that an operation is permitted by model metadata
   * @summary Checks `@BlockOperations` for the single operation and, when provided, the bulk operation on the contract model class.
   * @param {string} operation - The single-operation key to check (for example `OperationKeys.CREATE`)
   * @param {string} [bulkOperation] - Optional bulk-operation key to check
   * @return {void}
   * @throws {ForbiddenError} When the operation is blocked by `@BlockOperations`
   */
  protected assertOperationAllowed(
    operation: string,
    bulkOperation?: string
  ): void {
    const clazz = this.clazz as any;
    const blocked =
      isOperationBlocked(clazz, operation as any) ||
      (bulkOperation
        ? isOperationBlocked(clazz, "bulk" as any, bulkOperation)
        : false);
    if (blocked) {
      throw new ForbiddenError(
        `Operation "${operation}" is blocked by @BlockOperations for ${this.clazz.name}.`
      );
    }
  }

  protected ensureMirrorWritePermissions(ctx: FabricContractContext): void {
    const mirrorMeta = Model.mirroredAt(this.clazz);
    if (!mirrorMeta) return;
    if (!ctx || !ctx.get("allowMirroring")) return;
    if (mirrorMeta.allow && !mirrorMeta.allow(FabricCrudContract.adapter, ctx))
      return;
    const msp = extractMspId(ctx.identity);
    if (
      msp &&
      (mspIdMatches(msp, mirrorMeta.mspId) ||
        (mirrorMeta.condition && mirrorMeta.condition(msp)))
    ) {
      throw new AuthorizationError(
        `Organization ${msp} is not authorized to modify mirrored data`
      );
    }
  }

  protected logCtx<
    ARGS extends any[] = any[],
    METHOD extends MethodOrOperation = MethodOrOperation,
  >(
    args: MaybeContextualArg<FabricContractContext, ARGS>,
    operation: METHOD
  ): FabricContextualizedArgs<ARGS, METHOD extends string ? true : false>;
  protected logCtx<
    ARGS extends any[] = any[],
    METHOD extends MethodOrOperation = MethodOrOperation,
  >(
    args: MaybeContextualArg<FabricContractContext, ARGS>,
    operation: METHOD,
    allowCreate: false
  ): FabricContextualizedArgs<ARGS, METHOD extends string ? true : false>;
  protected logCtx<
    ARGS extends any[] = any[],
    METHOD extends MethodOrOperation = MethodOrOperation,
  >(
    args: MaybeContextualArg<FabricContractContext, ARGS>,
    operation: METHOD,
    allowCreate: true,
    overrides?: Partial<FabricFlags<any>>
  ): Promise<
    FabricContextualizedArgs<ARGS, METHOD extends string ? true : false>
  >;
  protected logCtx<
    ARGS extends any[] = any[],
    METHOD extends MethodOrOperation = MethodOrOperation,
  >(
    args: MaybeContextualArg<FabricContractContext, ARGS>,
    operation: METHOD,
    allowCreate: boolean = false,
    overrides?: Partial<FabricFlags<any>>
  ):
    | Promise<
        FabricContextualizedArgs<ARGS, METHOD extends string ? true : false>
      >
    | FabricContextualizedArgs<ARGS, METHOD extends string ? true : false> {
    const ctx = args.pop();
    if (!ctx || !ctx.stub) {
      throw new MissingContextError(`No valid context provided...`);
    }
    const contextualized = FabricCrudContract.adapter["logCtx"](
      [this.clazz as any, ...args] as any,
      operation,
      allowCreate as any,
      allowCreate && overrides ? ctx.accumulate(overrides) : ctx
    ) as
      | FabricContextualizedArgs<ARGS, METHOD extends string ? true : false>
      | Promise<
          FabricContextualizedArgs<ARGS, METHOD extends string ? true : false>
        >;
    function squashArgs(ctx: FabricContextualizedArgs) {
      ctx.ctxArgs.shift(); // removes added model to args
      return ctx as any;
    }

    if (!(contextualized instanceof Promise)) return squashArgs(contextualized);
    return contextualized.then(squashArgs);
  }
}
