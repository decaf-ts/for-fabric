import {
  Adapter,
  AuthorizationError,
  Repo,
  Context,
  UnsupportedError,
  Repository,
  ContextOf,
  ContextualArgs,
} from "@decaf-ts/core";
import {
  generated,
  InternalError,
  NotFoundError,
  onCreate,
  onDelete,
  onRead,
  onUpdate,
  readonly,
  transient,
  ValidationError,
  DBKeys,
  DBOperations,
  on,
} from "@decaf-ts/db-decorators";
import { Model, required } from "@decaf-ts/decorator-validation";
import { FabricModelKeys } from "./constants";
import type { Context as HLContext } from "fabric-contract-api";
import { ClientIdentity } from "fabric-shim-api";
import { FabricERC20Contract } from "../contracts/erc20/erc20contract";
import {
  apply,
  Constructor,
  Decoration,
  metadata,
  Metadata,
  prop,
  propMetadata,
} from "@decaf-ts/decoration";
import { FabricFlags, PeerConfig } from "./types";
import { toPascalCase } from "@decaf-ts/logging";
import { FabricContractFlags } from "../contracts/types";
import "../shared/overrides";
import { type FabricContractContext } from "../contracts/ContractContext";
import { mspIdMatches } from "./msp";

export type ResolverFunction<T> = (
  model: Constructor<Model<any>>,
  config: PeerConfig,
  ...args: ContextualArgs<any>
) => Promise<T> | T;

export const DefaultContractResolver = (
  model: Constructor<Model<any>>,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _config?: PeerConfig,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  ...args: ContextualArgs<any>
) => {
  return model.name + "Contract";
};

export type SubmissionMode = "legacy" | "gateway";

export type SubmissionResolverFunction = ResolverFunction<SubmissionMode>;

export type ChaincodeMetadata<T = string> = {
  resolver: string | ResolverFunction<T>;
};

export function contract(resolver: any) {
  const meta: ChaincodeMetadata = { resolver };
  return metadata(FabricModelKeys.CONTRACT, meta);
}

export function chaincode(resolver: any) {
  const meta: ChaincodeMetadata = { resolver };
  return metadata(FabricModelKeys.CHAINCODE, meta);
}

export function channel(resolver: any) {
  const meta: ChaincodeMetadata = { resolver };
  return metadata(FabricModelKeys.CHANNEL, meta);
}

/**
 * @description Extracts the MSP ID from either a string or ClientIdentity object
 * @param identity - The identity value which can be a string MSP ID or ClientIdentity object
 * @returns The MSP ID as a string, or undefined if not available
 */
export function extractMspId(
  identity: string | ClientIdentity | undefined
): string | undefined {
  if (!identity) return undefined;
  if (typeof identity === "string") return identity;
  return identity.getMSPID();
}

/**
 * Decorator for marking methods that require ownership authorization.
 * Checks the owner of the token before allowing the method to be executed.
 *
 * @example
 * ```typescript
 * class TokenContract extends Contract {
 *   @Owner()
 *   async Mint(ctx: Context, amount: number) {
 *     // Mint token logic
 *   }
 * }
 * ```
 *
 * @returns {MethodDecorator} A method decorator that checks ownership authorization.
 */
export function Owner() {
  return function (
    target: any,
    propertyKey: string,
    descriptor: PropertyDescriptor
  ) {
    const originalMethod = descriptor.value;

    descriptor.value = async function (
      this: FabricERC20Contract,
      ...args: any[]
    ) {
      const ctx: HLContext = args[0];
      const acountId = ctx.clientIdentity.getID();

      const select = await (this as FabricERC20Contract)[
        "tokenRepository"
      ].select();

      const tokens = await select.execute(ctx);

      if (tokens.length == 0) {
        throw new NotFoundError("No tokens avaialble");
      }

      if (tokens.length > 1) {
        throw new NotFoundError(`To many token available : ${tokens.length}`);
      }

      if (tokens[0].owner != acountId) {
        throw new AuthorizationError(
          `User not authorized to run ${propertyKey} on the token`
        );
      }

      return await originalMethod.apply(this, args);
    };

    return descriptor;
  };
}

export async function ownedByOnCreate<
  M extends Model<boolean>,
  R extends Repo<M>,
  V,
>(
  this: R,
  context: ContextOf<R>,
  data: V,
  key: keyof M,
  model: M
): Promise<void> {
  const { stub } = context as any;

  const allowGenerationOverride =
    context.getOrUndefined("allowGenerationOverride") || false;

  const creator = await stub.getCreator();
  let owner = creator.mspid;
  context.logger.info(
    `Expected mspid to be ${model[key]} | ${owner}. \n Using allowGenerationOverride: ${allowGenerationOverride}`
  );

  if (allowGenerationOverride) owner = model[key] ? model[key] : owner;

  const setOwnedByKeyValue = function <M extends Model>(
    target: M,
    propertyKey: string,
    value: string | number | bigint
  ) {
    Object.defineProperty(target, propertyKey, {
      enumerable: true,
      writable: false,
      configurable: true,
      value: value,
    });
  };

  setOwnedByKeyValue(model, key as string, owner);
}

