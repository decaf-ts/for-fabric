import { Model } from "@decaf-ts/decorator-validation";
import { metadata, apply, Constructor } from "@decaf-ts/decoration";
import {
  afterCreate,
  afterDelete,
  onUpdate,
  InternalError,
  OperationKeys,
} from "@decaf-ts/db-decorators";
import { OtherAudit } from "./OtherAudit";
import { Repository } from "@decaf-ts/core";
import { FabricContractContext } from "../../contracts/ContractContext";
import { CollectionResolver } from "../../shared/decorators";
import { populateRelations } from "./decorators";

function resolveIdentityRoles(context: FabricContractContext): string {
  const raw = context.identity?.getAttributeValue?.("roles");
  if (!raw) return "unknown";
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.join(", ") || "unknown";
    if (typeof parsed === "string") return parsed || "unknown";
    if (parsed === null || parsed === undefined) return "unknown";
    return String(parsed);
  } catch {
    return "unknown";
  }
}

/**
 * @description Rehydrates segregated fields from the request context
 * @summary Rewrites each matching private and shared collection (resolving owner-aware collection resolvers with the model owner or stub creator MSP) from the context's `segregatedData` map by primary key so downstream audit/query logic sees the complete record. Collections absent from `segregatedData` are skipped.
 * @template M - The model type
 * @param {M} model - The model being rebuilt
 * @param {any} context - The Fabric contract context holding `segregatedData`
 * @param {object} collections - The model's private and shared collection declarations
 * @return {Promise<M>} The same model instance, enriched with matching segregated data
 * @function rebuildForMatchingCollection
 */
export async function rebuildForMatchingCollection<M extends Model>(
  model: M,
  context: any,
  collections: {
    privateCols: (string | CollectionResolver)[];
    sharedCols: (string | CollectionResolver)[];
  }
) {
  const mapToCollections =
    collections && (collections.privateCols || collections.sharedCols);
  let cols: string[] | undefined;
  if (mapToCollections) {
    const msp = Model.ownerOf(model) || (await context.stub.getCreator()).mspid;
    cols = [
      ...new Set(
        [...collections.privateCols, ...collections.sharedCols].map((col) => {
          return typeof col === "string"
            ? col
            : (col as CollectionResolver)(model, msp);
        })
      ),
    ];

    const pk = Model.pk(model);

    cols.forEach((col) => {
      let segData: any;
      try {
        segData = context.get("segregatedData");
      } catch {
        return; // segregatedData not present in this context (e.g. cascade child)
      }
      if (!segData || !segData[col] || !((model[pk] as any) in segData[col]))
        return;
      Object.assign(model, segData[col][model[pk]]);
    });
  }
  return model;
}

/**
 * @description Writes a CREATE audit record for a model
 * @summary Populates relations on the created model and stores an `OtherAudit` entry recording the table, transaction id, user id, identity roles, deterministically seeded record id and diff against an empty model instance.
 * @template M - The audited model type
 * @template R - The repository type handling the audited model
 * @param {FabricContractContext} context - The Fabric contract context
 * @param {AuditMetadata} data - Audit metadata identifying the model class
 * @param {string} key - The primary key field name
 * @param {M} model - The created model
 * @return {Promise<void>} Resolves when the audit record has been created
 * @throws {InternalError} When the context has no identity
 * @function createAuditHandler
 */
export async function createAuditHandler<
  M extends Model,
  R extends Repository<M, any>,
>(
  this: R,
  context: FabricContractContext,
  data: AuditMetadata,
  key: keyof M,
  model: M
): Promise<void> {
  const repo = Repository.forModel(OtherAudit);

  if (!context.identity || !context.identity.getID)
    throw new InternalError(`Lost context apparently for audit`);

  model = await populateRelations(model, context, this._overrides);

  const roles = resolveIdentityRoles(context);

  const toCreate = new OtherAudit({
    recordId: Model.pk(model, true),
    userGroup: roles,
    userId: context.identity.getID(),
    model: Model.tableName(data.class),
    transaction: context.stub.getTxID(),
    action: OperationKeys.CREATE,
    diffs: model.compare(new this.class()),
  });

  const audit = await repo.override(this._overrides).create(toCreate, context);
  context.logger.info(
    `Audit log for ${OperationKeys.CREATE} of ${Model.tableName(this.class)} created: ${audit.id}: ${JSON.stringify(audit, undefined, 2)}`
  );
}

/**
 * Returns a shallow-cloned copy of the model where each relation array item
 * is normalised to its string ID. This ensures that `{ id: "x" }` and `"x"`
 * compare as equal so that unchanged relations produce no diff.
 */
