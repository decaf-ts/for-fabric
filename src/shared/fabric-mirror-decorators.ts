/**
 * @description Fabric mirrored-data decorator and handler factories
 * @summary Provides the `@mirror()` decorator and the read/write mirror
 * handlers. Owner lookups use the static `Model.ownerOf` helper restored by the
 * shared overrides (not a separate free-reader module), and the decorator
 * factory relies on the import-time static contract with no separate setup step.
 * @memberOf module:for-fabric.shared
 */
import {
  Adapter,
  AuthorizationError,
  Context,
  Repository,
} from "@decaf-ts/core";
import {
  InternalError,
  onCreate,
  onDelete,
  onRead,
  onUpdate,
} from "@decaf-ts/db-decorators";
import { Model } from "@decaf-ts/decorator-validation";
import { FabricModelKeys } from "./constants";
import { ClientIdentity } from "fabric-shim-api";
import {
  apply,
  Decoration,
  metadata,
  Metadata,
} from "@decaf-ts/decoration";
import { FabricContractFlags } from "../contracts/types";
import { type FabricContractContext } from "../contracts/ContractContext";
import {
  type CollectionResolver,
  extractMspId,
} from "./fabric-decorators";
import { shouldAllowMirrorExecution } from "./fabric-decorator-helpers";

/**
 * @description Condition used to decide whether a mirrored record should be processed.
 * @summary Condition used to decide whether a mirrored record should be processed.
 */
export type MirrorCondition = (msp: string) => boolean;
/**
 * @description Function that authorizes mirroring for a given model and context.
 * @summary Function that authorizes mirroring for a given model and context.
 */
export type MirrorAllowFunction = (
  adapter: Adapter<any, any, any, any>,
  context: Context<FabricContractFlags>
) => boolean;

/**
 * @description Metadata describing mirror behavior for a model property.
 * @summary Metadata describing mirror behavior for a model property.
 */
export type MirrorMetadata = {
  condition?: MirrorCondition;
  allow?: MirrorAllowFunction;
  resolver: CollectionResolver | string;
  mspId: string;
};

/**
 * @description Resolves the mirror collection name for a model
 * @summary Returns a literal collection name unchanged or invokes a collection
 * resolver with the model, its owner (resolved through the static
 * `Model.ownerOf` helper or the Fabric creator identity), and context.
 * @template M The model type extending `Model`.
 * @param {M} model - The model instance being mirrored.
 * @param {undefined | string | CollectionResolver} resolver - Literal collection name, resolver function, or undefined.
 * @param {Context<FabricContractFlags>} ctx - The Fabric contract context.
 * @returns {Promise<string>} The resolved mirror collection name.
 * @throws {InternalError} When resolution fails or produces no collection name.
 * @function evalMirrorMetadata
 * @memberOf module:for-fabric.shared
 */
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

/**
 * @description Builds the mirror handler used during create operations.
 * @summary Builds the mirror handler used during create operations.
 * @param {any} this - The this input.
 * @param {any} context - The context input.
 * @param {any} data - The data input.
 * @param {any} key - The key input.
 * @param {any} model - The model input.
 * @returns {any} The resulting value.
 */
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

/**
 * @description Builds the mirror handler used during update operations.
 * @summary Builds the mirror handler used during update operations.
 * @param {any} this - The this input.
 * @param {any} context - The context input.
 * @param {any} data - The data input.
 * @param {any} key - The key input.
 * @param {any} model - The model input.
 * @returns {any} The resulting value.
 */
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
 * @description Builds the mirror handler used during delete operations.
 * @summary Builds the mirror handler used during delete operations.
 * @param {any} this - The this input.
 * @param {any} context - The context input.
 * @param {any} data - The data input.
 * @param {any} key - The key input.
 * @param {any} model - The model input.
 * @returns {any} The resulting value.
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
    const repo = this.override(
      Object.assign({}, (this as any)._overrides, {
        segregated: collection,
        mirror: true,
        ignoreValidation: true,
        ignoreHandlers: true,
      } as any)
    );
    try {
      await repo.delete(id as any, context);
    } catch {
      // May already be deleted by adapter.deleteSegregatedCollections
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
 * @description Guard that prevents direct writes to mirrored properties.
 * @summary Guard that prevents direct writes to mirrored properties.
 * @param {any} this - The this input.
 * @param {any} context - The context input.
 * @param {any} data - The data input.
 * @param {any} key - The key input.
 * @param {any} model - The model input.
 * @returns {any} The resulting value.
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
  if (msp === data.mspId || (data.condition && data.condition(msp))) {
    throw new AuthorizationError(
      `Organization ${msp} is not authorized to modify mirrored data`
    );
  }
}