export function ownedBy() {
  function ownedBy() {
    return function (obj: any, attribute?: any) {
      return apply(
        required(),
        generated(),
        readonly(),
        onCreate(ownedByOnCreate),
        propMetadata(
          Metadata.key(FabricModelKeys.FABRIC, FabricModelKeys.OWNED_BY),
          attribute
        )
      )(obj, attribute);
    };
  }

  return Decoration.for(FabricModelKeys.OWNED_BY)
    .define({
      decorator: ownedBy,
      args: [],
    })
    .apply();
}

export async function transactionIdOnCreate<
  M extends Model<boolean>,
  R extends Repo<M>,
  V,
>(
  this: R,
  context: ContextOf<R>,
  data: V,
  key: keyof M,
  model: M
): Promise<void> {
  const allowGenerationOverride =
    context.getOrUndefined("allowGenerationOverride") || false;
  if (allowGenerationOverride && typeof model[key] !== "undefined") return;
  const { stub } = context as any;
  model[key] = stub.getTxID();
}

export function transactionId() {
  function transactionId() {
    return function (obj: any, attribute?: any) {
      return apply(
        required(),
        readonly(),
        onCreate(transactionIdOnCreate),
        onUpdate(transactionIdOnCreate),
        propMetadata(
          Metadata.key(
            FabricModelKeys.FABRIC,
            attribute,
            FabricModelKeys.TRANSACTION_ID
          ),
          attribute
        )
      )(obj, attribute);
    };
  }

  return Decoration.for(FabricModelKeys.TRANSACTION_ID)
    .define({
      decorator: transactionId,
      args: [],
    })
    .apply();
}

export type MirrorCondition = (msp: string) => boolean;
export type MirrorAllowFunction = (
  adapter: Adapter<any, any, any, any>,
  context: Context<FabricContractFlags>
) => boolean;

export type MirrorMetadata = {
  condition?: MirrorCondition;
  allow?: MirrorAllowFunction;
  resolver: CollectionResolver | string;
  mspId: string;
};

function shouldAllowMirrorExecution(
  adapter: Adapter<any, any, any, any>,
  context: Context<FabricContractFlags>,
  data?: Pick<MirrorMetadata, "allow">
): boolean {
  if (data?.allow && !data.allow(adapter, context)) return false;
  return !!context.get("allowMirroring");
}

export async function evalMirrorMetadata<M extends Model>(
  model: M,
  resolver: undefined | string | CollectionResolver,
  ctx: Context<FabricContractFlags>
) {
  let collection: CollectionResolver | string | undefined = resolver;
  if (typeof collection !== "string") {
    try {
      const owner =
        Model.ownerOf(model) || ctx.get("stub").getCreator().toString();
      if (resolver && typeof resolver === "function")
        collection = await resolver(model, owner, ctx);
    } catch (e: unknown) {
      throw new InternalError(`Failed to resolve collection mirror name: ${e}`);
    }
  }

  if (!collection || typeof collection !== "string")
    throw new InternalError(
      `No collection found model ${model.constructor.name}`
    );
  return collection;
}

export async function createMirrorHandler<
  M extends Model,
  R extends Repository<M, any>,
>(
  this: R,
  context: Context<FabricContractFlags>,
  data: MirrorMetadata,
  key: keyof M,
  model: M
): Promise<void> {
  if (
    !shouldAllowMirrorExecution(
      this.adapter as Adapter<any, any, any, any>,
      context,
      data
    )
  )
    return;
  const collection = await evalMirrorMetadata(model, data.resolver, context);
  const fabricCtx = context as FabricContractContext;
  const sourceModel = model;
  // Put mirror flags directly on context so adapter.prepare() and adapter.create() can see them
  fabricCtx.put("mirror" as any, true);
  fabricCtx.put("mirrorCollection" as any, collection);
  try {
    const repo = this.override(
      Object.assign({}, (this as any)._overrides, {
        mirror: true,
        mirrorCollection: collection,
        ignoreValidation: true,
        ignoreHandlers: true,
      } as any)
    );
    const mirror = await repo.create(sourceModel, context);
    context.logger.info(
      `Mirror for ${Model.tableName(this.class)} created with ${Model.pk(model) as string}: ${mirror[Model.pk(model)]}`
    );
  } finally {
    // Clean up mirror flags from context
    fabricCtx.put("mirror" as any, undefined);
    fabricCtx.put("mirrorCollection" as any, undefined);
  }
}

export async function updateMirrorHandler<
  M extends Model,
  R extends Repository<M, any>,
