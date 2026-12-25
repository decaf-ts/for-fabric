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

Model.prototype.isShared = function isShared<M extends Model>(
  this: M
): boolean {
  return Model.isShared(this.constructor as Constructor<M>);
};

Model.prototype.isPrivate = function isPrivate<M extends Model>(
  this: M
): boolean {
  return Model.isPrivate(this.constructor as Constructor<M>);
};

/**
 * @description Registers the Fabric segregation classifier.
 * @summary Extends `Model.segregate` with the Fabric-owned `public`,
 * `privates`, and `shared` buckets while keeping the single-pass segregation
 * loop owned by `@decaf-ts/db-decorators`. For each decorated property, a
 * non-transient value is added to `public`; properties decorated with
 * `@privateData` also populate `privates`; properties decorated with
 * `@sharedData` also populate `shared`. Fabric no longer replaces
 * `Model.prototype.segregate` or `Model.segregate`.
 * @function registerSegregateClassifier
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

(Model as any).isPrivate = function isPrivate<M extends Model>(
  model: M | Constructor<M>
): boolean {
  return !!Metadata.get(
    typeof model !== "function" ? (model.constructor as any) : model,
    FabricModelKeys.PRIVATE
  );
}.bind(Model);

(Model as any).isShared = function isShared<M extends Model>(
  model: M | Constructor<M>
): boolean {
  return !!Metadata.get(
    typeof model !== "function" ? (model.constructor as any) : model,
    FabricModelKeys.SHARED
  );
}.bind(Model);

(Model as any).mirrored = function mirrored<M extends Model>(
  model: M | Constructor<M>
): boolean {
  return Metadata.get(
    typeof model !== "function" ? (model.constructor as any) : model,
    Metadata.key(FabricModelKeys.FABRIC, FabricModelKeys.MIRROR)
  );
}.bind(Model);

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

(Model as any).mirroredAt = function mirroredAt<M extends Model>(
  model: M | Constructor<M>
): MirrorMetadata | undefined {
  model = typeof model !== "function" ? (model.constructor as any) : model;
  return Metadata.get(
    model as any,
    Metadata.key(FabricModelKeys.FABRIC, FabricModelKeys.MIRROR)
  );
}.bind(Model);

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
