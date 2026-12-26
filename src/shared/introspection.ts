import { Constructor, Metadata } from "@decaf-ts/decoration";
import { Model } from "@decaf-ts/decorator-validation";
import { Context, ContextualArgs } from "@decaf-ts/core";
import { InternalError } from "@decaf-ts/db-decorators";
import { FabricModelKeys } from "./constants";
import type {
  ChaincodeMetadata,
  CollectionResolver,
  MirrorMetadata,
  SubmissionMode,
} from "./decorators";
import type { PeerConfig } from "./types";

/**
 * @description Checks whether a model has private Fabric data
 * @summary Reads the `@privateData()` metadata flag from the model constructor.
 * @template M The model type.
 * @param {M | Constructor<M>} model - The model instance or constructor to inspect.
 * @returns {boolean} `true` when the model declares private data.
 * @function isPrivate
 * @memberOf module:for-fabric
 */
export function isPrivate<M extends Model>(
  model: M | Constructor<M>
): boolean {
  return !!Metadata.get(
    typeof model !== "function" ? (model.constructor as any) : model,
    FabricModelKeys.PRIVATE
  );
}

/**
 * @description Checks whether a model has shared Fabric data
 * @summary Reads the `@sharedData()` metadata flag from the model constructor.
 * @template M The model type.
 * @param {M | Constructor<M>} model - The model instance or constructor to inspect.
 * @returns {boolean} `true` when the model declares shared data.
 * @function isShared
 * @memberOf module:for-fabric
 */
export function isShared<M extends Model>(model: M | Constructor<M>): boolean {
  return !!Metadata.get(
    typeof model !== "function" ? (model.constructor as any) : model,
    FabricModelKeys.SHARED
  );
}

/**
 * @description Checks whether a model is mirrored
 * @summary Reads the mirror metadata flag declared by `@mirror()` from the model constructor.
 * @template M The model type.
 * @param {M | Constructor<M>} model - The model instance or constructor to inspect.
 * @returns {boolean} `true` when mirror metadata is present.
 * @function mirrored
 * @memberOf module:for-fabric
 */
export function mirrored<M extends Model>(
  model: M | Constructor<M>
): boolean {
  return Metadata.get(
    typeof model !== "function" ? (model.constructor as any) : model,
    Metadata.key(FabricModelKeys.FABRIC, FabricModelKeys.MIRROR)
  );
}

/**
 * @description Resolves the owner value of a model instance
 * @summary Reads the owned-by property metadata and returns the corresponding value from the model instance.
 * @template M The model type.
 * @param {M} model - The model instance to inspect.
 * @returns {string | undefined} The owner value, or `undefined` when the model has no owned-by metadata.
 * @function ownerOf
 * @memberOf module:for-fabric
 */
export function ownerOf<M extends Model>(model: M): string | undefined {
  const meta = Metadata.get(
    model.constructor as any,
    Metadata.key(FabricModelKeys.FABRIC, FabricModelKeys.OWNED_BY)
  );
  if (!meta) return undefined;
  return model[meta as keyof M] as string;
}

/**
 * @description Reads mirror metadata for a model
 * @summary Returns the mirror metadata declared by `@mirror()` for the model constructor.
 * @template M The model type.
 * @param {M | Constructor<M>} model - The model instance or constructor to inspect.
 * @returns {MirrorMetadata | undefined} The mirror metadata, or `undefined` when undeclared.
 * @function mirroredAt
 * @memberOf module:for-fabric
 */
export function mirroredAt<M extends Model>(
  model: M | Constructor<M>
): MirrorMetadata | undefined {
  const constr =
    typeof model !== "function" ? (model.constructor as any) : model;
  return Metadata.get(
    constr as any,
    Metadata.key(FabricModelKeys.FABRIC, FabricModelKeys.MIRROR)
  );
}

/**
 * @description Resolves private and shared collection names for a model
 * @summary Returns the private and shared collection declarations from the model's Fabric metadata, defaulting each list to empty.
 * @template M The model type.
 * @param {M | Constructor<M>} model - The model instance or constructor to inspect.
 * @returns {Object} The private and shared collection declarations.
 * @function collectionsFor
 * @memberOf module:for-fabric
 */
export function collectionsFor<M extends Model>(
  model: M | Constructor<M>
): {
  privateCols: (string | CollectionResolver)[];
  sharedCols: (string | CollectionResolver)[];
} {
  const privateKey = Metadata.key(FabricModelKeys.PRIVATE);
  const sharedKey = Metadata.key(FabricModelKeys.SHARED);

  const constr = typeof model === "function" ? model : model.constructor;

  const privateMeta: { collections: string[] } = Metadata.get(
    constr as any,
    privateKey
  );
  const sharedMeta: { collections: string[] } = Metadata.get(
    constr as any,
    sharedKey
  );

  return {
    privateCols: privateMeta?.collections || [],
    sharedCols: sharedMeta?.collections || [],
  };
}