>(
  this: R,
  context: Context<FabricContractFlags>,
  data: MirrorMetadata,
  key: keyof M,
  model: M
): Promise<void> {
  if (
    !shouldAllowMirrorExecution(
      this.adapter as Adapter<any, any, any, any>,
      context,
      data
    )
  )
    return;
  const collection = await evalMirrorMetadata(model, data.resolver, context);
  const fabricCtx = context as FabricContractContext;
  const sourceModel = model;
  fabricCtx.put("mirror" as any, true);
  fabricCtx.put("mirrorCollection" as any, collection);
  try {
    const repo = this.override(
      Object.assign({}, (this as any)._overrides, {
        mirror: true,
        mirrorCollection: collection,
        ignoreValidation: true,
        ignoreHandlers: true,
        applyUpdateValidation: false,
        mergeForUpdate: false,
      } as any)
    );
    await repo.update(sourceModel, context);
    context.logger.info(
      `Mirror for ${Model.tableName(this.class)} updated: ${(model as any)[Model.pk(model)]}`
    );
  } finally {
    fabricCtx.put("mirror" as any, undefined);
    fabricCtx.put("mirrorCollection" as any, undefined);
  }
}

/**
 * @description Removes a mirrored record from its mirror collection
 * @summary Sets mirror context flags and deletes the record directly through the adapter using the mirror metadata key. A missing record (`NotFoundError`) is tolerated so mirror cleanup stays idempotent, while other adapter errors propagate.
 * @template M - The model type
 * @template R - The repository type
 * @param {Context<FabricContractFlags>} context - The operation context
 * @param {MirrorMetadata} data - Mirror metadata describing the mirror collection and MSP
 * @param {string} key - The primary key property
 * @param {M} model - The model instance being deleted
 * @return {Promise<void>} Resolves when mirror deletion completes
 * @throws {Error} Propagates adapter errors other than `NotFoundError`
 * @function deleteMirrorHandler
 * @memberOf module:for-fabric.shared
 */
export async function deleteMirrorHandler<
  M extends Model,
  R extends Repository<M, any>,
>(
  this: R,
  context: Context<FabricContractFlags>,
  data: MirrorMetadata,
  key: keyof M,
  model: M
): Promise<void> {
  if (
    !shouldAllowMirrorExecution(
      this.adapter as Adapter<any, any, any, any>,
      context,
      data
    )
  )
    return;
  const collection = await evalMirrorMetadata(model, data.resolver, context);
  const fabricCtx = context as FabricContractContext;
  fabricCtx.put("mirror" as any, true);
  fabricCtx.put("mirrorCollection" as any, collection);
  fabricCtx.put("segregated" as any, collection);
  try {
    const pkProp = Model.pk(model) as keyof M;
    const id = model[pkProp];
    try {
      await (this.adapter as any).delete(this.class as any, id, context);
    } catch (e: unknown) {
      if (!(e instanceof NotFoundError)) throw e;
    }
    context.logger.info(
      `Mirror for ${Model.tableName(this.class)} deleted: ${String(id)}`
    );
  } finally {
    fabricCtx.put("mirror" as any, undefined);
    fabricCtx.put("mirrorCollection" as any, undefined);
    fabricCtx.put("segregated" as any, undefined);
  }
}

/**
 * @description Guards mirrored models against writes from the mirror organization
 * @summary Computes the caller MSP and rejects the write with `AuthorizationError` when the caller matches the mirror MSP (comparing short org names and channel MSP ids through {@link mspIdMatches}) or satisfies the mirror condition.
 * @template M - The model type
 * @template R - The repository type
 * @param {Context<FabricContractFlags>} context - The operation context carrying the caller identity
 * @param {MirrorMetadata} data - Mirror metadata describing the mirror MSP and optional condition
 * @param {string} key - The primary key property
 * @param {M} model - The model instance being written
 * @return {Promise<void>} Resolves when the write is allowed
 * @throws {AuthorizationError} When the caller is the mirror organization or the condition rejects it
 * @function mirrorWriteGuard
 * @memberOf module:for-fabric.shared
 */
export async function mirrorWriteGuard<
  M extends Model,
  R extends Repository<M, any>,
>(
  this: R,
  context: Context<FabricContractFlags>,
  data: MirrorMetadata,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  key: keyof M,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  model: M
): Promise<void> {
  if (
    !shouldAllowMirrorExecution(
      this.adapter as Adapter<any, any, any, any>,
      context,
      data
    )
  )
    return;
  const msp = extractMspId(
    context.get("identity") as string | ClientIdentity | undefined
  );
  if (!msp) return;
  if (
    mspIdMatches(msp, data.mspId) ||
    (data.condition && data.condition(msp))
  ) {
    throw new AuthorizationError(
      `Organization ${msp} is not authorized to modify mirrored data`
    );
  }
}

/**
 * @description Routes reads to the mirror collection for the mirror organization
 * @summary Resolves the mirror collection and, when the caller MSP matches the mirror MSP (through {@link mspIdMatches}) or satisfies the mirror condition, marks the context fully segregated and redirects reads exclusively to the mirror collection. Non-matching organizations keep the normal public/mirror-aware read flow.
 * @template M - The model type
 * @template R - The repository type
 * @param {Context<FabricContractFlags>} context - The operation context carrying the caller identity
 * @param {MirrorMetadata} data - Mirror metadata describing the mirror collection, MSP and optional condition
 * @param {string} key - The primary key property
 * @param {M} model - The model instance being read
 * @return {Promise<void>} Resolves after mirror routing decisions are applied
 * @function readMirrorHandler
 * @memberOf module:for-fabric.shared
 */
