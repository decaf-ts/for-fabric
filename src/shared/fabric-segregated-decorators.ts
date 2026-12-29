/**
 * @description Fabric private/shared data decorator and handler factories
 * @summary Provides the `@privateData()`, `@sharedData()`, `@submission()`, and
 * collection resolver helpers plus the segregated-data lifecycle handlers.
 * Ownership and mirror metadata are read through the static `Model.ownerOf` and
 * `Model.mirroredAt` helpers restored by the shared overrides, and the decorator
 * factories return their decorators directly on the import-time static contract
 * with no separate setup step.
 * @memberOf module:for-fabric.shared
 */
import {
  Adapter,
  UnsupportedError,
  Repository,
  Context,
  ContextOf,
} from "@decaf-ts/core";
import {
  InternalError,
  ValidationError,
  transient,
  DBKeys,
  DBOperations,
  onCreate,
  onDelete,
  onRead,
  onUpdate,
  on,
} from "@decaf-ts/db-decorators";
import { Model } from "@decaf-ts/decorator-validation";
import { FabricModelKeys } from "./constants";
import {
  apply,
  Constructor,
  Decoration,
  metadata,
  Metadata,
  prop,
} from "@decaf-ts/decoration";
import { FabricFlags } from "./types";
import { toPascalCase } from "@decaf-ts/logging";
import { ClientIdentity } from "fabric-shim-api";
import { type FabricContractContext } from "../contracts/ContractContext";
import {
  type CollectionResolver,
  extractMspId,
  type SubmissionMode,
  type SubmissionResolverFunction,
  type ChaincodeMetadata,
} from "./fabric-decorators";
import { evalMirrorMetadata } from "./fabric-mirror-decorators";
import { shouldAllowMirrorExecution } from "./fabric-decorator-helpers";

/**
 * @description Resolves the default Fabric collection name for a model
 * @summary Combines the Pascal-cased model name with the Pascal-cased owning
 * organization resolved from `mspId` or the model's `@ownedBy()` value via the
 * static `Model.ownerOf` helper.
 * @function ModelCollection
 * @type {CollectionResolver}
 * @memberOf module:for-fabric.shared
 */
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

/**
 * @description Builds a collection resolver prefixed with a namespace
 * @summary Returns a resolver that combines `namespace` with the Pascal-cased
 * owning organization resolved from `mspId` or the model's `@ownedBy()` value.
 * @param {string} namespace - The collection namespace prefix.
 * @returns {CollectionResolver} The namespace-qualified collection resolver.
 * @function NamespaceCollection
 * @memberOf module:for-fabric.shared
 */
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

/**
 * @description Resolves the implicit private collection name for a model
 * @summary Builds `__<Organization>PrivateCollection` from `mspId` or the
 * model's `@ownedBy()` value resolved through the static `Model.ownerOf` helper.
 * @function ImplicitPrivateCollection
 * @type {CollectionResolver}
 * @memberOf module:for-fabric.shared
 */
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

/**
 * @description Metadata describing segregated data access for a Fabric model property.
 * @summary Metadata describing segregated data access for a Fabric model property.
 */
export type SegregatedDataMetadata = {
  collections: string | CollectionResolver;
};

/**
 * @description Priority for early collection extraction (before pk generation at priority 60)
 * @summary This priority ensures collections are registered in context before any sequence
 * operations occur, allowing sequences to be replicated to private/shared collections.
 */
export const SEGREGATED_COLLECTION_EXTRACTION_PRIORITY = 35;

/**
 * @description Applies segregation flags to data being persisted or read.
 * @summary Applies segregation flags to data being persisted or read.
 * @param {any} clazz - The clazz input.
 * @param {any} collections - The collections input.
 * @param {any} ctx - The ctx input.
 * @returns {any} The resulting value.
 */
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
 * @description Applies mirroring flags to a Fabric contract context
 * @summary Resolves the model's mirror metadata through the static
 * `Model.mirroredAt` helper and marks the context for mirror execution or
 * bypass according to the configured MSP/condition and allow predicate.
 * @template M The model type extending `Model`.
 * @param {Adapter<any, any, any, any>} adapter - The active Fabric adapter.
 * @param {Constructor<M>} clazz - The model constructor being processed.
 * @param {string | undefined} msp - The resolved caller MSP ID.
 * @param {FabricContractContext} ctx - The Fabric contract context to update.
 * @returns {Promise<void>} Resolves after the context flags are applied.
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
    msp === mirrorMeta.mspId ||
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