/**
 * @description Builds the handler that resolves mirrored values on read.
 * @summary Builds the handler that resolves mirrored values on read.
 * @param {any} this - The this input.
 * @param {any} context - The context input.
 * @param {any} data - The data input.
 * @param {any} key - The key input.
 * @param {any} model - The model input.
 * @returns {any} The resulting value.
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
  const matches = msp === data.mspId || (data.condition && data.condition(msp));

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

/**
 * @description Declares Fabric mirroring metadata and handlers for a model
 * @summary Applies mirror metadata, read/write mirror guards and sync handlers
 * to the decorated target. The public overloads accept a collection resolver or
 * name plus the mirroring organization and optional condition/allow predicates.
 * The shared overrides are already applied at import time; the factory returns
 * its decorator directly with no separate setup step.
 * @param {CollectionResolver | string} collection - Mirror collection resolver or literal name.
 * @param {string} mspId - MSP ID owning the mirror evaluation.
 * @param {MirrorCondition} [condition] - Optional predicate selecting when the mirror condition applies.
 * @param {MirrorAllowFunction} [allow] - Optional predicate allowing mirror execution.
 * @returns {Function} The decorator applying mirror metadata and handlers.
 * @function mirror
 * @memberOf module:for-fabric.shared
 */
export function mirror(
  collection: CollectionResolver | string,
  mspId: string
): (target: any, key?: any) => any;
/**
 * @description Declares mirroring metadata for a model property.
 * @summary Declares mirroring metadata for a model property.
 * @param {any} collection - The collection input.
 * @param {any} mspId - The mspId input.
 * @param {any} condition - The condition input.
 * @returns {any} The resulting value.
 */
export function mirror(
  collection: CollectionResolver | string,
  mspId: string,
  condition: MirrorCondition
): (target: any, key?: any) => any;
/**
 * @description Declares mirroring metadata for a model property.
 * @summary Declares mirroring metadata for a model property.
 * @param {any} collection - The collection input.
 * @param {any} mspId - The mspId input.
 * @param {any} condition - The condition input.
 * @param {any} allow - The allow input.
 * @returns {any} The resulting value.
 */
export function mirror(
  collection: CollectionResolver | string,
  mspId: string,
  condition: undefined,
  allow: MirrorAllowFunction
): (target: any, key?: any) => any;
/**
 * @description Declares mirroring metadata for a model property.
 * @summary Declares mirroring metadata for a model property.
 * @param {any} collection - The collection input.
 * @param {any} mspId - The mspId input.
 * @param {any} condition - The condition input.
 * @param {any} allow - The allow input.
 * @returns {any} The resulting value.
 */
export function mirror(
  collection: CollectionResolver | string,
  mspId: string,
  condition: MirrorCondition,
  allow: MirrorAllowFunction
): (target: any, key?: any) => any;
/**
 * @description Declares mirroring metadata for a model property.
 * @summary Declares mirroring metadata for a model property.
 * @param {any} collection - The collection input.
 * @param {any} mspIdOrCondition - The mspIdOrCondition input.
 * @param {any} conditionOrAllow - The conditionOrAllow input.
 * @param {any} allow - The allow input.
 * @returns {any} The resulting value.
 */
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