export async function readMirrorHandler<
  M extends Model,
  R extends Repository<M, any>,
>(
  this: R,
  context: Context<FabricContractFlags>,
  data: MirrorMetadata,
  key: keyof M,
  model: M
): Promise<void> {
  if (
    !shouldAllowMirrorExecution(
      this.adapter as Adapter<any, any, any, any>,
      context,
      data
    )
  )
    return;
  const msp = extractMspId(
    context.get("identity") as string | ClientIdentity | undefined
  );

  if (!msp) return;

  const collection = await evalMirrorMetadata(model, data.resolver, context);
  const fabricCtx = context as FabricContractContext;
  const matches =
    mspIdMatches(msp, data.mspId) ||
    (data.condition && data.condition(msp));

  if (matches) {
    context.logger.info(
      `Mirror read: MSP ${msp} matches, routing reads to mirror collection ${collection}`
    );
    // Route reads exclusively through the mirror collection
    fabricCtx.put("mirror" as any, true);
    fabricCtx.put("mirrorCollection" as any, collection);
    fabricCtx.put("fullySegregated", true);
    fabricCtx.readFrom(collection);
  }
  // When MSP does NOT match, normal read flow — all data is in public state
}

export function mirror(
  collection: CollectionResolver | string,
  mspId: string
): (target: any, key?: any) => any;
export function mirror(
  collection: CollectionResolver | string,
  mspId: string,
  condition: MirrorCondition
): (target: any, key?: any) => any;
export function mirror(
  collection: CollectionResolver | string,
  mspId: string,
  condition: undefined,
  allow: MirrorAllowFunction
): (target: any, key?: any) => any;
export function mirror(
  collection: CollectionResolver | string,
  mspId: string,
  condition: MirrorCondition,
  allow: MirrorAllowFunction
): (target: any, key?: any) => any;
export function mirror(
  collection: CollectionResolver | string,
  mspIdOrCondition?: string | MirrorCondition,
  conditionOrAllow?: MirrorCondition | MirrorAllowFunction,
  allow?: MirrorAllowFunction
): (target: any, key?: any) => any {
  const isConditionOnly =
    typeof mspIdOrCondition !== "string" && Boolean(mspIdOrCondition);
  const mspId = isConditionOnly
    ? undefined
    : (mspIdOrCondition as string | undefined);
  const cond = isConditionOnly
    ? (mspIdOrCondition as MirrorCondition)
    : (conditionOrAllow as MirrorCondition | undefined);
  const allowPredicate = isConditionOnly
    ? (conditionOrAllow as MirrorAllowFunction | undefined)
    : allow;

  function mirror(
    resolver: CollectionResolver | string,
    mspId: string,
    condition?: MirrorCondition,
    allow?: MirrorAllowFunction
  ) {
    const meta: MirrorMetadata = {
      condition: condition,
      allow: allow,
      mspId: mspId,
      resolver: resolver,
    };
    return apply(
      metadata(
        Metadata.key(FabricModelKeys.FABRIC, FabricModelKeys.MIRROR),
        meta
      ),
      // Read handler runs early (priority 30) to set up context before any reads
      onRead(readMirrorHandler as any, meta, { priority: 30 }),
      // Write guards — reject matching MSPs before any processing
      onCreate(mirrorWriteGuard as any, meta, { priority: 20 }),
      onUpdate(mirrorWriteGuard as any, meta, { priority: 20 }),
      onDelete(mirrorWriteGuard as any, meta, { priority: 20 }),
      // Mirror sync handlers — write full model after other handlers (priority 100)
      onCreate(createMirrorHandler as any, meta, { priority: 100 }),
      onUpdate(updateMirrorHandler as any, meta, { priority: 100 }),
      onDelete(deleteMirrorHandler as any, meta, { priority: 100 })
    );
  }

  return Decoration.for(FabricModelKeys.MIRROR)
    .define({
      decorator: mirror,
      args: [collection, mspId, cond, allowPredicate],
    })
    .apply();
}

export type CollectionResolver = <M extends Model>(
  model: M | Constructor<M>,
  msp?: string,
  ...args: any[]
) => string;

export const ModelCollection: CollectionResolver = <M extends Model>(
  model: M | Constructor<M>,
  mspId?: string
) => {
  const orgName =
    mspId || (typeof model !== "function" ? Model.ownerOf(model) : undefined);
  const constr = typeof model === "function" ? model : model.constructor;
  if (!orgName)
    throw new InternalError(
      `Model ${constr.name} is not owned by any organization. did you use @ownedBy() (or provide the name)?`
    );
  return `${toPascalCase(constr.name)}${orgName ? toPascalCase(orgName) : ""}`;
};

export function NamespaceCollection(namespace: string): CollectionResolver {
  return <M extends Model>(model: M | Constructor<M>, mspId?: string) => {
    const orgName =
      mspId || (typeof model !== "function" ? Model.ownerOf(model) : undefined);
    const constr = typeof model === "function" ? model : model.constructor;
    if (!orgName)
      throw new InternalError(
        `Model ${constr.name} is not owned by any organization. did you use @ownedBy() (or provide the name)?`
      );
    return `${namespace}${orgName ? toPascalCase(orgName) : ""}`;
  };
}