function normalizeRelationsForAudit<M extends Model>(model: M): M {
  const copy = Object.assign(
    Object.create(Object.getPrototypeOf(model)),
    model
  ) as M;
  const relProps = Model.relations(model) as string[];
  if (!relProps || !relProps.length) return copy;
  for (const propKey of relProps) {
    const value = (copy as any)[propKey];
    if (Array.isArray(value)) {
      (copy as any)[propKey] = value.map((item: any) => {
        if (item == null) return item;
        if (typeof item === "string" || typeof item === "number")
          return String(item);
        if (item.id != null) return String(item.id);
        return item; // new object without id — keep as-is
      });
    } else if (value != null) {
      if (typeof value === "string" || typeof value === "number") {
        (copy as any)[propKey] = String(value);
      } else if ((value as any).id != null) {
        (copy as any)[propKey] = String((value as any).id);
      }
    }
  }
  return copy;
}

/**
 * @description Writes an UPDATE audit record for a model
 * @summary Normalizes relation values to their string ids on shallow clones of both models so `{ id }` and `"id"` compare as equal, then stores an `OtherAudit` entry whose diff contains only the actual changes.
 * @template M - The audited model type
 * @template R - The repository type handling the audited model
 * @param {FabricContractContext} context - The Fabric contract context
 * @param {AuditMetadata} data - Audit metadata identifying the model class
 * @param {string} key - The primary key field name
 * @param {M} model - The updated model
 * @param {M} oldModel - The model before the update
 * @return {Promise<void>} Resolves when the audit record has been created
 * @throws {InternalError} When the context has no identity
 * @function updateAuditHandler
 */
export async function updateAuditHandler<
  M extends Model,
  R extends Repository<M, any>,
>(
  this: R,
  context: FabricContractContext,
  data: AuditMetadata,
  key: keyof M,
  model: M,
  oldModel: M
): Promise<void> {
  const repo = Repository.forModel(OtherAudit);

  if (!context.identity || !context.identity.getID)
    throw new InternalError(`Lost context apparently for audit`);

  const normalizedModel = normalizeRelationsForAudit(model);
  const normalizedOldModel = normalizeRelationsForAudit(oldModel);
  const roles = resolveIdentityRoles(context);

  const toCreate = new OtherAudit({
    recordId: Model.pk(model, true),
    userGroup: roles,
    userId: context.identity.getID(),
    model: Model.tableName(data.class),
    transaction: context.stub.getTxID(),
    action: OperationKeys.UPDATE,
    diffs: normalizedModel.compare(normalizedOldModel),
  });

  const audit = await repo.override(this._overrides).create(toCreate, context);
  context.logger.info(
    `Audit log for ${OperationKeys.UPDATE} of ${Model.tableName(this.class)} created: ${JSON.stringify(audit, undefined, 2)}`
  );
}

/**
 * @description Writes a DELETE audit record for a model
 * @summary Populates relations on the deleted model and stores an `OtherAudit` entry whose diff compares an empty model instance against the deleted record.
 * @template M - The audited model type
 * @template R - The repository type handling the audited model
 * @param {FabricContractContext} context - The Fabric contract context
 * @param {AuditMetadata} data - Audit metadata identifying the model class
 * @param {string} key - The primary key field name
 * @param {M} model - The deleted model
 * @return {Promise<void>} Resolves when the audit record has been created
 * @throws {InternalError} When the context has no identity
 * @function deleteAuditHandler
 */
export async function deleteAuditHandler<
  M extends Model,
  R extends Repository<M, any>,
>(
  this: R,
  context: FabricContractContext,
  data: AuditMetadata,
  key: keyof M,
  model: M
): Promise<void> {
  if (!context.identity || !context.identity.getID)
    throw new InternalError(`Lost context apparently. no getId in identity`);

  model = await populateRelations(model, context, this._overrides);
  const roles = resolveIdentityRoles(context);

  const toCreate = new OtherAudit({
    recordId: Model.pk(model, true),
    userGroup: roles,
    userId: context.identity.getID(),
    model: Model.tableName(data.class),
    transaction: context.stub.getTxID(),
    action: OperationKeys.DELETE,
    diffs: new this.class().compare(model),
  });

  const repo = Repository.forModel(OtherAudit);
  const audit = await repo.override(this._overrides).create(toCreate, context);
  context.logger.info(
    `Audit log for ${OperationKeys.DELETE} of ${Model.tableName(this.class)} created: ${JSON.stringify(audit, undefined, 2)}`
  );
}

/**
 * @description Metadata shared by the audit handlers
 * @summary Carries the audited model class so create, update and delete handlers can record its table name without a repository lookup.
 * @typedef {object} AuditMetadata
 * @property {Constructor<Model>} class - The constructor of the audited model
 */
export type AuditMetadata = {
  class: Constructor<Model>;
};

/**
 * @description Enables auditing on a model
 * @summary Decorator that attaches create, update and delete audit handlers writing to the `OtherAudit` repository and marks the model with `audit` metadata.
 * @param {Constructor<Model<boolean>>} model - The model constructor to audit
 * @return {any} The decorated model
 * @function audit
 */
export function audit(model: Constructor<Model<boolean>>) {
  const meta: AuditMetadata = {
    class: model,
  };
  return apply(
    afterCreate(createAuditHandler as any, meta),
    onUpdate(updateAuditHandler as any, meta),
    afterDelete(deleteAuditHandler as any, meta),
    metadata("audit", true)
  );
}
