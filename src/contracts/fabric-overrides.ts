import {
  apply,
  Decoration,
  Metadata,
  propMetadata,
} from "@decaf-ts/decoration";
import { PersistenceKeys, UnsupportedError } from "@decaf-ts/core";
import { onCreate, onCreateUpdate } from "@decaf-ts/db-decorators";
import { FabricFlavour } from "../shared/constants";
import {
  Property,
  Property as FabricProperty,
  Object as FabricObject,
} from "fabric-contract-api";
import { ValidationKeys } from "@decaf-ts/decorator-validation";
import { registerFabricUuidDecoration } from "./overrides";

/**
 * @description Sets the creator or updater field on a Fabric model from the transaction identity
 * @summary Reads the Fabric identity from the context and writes its ID to the property, unless `allowGenerationOverride` is set and the property already has a value. Throws an {@link UnsupportedError} when the context has no identity.
 * @param {any} this - The decorated model or invocation context
 * @param {any} context - The Fabric operation context exposing `identity` and `getOrUndefined`
 * @param {any} data - Handler metadata supplied by the decorator
 * @param {PropertyKey} key - The model property to populate
 * @param {any} model - The model instance being created or updated
 * @returns {Promise<void>} Resolves once the property has been set
 * @function createdByOnFabricCreateUpdate
 * @memberOf module:for-fabric.contracts
 */
export async function createdByOnFabricCreateUpdate(
  this: any,
  context: any,
  data: any,
  key: PropertyKey,
  model: any
): Promise<void> {
  const allowGenerationOverride =
    context.getOrUndefined("allowGenerationOverride") || false;
  if (allowGenerationOverride && typeof model[key] !== "undefined") return;
  try {
    const user = context.get("identity");
    model[key] = user.getID();
  } catch {
    throw new UnsupportedError(
      "No User found in context. Please provide a user in the context"
    );
  }
}

Decoration.flavouredAs(FabricFlavour)
  .for(PersistenceKeys.CREATED_BY)
  .define({
    decorator: function createdBy() {
      return apply(
        onCreate(createdByOnFabricCreateUpdate),
        propMetadata(PersistenceKeys.CREATED_BY, {})
      );
    },
  } as any)
  .apply();

Decoration.flavouredAs(FabricFlavour)
  .for(PersistenceKeys.UPDATED_BY)
  .define({
    decorator: function updatedBy() {
      return apply(
        onCreateUpdate(createdByOnFabricCreateUpdate),
        propMetadata(PersistenceKeys.UPDATED_BY, {})
      );
    },
  } as any)
  .apply();

Decoration.flavouredAs(FabricFlavour)
  .for(PersistenceKeys.COLUMN)
  .extend(FabricProperty())
  .apply();

/**
 * @description Fabric-flavour extension for `ValidationKeys.DATE`
 * @summary Registers `fabric-contract-api` `Property(prop, "string:date")` metadata on date properties. The extension is applied immediately via `.apply()` so Fabric serializes date fields as strings.
 * @memberOf module:for-fabric.contracts
 */
Decoration.flavouredAs(FabricFlavour)
  .for(ValidationKeys.DATE)
  .extend(function fabricDate(target: any, prop?: any) {
    Property(prop, "string:date")(target, prop);
  } as any)
  .apply();

/**
 * @description Registers the Fabric-scoped UUID decoration during module initialization
 * @summary Bootstrap invokes {@link registerFabricUuidDecoration} here so the Fabric UUID strategy is registered before models are defined or evaluated.
 * @memberOf module:for-fabric.contracts
 */
registerFabricUuidDecoration();

Decoration.flavouredAs(FabricFlavour)
  .for(PersistenceKeys.TABLE)
  .extend(function table(obj: any) {
    const chain: any[] = [];
    let current =
      typeof obj === "function"
        ? Metadata.constr(obj)
        : Metadata.constr(obj.constructor);

    while (current && current !== Object && current.prototype) {
      chain.push(current);
      current = Object.getPrototypeOf(current);
    }

    while (chain.length > 0) {
      const constructor = chain.pop();
      FabricObject()(constructor);
    }

    return FabricObject()(obj);
  })
  .apply();