export const ImplicitPrivateCollection: CollectionResolver = <M extends Model>(
  model: M | Constructor<M>,
  mspId?: string
) => {
  const orgName =
    mspId || (typeof model !== "function" ? Model.ownerOf(model) : undefined);
  if (!orgName)
    throw new InternalError(
      `Model ${model.constructor.name} is not owned by any organization. did you use @ownedBy() (or provide the name)?`
    );
  return `__${toPascalCase(orgName)}PrivateCollection`;
};

export type SegregatedDataMetadata = {
  collections: string | CollectionResolver;
};

/**
 * @description Priority for early collection extraction (before pk generation at priority 60)
 * @summary This priority ensures collections are registered in context before any sequence
 * operations occur, allowing sequences to be replicated to private/shared collections.
 */
export const SEGREGATED_COLLECTION_EXTRACTION_PRIORITY = 35;

export function applySegregationFlags<M extends Model>(
  clazz: M,
  collections: string[],
  ctx: any
) {
  // Register collections early using readFrom - this allows sequence code
  // to know which collections to replicate to during pk generation
  if (collections.length > 0) {
    (ctx as FabricContractContext).readFrom(collections);
  }

  // Check if model is fully segregated (all non-pk properties are private/shared/transient).
  // Use Model.segregate() which is the canonical way to determine what's transient,
  // rather than reading DBKeys.TRANSIENT metadata which may not accumulate correctly
  // when class-level @privateData applies decorators iteratively.
  if (!ctx.isFullySegregated && collections.length) {
    if (!hasPublicProperties(clazz.constructor as Constructor<M>)) {
      ctx.markFullySegregated();
    }
  }
}

/**
 * @description Applies mirror routing flags to a read context
 * @summary When the model has mirror metadata and the caller MSP matches the mirror MSP (compared through {@link mspIdMatches}, tolerating short org names and channel MSP ids) or satisfies the mirror condition, marks the context as fully segregated and routes reads exclusively through the mirror collection, clearing any previously registered segregation collections.
 * @template M - The model type
 * @param {Adapter<any, any, any, any>} adapter - The adapter executing the read
 * @param {Constructor<M>} clazz - The model constructor
 * @param {string | undefined} msp - The caller MSP id
 * @param {FabricContractContext} ctx - The Fabric contract context to update
 * @return {Promise<void>} Resolves when flags are applied
 * @function applyMirrorFlags
 * @memberOf module:for-fabric.shared
 */
export async function applyMirrorFlags<M extends Model>(
  adapter: Adapter<any, any, any, any>,
  clazz: Constructor<M>,
  msp: string | undefined,
  ctx: FabricContractContext
) {
  const mirrorMeta = Model.mirroredAt(clazz);
  if (!mirrorMeta) return;
  if (!shouldAllowMirrorExecution(adapter, ctx, mirrorMeta)) return;
  if (!msp) return;
  const matches =
    mspIdMatches(msp, mirrorMeta.mspId) ||
    (mirrorMeta.condition && mirrorMeta.condition(msp));
  if (!matches) return;
  const collection = await evalMirrorMetadata(
    new clazz(),
    mirrorMeta.resolver,
    ctx
  );
  // Mirror MSP matches — route reads exclusively through the mirror
  // collection. Clear any previously registered collections so queries
  // go ONLY to the mirror, not to the regular private/shared ones.
  ctx.put("segregateRead", undefined);
  ctx.put("segregateReadStack", undefined);
  ctx.put("fullySegregated", true);
  ctx.put("mirror" as any, true);
  ctx.put("mirrorCollection" as any, collection);
  ctx.readFrom(collection);
}

function hasPublicProperties<M extends Model>(clazz: Constructor<M>): boolean {
  const attributes = Metadata.getAttributes(clazz) || [];
  const pk = Model.pk(clazz);
  const transientMeta = Metadata.get(clazz as any, DBKeys.TRANSIENT) || {};
  const privateMeta =
    Metadata.get(clazz as any, Metadata.key(FabricModelKeys.PRIVATE)) || {};
  const sharedMeta =
    Metadata.get(clazz as any, Metadata.key(FabricModelKeys.SHARED)) || {};

  return attributes.some((attr) => {
    if (attr === pk) return false;
    if (attr in transientMeta) return false;
    if (attr in privateMeta) return false;
    if (attr in sharedMeta) return false;
    return true;
  });
}