/**
 * @description Resolves the chaincode name for a model
 * @summary Returns the literal chaincode name when declared, or invokes the configured resolver with the peer config, contextual args and a final context instance. Returns `undefined` when no resolver is declared.
 * @template M The model type.
 * @param {Constructor<M>} model - The model constructor to inspect.
 * @param {PeerConfig} config - The peer configuration passed to resolvers.
 * @param {...ContextualArgs<any>} args - Additional resolver arguments; the trailing argument must be a Context when a resolver function is used.
 * @returns {string | undefined | Promise<string | undefined>} The resolved chaincode name.
 * @function chaincodeOf
 * @memberOf module:for-fabric
 */
export function chaincodeOf<M extends Model>(
  model: Constructor<M>,
  config: PeerConfig,
  ...args: ContextualArgs<any>
): string | undefined | Promise<string | undefined> {
  const m: ChaincodeMetadata = Metadata.get(
    model as any,
    FabricModelKeys.CHAINCODE
  );
  if (!m || !m.resolver) return undefined;
  if (typeof m.resolver === "string") return m.resolver;
  const ctx = args.pop();
  if (!ctx || !(ctx instanceof Context))
    throw new InternalError(`No context provided for chaincode resolution`);
  return m.resolver(model, config, ...(args as any[]), ctx);
}

/**
 * @description Resolves the contract name for a model
 * @summary Returns the literal contract name when declared, or invokes the configured resolver with the peer config, contextual args and a final context instance. Returns `undefined` when no resolver is declared.
 * @template M The model type.
 * @param {Constructor<M>} model - The model constructor to inspect.
 * @param {PeerConfig} config - The peer configuration passed to resolvers.
 * @param {...ContextualArgs<any>} args - Additional resolver arguments; the trailing argument must be a Context when a resolver function is used.
 * @returns {string | undefined | Promise<string | undefined>} The resolved contract name.
 * @function contractOf
 * @memberOf module:for-fabric
 */
export function contractOf<M extends Model>(
  model: Constructor<M>,
  config: PeerConfig,
  ...args: ContextualArgs<any>
): string | undefined | Promise<string | undefined> {
  const m: ChaincodeMetadata = Metadata.get(
    model as any,
    FabricModelKeys.CONTRACT
  );
  if (!m || !m.resolver) return undefined;
  if (typeof m.resolver === "string") return m.resolver;
  const ctx = args.pop();
  if (!ctx || !(ctx instanceof Context))
    throw new InternalError(`No context provided for contract resolution`);
  return m.resolver(model, config, ...(args as any[]), ctx);
}

/**
 * @description Resolves the channel name for a model
 * @summary Returns the literal channel name when declared, or invokes the configured resolver with the peer config, contextual args and a final context instance. Returns `undefined` when no resolver is declared.
 * @template M The model type.
 * @param {Constructor<M>} model - The model constructor to inspect.
 * @param {PeerConfig} config - The peer configuration passed to resolvers.
 * @param {...ContextualArgs<any>} args - Additional resolver arguments; the trailing argument must be a Context when a resolver function is used.
 * @returns {string | undefined | Promise<string | undefined>} The resolved channel name.
 * @function channelOf
 * @memberOf module:for-fabric
 */
export function channelOf<M extends Model>(
  model: Constructor<M>,
  config: PeerConfig,
  ...args: ContextualArgs<any>
): string | undefined | Promise<string | undefined> {
  const m: ChaincodeMetadata = Metadata.get(
    model as any,
    FabricModelKeys.CHANNEL
  );
  if (!m || !m.resolver) return undefined;
  if (typeof m.resolver === "string") return m.resolver;
  const ctx = args.pop();
  if (!ctx || !(ctx instanceof Context))
    throw new InternalError(`No context provided for channel resolution`);
  return m.resolver(model, config, ...(args as any[]), ctx);
}

/**
 * @description Resolves the submission mode for a model
 * @summary Returns the literal submission mode when declared, or invokes the configured resolver with the peer config, contextual args and a final context instance. Returns `undefined` when no resolver is declared.
 * @template M The model type.
 * @param {Constructor<M> | M} model - The model constructor or instance to inspect.
 * @param {PeerConfig} config - The peer configuration passed to resolvers.
 * @param {...ContextualArgs<any>} args - Additional resolver arguments; the trailing argument must be a Context when a resolver function is used.
 * @returns {SubmissionMode | undefined | Promise<SubmissionMode | undefined>} The resolved submission mode.
 * @function submissionOf
 * @memberOf module:for-fabric
 */
export function submissionOf<M extends Model>(
  model: Constructor<M> | M,
  config: PeerConfig,
  ...args: ContextualArgs<any>
): SubmissionMode | undefined | Promise<SubmissionMode | undefined> {
  const constr = typeof model === "function" ? model : model.constructor;
  const m: ChaincodeMetadata<SubmissionMode> = Metadata.get(
    constr as any,
    FabricModelKeys.SUBMISSION
  );
  if (!m || !m.resolver) return undefined;
  if (typeof m.resolver === "string") return m.resolver as SubmissionMode;
  const ctx = args.pop();
  if (!ctx || !(ctx instanceof Context))
    throw new InternalError(`No context provided for submission resolution`);
  return m.resolver(
    constr as Constructor<Model>,
    config,
    ...(args as any[]),
    ctx
  );
}
