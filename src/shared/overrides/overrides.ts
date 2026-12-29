/**
 * @description Static Fabric shared override module
 * @summary Restores the Fabric `Model` statics and prototype helpers by
 * assigning them directly at import time, and registers the `"fabric"`
 * segregation classifier, `Model.prototype.isShared`/`isPrivate`, and the
 * `Model.isPrivate`/`isShared`/`mirrored`/`ownerOf`/`mirroredAt`/
 * `collectionsFor`/`chaincodeOf`/`contractOf`/`channelOf`/`submissionOf`
 * readers eagerly. This is the restored import-time/static contract: shared
 * modules and decorator factories rely on these assignments with no separate
 * setup step. `package.json#sideEffects` lists the shared override entries that
 * execute on import.
 * @memberOf module:for-fabric.shared
 */
import { Model } from "@decaf-ts/decorator-validation";
import { Constructor, Metadata } from "@decaf-ts/decoration";
import { FabricModelKeys } from "../constants";
import {
  InternalError,
  registerSegregateClassifier,
  type SegregateClassifierContext,
} from "@decaf-ts/db-decorators";
import {
  ChaincodeMetadata,
  CollectionResolver,
  MirrorMetadata,
} from "../decorators";
import { Context, ContextualArgs } from "@decaf-ts/core";
import type { PeerConfig } from "../types";

/**
 * @description Reports whether a Fabric model instance is shared
 * @summary Delegates to the static `Model.isShared` helper for the instance constructor.
 * @template M The model type extending `Model`.
 * @param {M} this - The model instance.
 * @returns {boolean} `true` when the model carries `@sharedData` metadata.
 * @function isShared
 * @memberOf module:for-fabric.shared
 */
Model.prototype.isShared = function isShared<M extends Model>(
  this: M
): boolean {
  return Model.isShared(this.constructor as Constructor<M>);
};

/**
 * @description Reports whether a Fabric model instance is private
 * @summary Delegates to the static `Model.isPrivate` helper for the instance constructor.
 * @template M The model type extending `Model`.
 * @param {M} this - The model instance.
 * @returns {boolean} `true` when the model carries `@privateData` metadata.
 * @function isPrivate
 * @memberOf module:for-fabric.shared
 */
Model.prototype.isPrivate = function isPrivate<M extends Model>(
  this: M
): boolean {
  return Model.isPrivate(this.constructor as Constructor<M>);
};

/**
 * @description Registers the Fabric segregation classifier at import time
 * @summary Extends `Model.segregate` with the Fabric-owned `public`,
 * `privates`, and `shared` buckets while keeping the single-pass segregation
 * loop owned by `@decaf-ts/db-decorators`. For each decorated property, a
 * non-transient value is added to `public`; properties decorated with
 * `@privateData` also populate `privates`; properties decorated with
 * `@sharedData` also populate `shared`. Fabric does not replace
 * `Model.prototype.segregate` or `Model.segregate`; the classifier is
 * registered eagerly when this module is imported.
 * @memberOf module:for-fabric.shared
 */
registerSegregateClassifier<{ privateKeys: string[]; sharedKeys: string[] }>(
  "fabric",
  {
    buckets: ["public", "privates", "shared"],
    prepare: (model: any) => {
      const privateProperties = Metadata.get(
        model.constructor as any,
        FabricModelKeys.PRIVATE
      );
      const sharedProperties = Metadata.get(
        model.constructor as any,
        FabricModelKeys.SHARED
      );
      return {
        privateKeys: Object.keys(privateProperties || {}),
        sharedKeys: Object.keys(sharedProperties || {}),
      };
    },
    classify: (
      { property, value, isTransient }: SegregateClassifierContext,
      state
    ) => {
      const prop = String(property);
      const isPrivate = state.privateKeys.includes(prop);
      const isShared = state.sharedKeys.includes(prop);
      const buckets: Record<string, any> = {};
      if (!isTransient) buckets.public = value;
      if (isPrivate) buckets.privates = value;
      if (isShared) buckets.shared = value;
      return Object.keys(buckets).length ? buckets : undefined;
    },
  }
);

/**
 * @description Reports whether a model is private to Fabric private data
 * @summary Checks for `@privateData` metadata on the model constructor.
 * @template M The model type extending `Model`.
 * @param {M | Constructor<M>} model - The model instance or constructor.
 * @returns {boolean} `true` when private-data metadata is present.
 * @function isPrivate
 * @memberOf module:for-fabric.shared
 */