async function resolveOwnerMsp<M extends Model>(
  context: Context<FabricFlags>,
  model: M
): Promise<string | undefined> {
  const owner = Model.ownerOf(model);
  if (owner) return owner;
  const clazz = model.constructor as Constructor<M>;
  const ownerProp = Metadata.get(
    clazz as any,
    Metadata.key(FabricModelKeys.FABRIC, FabricModelKeys.OWNED_BY)
  ) as string | undefined;
  if (!ownerProp) return undefined;
  const stub = (context as any).stub as
    | {
        createCompositeKey?: (table: string, keys: string[]) => string;
        getState?: (key: string) => Promise<Uint8Array | string>;
      }
    | undefined;
  if (
    !stub ||
    typeof stub.createCompositeKey !== "function" ||
    typeof stub.getState !== "function"
  ) {
    return undefined;
  }
  const pk = Model.pk(clazz) as keyof M;
  const id = model[pk];
  if (id === undefined || id === null || id === "") return undefined;
  try {
    const composedKey = stub.createCompositeKey(Model.tableName(clazz), [
      String(id),
    ]);
    const raw = await stub.getState(composedKey);
    if (!raw || raw.length === 0) return undefined;
    const text =
      typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8");
    const parsed = JSON.parse(text);
    const value = parsed?.[ownerProp];
    return typeof value === "string" && value.length ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * @description Early handler to extract and register collections in context
 * @summary Runs with priority < 40 to extract collection names before pk generation (priority 60).
 * This allows FabricContractSequence to know which collections to replicate to. The owner MSP is
 * resolved from the owner override, the model's stored owner, or the stored public record's owner
 * property via the stub when the read-prefix model lacks an owner, falling back to the caller identity.
 * @template M - Type that extends Model
 * @param {ContextOf<Repository<M, any>>} context - The execution context
 * @param {SegregatedDataMetadata | SegregatedDataMetadata[]} data - The segregated data metadata
 * @param {string | string[]} keys - The property key(s) being segregated
 * @param {M} model - The model instance
 * @return {Promise<void>}
 */
export async function extractSegregatedCollections<M extends Model>(
  this: Repository<M, any>,
  context: ContextOf<typeof this>,
  data: SegregatedDataMetadata | SegregatedDataMetadata[],
  keys: keyof M | (keyof M)[],
  model: M
): Promise<void> {
  const dataArray = (
    Array.isArray(data) ? data : [data]
  ) as SegregatedDataMetadata[];

  const m =
    context.getOrUndefined("allowGenerationOverride") || false
      ? context.getOrUndefined("ownerOverride")
      : undefined;

  const msp =
    m ||
    (await resolveOwnerMsp(context, model)) ||
    extractMspId(context.get("identity"));

  if (!msp) {
    // Can't extract collections without MSP, will be caught by later handlers
    return;
  }

  const collections: string[] = [];
  for (const metadata of dataArray) {
    const collectionResolver = metadata.collections;
    const collection =
      typeof collectionResolver === "string"
        ? collectionResolver
        : collectionResolver(model, msp, context);
    if (collection && !collections.includes(collection)) {
      collections.push(collection);
    }
  }
  applySegregationFlags(model, collections, context);

  // Store segregation metadata per-sequence so FabricContractSequence can decide
  // where to store/replicate sequence records (public vs private/shared).
  //
  // - `@pk()` sequences use the shared name `${table}_pk` (no id component).
  // - `@sequence()` / persistent `@version(true)` sequences are per-model-instance:
  //   `${table}_${id}_${property}`.
  const keyArray = (Array.isArray(keys) ? keys : [keys]) as (keyof M)[];
  const pkKey = Model.pk(model.constructor as any) as keyof M;
  const pkSeqName = Model.sequenceName(model, "pk");

  const idValue = (model as any)[pkKey as any];
  const canBuildPerInstance =
    typeof idValue !== "undefined" && idValue !== null;

  // Always union collections for the pk sequence when the model uses segregated data.
  (context as any).setSequenceSegregation(
    pkSeqName,
    (context as any).isFullySegregated,
    collections
  );

  // For per-property sequences, only register when we can compute an id-scoped name.
  // This keeps sequences constrained to the collections the attribute exists in.
  if (canBuildPerInstance) {
    for (const k of keyArray) {
      const propSeqName = Model.sequenceName(model, String(idValue), String(k));
      (context as any).setSequenceSegregation(
        propSeqName,
        (context as any).isFullySegregated,
        collections
      );
    }
  }
}

export async function segregatedDataOnCreate<M extends Model>(
  this: Repository<M, any>,
  context: ContextOf<typeof this>,
  data: SegregatedDataMetadata | SegregatedDataMetadata[],
  keys: keyof M | (keyof M)[],
  model: M
): Promise<void> {
  const dataArray = (
    Array.isArray(data) ? data : [data]
  ) as SegregatedDataMetadata[];
  const keyArray = (Array.isArray(keys) ? keys : [keys]) as (keyof M)[];
  if (keyArray.length !== dataArray.length)
    throw new InternalError(
      `Segregated data keys and metadata length mismatch`
    );

  const msp =
    Model.ownerOf(model) ||
    extractMspId(
      context.get("identity") as string | ClientIdentity | undefined
    );
  if (!msp)
    throw new ValidationError(
      `There's no assigned organization for model ${model.constructor.name}`
    );

  const collectionResolver = dataArray[0].collections;
  const collection =
    typeof collectionResolver === "string"
      ? collectionResolver
      : collectionResolver(model, msp, context);

  // Validate all keys resolve to the same collection
  keyArray.forEach((_k, i) => {
    const c =
      typeof dataArray[i].collections === "string"
        ? dataArray[i].collections
        : dataArray[i].collections(model, msp, context);
    if (c !== collection)
      throw new UnsupportedError(
        `Segregated data collection mismatch: ${c} vs ${collection}`
      );
  });

  const keyStrings = keyArray.map((key) => String(key));
  // Store the segregated model — prepare() will filter to collection-specific fields
  (context as FabricContractContext).writeTo(collection, keyStrings);
}

/**
 * @description Registers segregation read collections for a loaded model
 * @summary Resolves the collection resolver for the model's segregated data and tells the Fabric context to read from it. The owner MSP is resolved from the owner override, the model's stored owner, or the stored public record's owner property via the stub when the read-prefix model lacks an owner, falling back to the caller identity.
 * @template M - The model type
 * @param {Repository<M, any>} this - The repository instance executing the read
 * @param {Context<FabricFlags>} context - The operation context
 * @param {SegregatedDataMetadata | SegregatedDataMetadata[]} data - Segregated data metadata
 * @param {string|Array<string>} keys - The segregated property key(s)
 * @param {M} model - The loaded model instance
 * @return {Promise<void>} Resolves after read collections are registered
 * @throws {InternalError} When keys and metadata lengths differ
 * @throws {ValidationError} When no owner MSP can be resolved
 * @throws {UnsupportedError} When keys resolve to different collections
 * @function segregatedDataOnRead
 * @memberOf module:for-fabric.shared
 */
export async function segregatedDataOnRead<M extends Model>(
  this: Repository<M, any>,
  context: Context<FabricFlags>,
  data: SegregatedDataMetadata | SegregatedDataMetadata[],
  keys: keyof M | (keyof M)[],
  model: M
): Promise<void> {
  const dataArray = (
    Array.isArray(data) ? data : [data]
  ) as SegregatedDataMetadata[];
  const keyArray = (Array.isArray(keys) ? keys : [keys]) as (keyof M)[];
  if (keyArray.length !== dataArray.length)
    throw new InternalError(
      `Segregated data keys and metadata length mismatch`
    );

  const m =
    context.getOrUndefined("allowGenerationOverride") || false
      ? context.getOrUndefined("ownerOverride")
      : undefined;

  const msp =
    m ||
    (await resolveOwnerMsp(context, model)) ||
    extractMspId(context.get("identity"));
  if (!msp)
    throw new ValidationError(
      `There's no assigned organization for model ${model.constructor.name}`
    );

  const collectionResolver = dataArray[0].collections;
  const collection =
    typeof collectionResolver === "string"
      ? collectionResolver
      : await collectionResolver(model, msp, context);

  (context as FabricContractContext).readFrom(collection);
}

export async function segregatedDataOnUpdate<M extends Model>(
  this: Repository<M, any>,
  context: ContextOf<typeof this>,
  data: SegregatedDataMetadata | SegregatedDataMetadata[],
  key: keyof M | (keyof M)[],
  model: M,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  oldModel: M
): Promise<void> {
  const dataArray = (
    Array.isArray(data) ? data : [data]
  ) as SegregatedDataMetadata[];
  const keyArray = (Array.isArray(key) ? key : [key]) as (keyof M)[];
  if (keyArray.length !== dataArray.length)
    throw new InternalError(
      `Segregated data keys and metadata length mismatch`
    );

  const msp =
    Model.ownerOf(model) ||
    extractMspId(
      context.get("identity") as string | ClientIdentity | undefined
    );
  if (!msp)
    throw new ValidationError(
      `There's no assigned organization for model ${model.constructor.name}`
    );

  const collectionResolver = dataArray[0].collections;
  const collection =
    typeof collectionResolver === "string"
      ? collectionResolver
      : collectionResolver(model, msp, context);

  keyArray.forEach((k, i) => {
    const c =
      typeof dataArray[i].collections === "string"
        ? dataArray[i].collections
        : dataArray[i].collections(model, msp, context);
    if (c !== collection)
      throw new UnsupportedError(
        `Segregated data collection mismatch: ${c} vs ${collection}`
      );
  });

  const keyStrings = (keyArray as (keyof M)[]).map((key) => String(key));
  // Store the original model — prepare() will filter to collection-specific fields
  (context as FabricContractContext).writeTo(collection, keyStrings);
}

export async function segregatedDataOnDelete<
  M extends Model,
  R extends Repository<M, any>,
  V extends SegregatedDataMetadata,
>(
  this: R,
  context: ContextOf<R>,
  data: V | V[],
  key: (keyof M)[],
  model: M
): Promise<void> {
  const dataArray = (Array.isArray(data) ? data : [data]) as V[];
  const keyArray = (Array.isArray(key) ? key : [key]) as (keyof M)[];
  if (keyArray.length !== dataArray.length)
    throw new InternalError(
      `Segregated data keys and metadata length mismatch`
    );

  const m =
    context.getOrUndefined("allowGenerationOverride") || false
      ? context.getOrUndefined("ownerOverride")
      : undefined;

  const msp =
    m ||
    Model.ownerOf(model) ||
    extractMspId(
      context.get("identity") as string | ClientIdentity | undefined
    );
  if (!msp)
    throw new ValidationError(
      `There's no assigned organization for model ${model.constructor.name}`
    );

  const collectionResolver = dataArray[0].collections;
  const collection =
    typeof collectionResolver === "string"
      ? collectionResolver
      : collectionResolver(model, msp, context);

  (context as FabricContractContext).readFrom(collection);
}

const collectionResolverIds = new WeakMap<CollectionResolver, number>();
let collectionResolverIdCounter = 0;

function collectionGroupName(collection: string | CollectionResolver): string {
  if (typeof collection === "string") return collection;
  let id = collectionResolverIds.get(collection);
  if (id === undefined) {
    id = ++collectionResolverIdCounter;
    collectionResolverIds.set(collection, id);
  }
  return `resolver:${id}`;
}

function segregated(
  collection: string | CollectionResolver,
  type: FabricModelKeys.PRIVATE | FabricModelKeys.SHARED,
  filter?: (propName: string) => boolean
) {
  return function innerSegregated(target: object, propertyKey?: any) {
    function segregatedDec(target: object, propertyKey?: any) {
      const key = Metadata.key(type, propertyKey);
      const constr: Constructor = target.constructor as Constructor;

      const meta = Metadata.get(constr as Constructor, key) || {};
      const collections = new Set(meta.collections || []);
      collections.add(collection);
      meta.collections = [...collections];
      Metadata.set(constr as Constructor, key, meta);

      const constrMeta = Metadata.get(constr as Constructor, type) || {};
      const constrCollections = new Set(constrMeta.collections || []);
      constrCollections.add(collection);
      constrMeta.collections = [...constrCollections];
      Metadata.set(constr as Constructor, type, constrMeta);

      const transientMeta =
        Metadata.get(constr as Constructor, DBKeys.TRANSIENT) || {};
      const updatedTransientMeta = {
        ...transientMeta,
        [propertyKey as any]: {},
      };
      Metadata.set(
        constr as Constructor,
        DBKeys.TRANSIENT,
        updatedTransientMeta
      );
    }

    const decs: any[] = [];
    if (!propertyKey) {
      // decorated at the class level
      const properties = Metadata.getAttributes(target as Constructor);
      properties?.forEach((p) => {
        if (!filter || filter(p)) {
          segregated(collection, type)((target as any).prototype, p);
        }
      });
      return target;
    } else {
      const groupName = collectionGroupName(collection);
      // Use different group names for extraction vs data handlers to prevent merging
      const extractGroupName = `${groupName}:extract`;
      const dataGroupName = `${groupName}:data`;
      const earlyExtractionMeta = { collections: collection };
      const earlyExtractionGroupSort = {
        priority: SEGREGATED_COLLECTION_EXTRACTION_PRIORITY,
        group: extractGroupName,
      };
      decs.push(
        prop(),
        transient(),
        segregatedDec,
        // Early extraction handlers - run BEFORE pk generation (priority 60)
        // This ensures collections are registered in context for sequence replication
        // We register for each operation explicitly to ensure proper handler lookup
        on(
          DBOperations.ALL,
          extractSegregatedCollections as any,
          earlyExtractionMeta,
          earlyExtractionGroupSort
        ),
        // Main handlers for segregated data operations (priority 95)
        onCreate(
          segregatedDataOnCreate,
          { collections: collection },
          {
            priority: 95,
            group: dataGroupName,
          }
        ),
        onRead(
          segregatedDataOnRead as any,
          { collections: collection },
          {
            priority: 95,
            group: dataGroupName,
          }
        ),
        onUpdate(
          segregatedDataOnUpdate as any,
          { collections: collection },
          {
            priority: 95,
            group: dataGroupName,
          }
        ),
        onDelete(
          segregatedDataOnDelete as any,
          { collections: collection },
          {
            priority: 95,
            group: dataGroupName,
          }
        )
      );
    }
    return apply(...decs)(target, propertyKey);
  };
}

export function privateData(
  collection: string | CollectionResolver = ImplicitPrivateCollection
) {
  function privateData(collection: string | CollectionResolver) {
    return segregated(collection, FabricModelKeys.PRIVATE);
  }

  return Decoration.for(FabricModelKeys.PRIVATE)
    .define({
      decorator: privateData,
      args: [collection],
    })
    .apply();
}

export function sharedData(collection: string | CollectionResolver) {
  function sharedData(collection: string | CollectionResolver) {
    return segregated(collection, FabricModelKeys.SHARED);
  }

  return Decoration.for(FabricModelKeys.SHARED)
    .define({
      decorator: sharedData,
      args: [collection],
    })
    .apply();
}

export function submission(
  resolver: SubmissionMode | SubmissionResolverFunction = "gateway"
) {
  const meta: ChaincodeMetadata<SubmissionMode> = { resolver };
  return metadata(FabricModelKeys.SUBMISSION, meta);
}