/**
 * @description Early handler to extract and register collections in context
 * @summary Runs with priority < 40 to extract collection names before pk generation (priority 60).
 * This allows FabricContractSequence to know which collections to replicate to.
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
    m || Model.ownerOf(model) || extractMspId(context.get("identity"));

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

/**
 * @description Marks a property as segregated data handling for create operations.
 * @summary Marks a property as segregated data handling for create operations.
 * @param {any} this - The this input.
 * @param {any} context - The context input.
 * @param {any} data - The data input.
 * @param {any} keys - The keys input.
 * @param {any} model - The model input.
 * @returns {any} The resulting value.
 */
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
 * @description Marks a property as segregated data handling for read operations.
 * @summary Marks a property as segregated data handling for read operations.
 * @param {any} this - The this input.
 * @param {any} context - The context input.
 * @param {any} data - The data input.
 * @param {any} keys - The keys input.
 * @param {any} model - The model input.
 * @returns {any} The resulting value.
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
    m || Model.ownerOf(model) || extractMspId(context.get("identity"));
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

/**
 * @description Marks a property as segregated data handling for update operations.
 * @summary Marks a property as segregated data handling for update operations.
 * @param {any} this - The this input.
 * @param {any} context - The context input.
 * @param {any} data - The data input.
 * @param {any} key - The key input.
 * @param {any} model - The model input.
 * @param {any} oldModel - The oldModel input.
 * @returns {any} The resulting value.
 */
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

/**
 * @description Marks a property as segregated data handling for delete operations.
 * @summary Marks a property as segregated data handling for delete operations.
 * @param {any} this - The this input.
 * @param {any} context - The context input.
 * @param {any} data - The data input.
 * @param {any} key - The key input.
 * @param {any} model - The model input.
 * @returns {any} The resulting value.
 */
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
      const groupName =
        typeof collection === "string" ? collection : collection.toString();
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

/**
 * @description Declares private-data metadata and lifecycle handlers for a model
 * @summary Registers the `@privateData()` decoration for the given collection
 * resolver or literal collection name. The decorator relies on the static
 * Fabric overrides restored at import time; it returns its decoration factory
 * directly with no separate setup step.
 * @param {string | CollectionResolver} [collection=ImplicitPrivateCollection] - Private collection resolver or name.
 * @returns {any} The decoration factory for the `@privateData()` helper.
 * @function privateData
 * @memberOf module:for-fabric.shared
 */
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

/**
 * @description Declares shared-data metadata and lifecycle handlers for a model
 * @summary Registers the `@sharedData()` decoration for the given collection
 * resolver or literal collection name. The decorator relies on the static
 * Fabric overrides restored at import time; it returns its decoration factory
 * directly with no separate setup step.
 * @param {string | CollectionResolver} collection - Shared collection resolver or name.
 * @returns {any} The decoration factory for the `@sharedData()` helper.
 * @function sharedData
 * @memberOf module:for-fabric.shared
 */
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

/**
 * @description Declares the Fabric submission mode for a model
 * @summary Stores a literal submission mode or resolver function under the
 * Fabric submission metadata key. The mode is later read through the static
 * `Model.submissionOf` helper restored by the shared overrides; no explicit
 * installation call is needed.
 * @param {SubmissionMode | SubmissionResolverFunction} [resolver="gateway"] - Literal submission mode or resolver function.
 * @returns {PropertyDecorator | ClassDecorator} Metadata decorator applying the submission mode.
 * @function submission
 * @memberOf module:for-fabric.shared
 */
export function submission(
  resolver: SubmissionMode | SubmissionResolverFunction = "gateway"
) {
  const meta: ChaincodeMetadata<SubmissionMode> = { resolver };
  return metadata(FabricModelKeys.SUBMISSION, meta);
}
