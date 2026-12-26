import { Constructor } from "@decaf-ts/decoration";
import { Model } from "@decaf-ts/decorator-validation";
import "@decaf-ts/decorator-validation";
import { CollectionResolver, MirrorMetadata, type SubmissionMode } from "../decorators";
import { ContextualArgs } from "@decaf-ts/core";
import type { PeerConfig } from "../types";

declare module "@decaf-ts/db-decorators" {
  /**
   * @description Fabric-specific segregation buckets added to `SegregationResult`.
   * @summary When the Fabric classifier is registered, `Model.segregate` also
   * populates the `public`, `privates`, and `shared` buckets in the same single
   * pass over decorated properties: non-transient values go to `public`,
   * `@privateData` properties also go to `privates`, and `@sharedData`
   * properties also go to `shared`.
   * @template M The model type being segregated.
   * @interface SegregationResult
   * @property {Record<string, any>} [public] - Non-transient decorated property values.
   * @property {Record<string, any>} [privates] - Values of properties marked with `@privateData`.
   * @property {Record<string, any>} [shared] - Values of properties marked with `@sharedData`.
   * @memberOf module:for-fabric.shared
   */
  interface SegregationResult<M extends Model> {
    public?: Record<keyof M, any>;
    privates?: Record<keyof M, any>;
    shared?: Record<keyof M, any>;
  }
}

declare module "@decaf-ts/decorator-validation" {
  export interface Model {
    isPrivate<M extends Model>(this: M): boolean;
    isShared<M extends Model>(this: M): boolean;
  }

  // eslint-disable-next-line @typescript-eslint/no-namespace
  export namespace Model {
    function isPrivate<M extends Model>(model: Constructor<M>): boolean;
    function isShared<M extends Model>(model: Constructor<M>): boolean;
    function mirrored<M extends Model>(model: M | Constructor<M>): boolean;
    function ownerOf<M extends Model>(model: M): string;
    function mirroredAt<M extends Model>(
      model: M | Constructor<M>
    ): MirrorMetadata | undefined;
    function collectionsFor<M extends Model>(
      model: M | Constructor<M>
    ): {
      privateCols: (string | CollectionResolver)[];
      sharedCols: (string | CollectionResolver)[];
    };
    function chaincodeOf<M extends Model>(
      model: Constructor<M>,
      ...args: ContextualArgs<any>
    ): string | undefined | Promise<string | undefined>;
    function contractOf<M extends Model>(
      model: Constructor<M>,
      ...args: ContextualArgs<any>
    ): string | undefined | Promise<string | undefined>;
    function channelOf<M extends Model>(
      model: Constructor<M>,
      ...args: ContextualArgs<any>
    ): string | undefined | Promise<string | undefined>;
    function submissionOf<M extends Model>(
      model: Constructor<M>,
      config: PeerConfig,
      ...args: ContextualArgs<any>
    ): SubmissionMode | undefined | Promise<SubmissionMode | undefined>;
  }
}