(Model as any).isPrivate = function isPrivate<M extends Model>(
  model: M | Constructor<M>
): boolean {
  return !!Metadata.get(
    typeof model !== "function" ? (model.constructor as any) : model,
    FabricModelKeys.PRIVATE
  );
}.bind(Model);

/**
 * @description Reports whether a model uses Fabric shared collections
 * @summary Checks for `@sharedData` metadata on the model constructor.
 * @template M The model type extending `Model`.
 * @param {M | Constructor<M>} model - The model instance or constructor.
 * @returns {boolean} `true` when shared-data metadata is present.
 * @function isShared
 * @memberOf module:for-fabric.shared
 */
(Model as any).isShared = function isShared<M extends Model>(
  model: M | Constructor<M>
): boolean {
  return !!Metadata.get(
    typeof model !== "function" ? (model.constructor as any) : model,
    FabricModelKeys.SHARED
  );
}.bind(Model);

/**
 * @description Reports whether a model declares mirror metadata
 * @summary Reads the Fabric mirror metadata key for the model constructor.
 * @template M The model type extending `Model`.
 * @param {M | Constructor<M>} model - The model instance or constructor.
 * @returns {boolean} The stored mirror metadata, treated as a boolean flag.
 * @function mirrored
 * @memberOf module:for-fabric.shared
 */
(Model as any).mirrored = function mirrored<M extends Model>(
  model: M | Constructor<M>
): boolean {
  return Metadata.get(
    typeof model !== "function" ? (model.constructor as any) : model,
    Metadata.key(FabricModelKeys.FABRIC, FabricModelKeys.MIRROR)
  );
}.bind(Model);

/**
 * @description Resolves the owning organization value for a model instance
 * @summary Reads the `@ownedBy()` property key from Fabric metadata and returns
 * the instance value stored on that property.
 * @template M The model type extending `Model`.
 * @param {M} model - The model instance to inspect.
 * @returns {string | undefined} The owning organization value, or `undefined` when no owner metadata exists.
 * @function ownerOf
 * @memberOf module:for-fabric.shared
 */
(Model as any).ownerOf = function ownerOf<M extends Model>(
  model: M
): string | undefined {
  const meta = Metadata.get(
    model.constructor as any,
    Metadata.key(FabricModelKeys.FABRIC, FabricModelKeys.OWNED_BY)
  );
  if (!meta) return undefined;
  return model[meta as keyof M] as string;
}.bind(Model);

/**
 * @description Resolves mirror metadata for a model
 * @summary Reads the Fabric mirror metadata record for the model constructor or
 * instance constructor.
 * @template M The model type extending `Model`.
 * @param {M | Constructor<M>} model - The model instance or constructor.
 * @returns {MirrorMetadata | undefined} The mirror metadata, when configured.
 * @function mirroredAt
 * @memberOf module:for-fabric.shared
 */
(Model as any).mirroredAt = function mirroredAt<M extends Model>(
  model: M | Constructor<M>
): MirrorMetadata | undefined {
  model = typeof model !== "function" ? (model.constructor as any) : model;
  return Metadata.get(
    model as any,
    Metadata.key(FabricModelKeys.FABRIC, FabricModelKeys.MIRROR)
  );
}.bind(Model);

/**
 * @description Resolves the private and shared collections configured for a model
 * @summary Reads the `@privateData` and `@sharedData` metadata collection lists
 * for the model and returns them as `privateCols` and `sharedCols`.
 * @template M The model type extending `Model`.
 * @param {M | Constructor<M>} model - The model instance or constructor.
 * @returns {Object} The configured `privateCols` and `sharedCols` collections.
 * @function collectionsFor
 * @memberOf module:for-fabric.shared
 */
(Model as any).collectionsFor = function collectionsFor<M extends Model>(
  model: M | Constructor<M>
): {
  privateCols: (string | CollectionResolver)[];
  sharedCols: (string | CollectionResolver)[];
} {
  const privateKeys: string[] = [FabricModelKeys.PRIVATE] as string[];
  const sharedKeys: string[] = [FabricModelKeys.SHARED] as string[];

  const privateKey = Metadata.key(...privateKeys);
  const sharedKey = Metadata.key(...sharedKeys);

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
}.bind(Model);

