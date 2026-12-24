import { Model } from "@decaf-ts/decorator-validation";
import { InternalError, PrimaryKeyType } from "@decaf-ts/db-decorators";
import { Constructor } from "@decaf-ts/decoration";
import { SequenceOptions } from "@decaf-ts/core";
import { composeAttributeValue } from "@decaf-ts/db-decorators";

/**
 * @description Extracts primary key values from models
 * @summary Rebuilds the primary key for a single model or an array of models. For composed primary keys it first returns an already-present composed key value on the model (for example a chaincode-returned id) and only recomposes from fields when no key exists; otherwise it falls back to the supplied id argument.
 * @template M - The model type
 * @param {Constructor<M>} clazz - The model constructor
 * @param {Array<M>|Array<Record<string, any>>} models - A model/record or array of models/records
 * @param {PrimaryKeyType | PrimaryKeyType[]} ids - The fallback id value or matching array of id values
 * @return {PrimaryKeyType | PrimaryKeyType[]} The extracted primary key or keys
 * @throws {InternalError} When model/ids array lengths differ or a primary key cannot be resolved
 * @function extractIds
 * @memberOf module:for-fabric.client
 */
export function extractIds<M extends Model>(
  clazz: Constructor<M>,
  models: M | M[] | Record<string, any> | Record<string, any>[],
  ids: PrimaryKeyType | PrimaryKeyType[]
) {
  let pk: keyof M;
  let composed: any;
  let pkProps: SequenceOptions;

  function extractId(m: M | Record<string, any>, ids: PrimaryKeyType) {
    pk = pk || Model.pk(clazz);
    pkProps = pkProps || Model.sequenceFor(clazz);
    composed = composed || Model.composed(clazz, pk);

    if (composed) {
      const existing = (m as any)[pk];
      if (
        existing !== undefined &&
        existing !== null &&
        existing !== ""
      ) {
        return existing;
      }
      return composeAttributeValue(m as any, composed);
    }

    const id = (m as any)[pk] || ids;
    if (typeof id === "undefined")
      throw new InternalError(`could not rebuild id for ${m.constructor.name}`);
    return id;
  }

  if (Array.isArray(models)) {
    if (!Array.isArray(ids) || ids.length !== models.length)
      throw new InternalError(
        "inconsistent parameters. both must be arrays of equal length"
      );
    return models.map((m, i) => extractId(m, ids[i]));
  }
  return extractId(models, ids as PrimaryKeyType);
}