/**
 * @description Resolves the Fabric chaincode for a model
 * @summary Reads the `@chaincode()` resolver metadata and returns the literal
 * string or resolves a function resolver with the peer config and context.
 * @template M The model type extending `Model`.
 * @param {Constructor<M>} model - The model constructor.
 * @param {PeerConfig} config - The peer configuration passed to function resolvers.
 * @param {...ContextualArgs<any>} args - Contextual arguments; the last argument must be the context for function resolvers.
 * @returns {string | undefined | Promise<string | undefined>} The resolved chaincode name, or `undefined` when unconfigured.
 * @throws {InternalError} When a function resolver is used without a context.
 * @function chaincodeOf
 * @memberOf module:for-fabric.shared
 */
(Model as any).chaincodeOf = function chaincodeOf<M extends Model>(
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
}.bind(Model);

/**
 * @description Resolves the Fabric contract for a model
 * @summary Reads the `@contract()` resolver metadata and returns the literal
 * string or resolves a function resolver with the peer config and context.
 * @template M The model type extending `Model`.
 * @param {Constructor<M>} model - The model constructor.
 * @param {PeerConfig} config - The peer configuration passed to function resolvers.
 * @param {...ContextualArgs<any>} args - Contextual arguments; the last argument must be the context for function resolvers.
 * @returns {string | undefined | Promise<string | undefined>} The resolved contract name, or `undefined` when unconfigured.
 * @throws {InternalError} When a function resolver is used without a context.
 * @function contractOf
 * @memberOf module:for-fabric.shared
 */
(Model as any).contractOf = function contractOf<M extends Model>(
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
    throw new InternalError(`No context provided for chaincode resolution`);
  return m.resolver(model, config, ...(args as any[]), ctx);
}.bind(Model);

/**
 * @description Resolves the Fabric channel for a model
 * @summary Reads the `@channel()` resolver metadata and returns the literal
 * string or resolves a function resolver with the peer config and context.
 * @template M The model type extending `Model`.
 * @param {Constructor<M>} model - The model constructor.
 * @param {PeerConfig} config - The peer configuration passed to function resolvers.
 * @param {...ContextualArgs<any>} args - Contextual arguments; the last argument must be the context for function resolvers.
 * @returns {string | undefined | Promise<string | undefined>} The resolved channel name, or `undefined` when unconfigured.
 * @throws {InternalError} When a function resolver is used without a context.
 * @function channelOf
 * @memberOf module:for-fabric.shared
 */
(Model as any).channelOf = function channelOf<M extends Model>(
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
    throw new InternalError(`No context provided for chaincode resolution`);
  return m.resolver(model, config, ...(args as any[]), ctx);
}.bind(Model);

/**
 * @description Resolves the Fabric submission mode for a model
 * @summary Reads the `@submission()` resolver metadata and returns the literal
 * mode or resolves a function resolver with the peer config and context.
 * @template M The model type extending `Model`.
 * @param {Constructor<M> | M} model - The model constructor or instance.
 * @param {PeerConfig} config - The peer configuration passed to function resolvers.
 * @param {...ContextualArgs<any>} args - Contextual arguments; the last argument must be the context for function resolvers.
 * @returns {string | undefined | Promise<string | undefined>} The resolved submission mode, or `undefined` when unconfigured.
 * @throws {InternalError} When a function resolver is used without a context.
 * @function submissionOf
 * @memberOf module:for-fabric.shared
 */
(Model as any).submissionOf = function submissionOf<M extends Model>(
  model: Constructor<M> | M,
  config: PeerConfig,
  ...args: ContextualArgs<any>
): string | undefined | Promise<string | undefined> {
  const constr = typeof model === "function" ? model : model.constructor;
  const m: ChaincodeMetadata = Metadata.get(
    constr as any,
    FabricModelKeys.SUBMISSION
  );
  if (!m || !m.resolver) return undefined;
  if (typeof m.resolver === "string") return m.resolver;
  const ctx = args.pop();
  if (!ctx || !(ctx instanceof Context))
    throw new InternalError(`No context provided for submission resolution`);
  return m.resolver(constr as Constructor<Model>, config, ...(args as any[]), ctx);
}.bind(Model);
