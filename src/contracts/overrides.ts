import {
  Decoration,
  apply,
} from "@decaf-ts/decoration";
import {
  PersistenceKeys,
  type UUIDMetadata,
} from "@decaf-ts/core";
import {
  required,
  ValidationKeys,
} from "@decaf-ts/decorator-validation";
import {
  generated,
  onCreate,
  onUpdate,
  readonly,
} from "@decaf-ts/db-decorators";
import { Property } from "fabric-contract-api";
import { FabricFlavour } from "../shared/constants";
import { uuidFromSeed } from "./uuid";

/**
 * @description Contract for a seed-based UUID generator used by Fabric chaincode models
 * @summary Abstracts deterministic UUID generation so the Fabric decoration layer can derive stable identifiers from model seeds without relying on the global core UUID implementation
 * @interface SeedUuidGenerator
 * @memberOf module:for-fabric.contracts
 */
export interface SeedUuidGenerator {
  /**
   * @description Generates a UUID from an optional seed
   * @summary Derives the UUID deterministically from the supplied seed value
   * @param {string} [seed] - Seed value used to derive the deterministic identifier
   * @returns {Promise<string>} Resolves with the generated UUID
   */
  generate(seed?: string): Promise<string>;
}

/**
 * @description Default Fabric UUID generator implementation
 * @summary Delegates to {@link uuidFromSeed} so identifiers derived from the same seed remain stable across chaincode invocations
 * @const fabricUuidGenerator
 * @type {SeedUuidGenerator}
 * @property {function(string=): Promise<string>} generate - Returns a deterministic UUID for the given seed
 * @memberOf module:for-fabric.contracts
 */
export const fabricUuidGenerator: SeedUuidGenerator = {
  generate(seed?: string): Promise<string> {
    return uuidFromSeed(seed as string);
  },
};

/**
 * @description Create/update handler that assigns a deterministic UUID to a model property
 * @summary Fabric-flavour counterpart of the core `uuidCreateUpdateHandler`. It honours `allowGenerationOverride` from the context, resolves a function seed with the model, extra arguments, and context, and writes the generated identifier through {@link fabricUuidGenerator}. Because generation is async, the result is assigned to the model after the promise settles.
 * @param {any} this - The decorated model or invocation context
 * @param {any} context - The Fabric operation context, which may expose `allowGenerationOverride`
 * @param {UUIDMetadata} data - UUID metadata carrying the update flag, optional seed, and seed arguments
 * @param {PropertyKey} key - The model property that receives the generated UUID
 * @param {any} model - The model instance being created or updated
 * @returns {Promise<void>} Resolves once the property has been populated or the override has been preserved
 * @function fabricUuidCreateUpdateHandler
 * @memberOf module:for-fabric.contracts
 * @mermaid
 * sequenceDiagram
 *   autonumber
 *   participant H as fabricUuidCreateUpdateHandler
 *   participant C as Context
 *   participant M as Model
 *   participant G as fabricUuidGenerator
 *   activate H
 *   H->>C: getOrUndefined("allowGenerationOverride")
 *   activate C
 *   deactivate H
 *   C-->>H: allowOverride
 *   activate H
 *   deactivate C
 *   alt override allowed and model[key] defined
 *     H-->>H: keep existing value
 *   else generate from seed
 *     H->>M: resolve seed function and model[key]
 *     activate M
 *     deactivate H
 *     M-->>H: resolved seed
 *     activate H
 *     deactivate M
 *     H->>G: generate(seed)
 *     activate G
 *     deactivate H
 *     G-->>H: uuid
 *     activate H
 *     deactivate G
 *     H->>M: assign model[key]
 *     activate M
 *     deactivate H
 *     deactivate M
 *   end
 *   deactivate H
 */
export async function fabricUuidCreateUpdateHandler(
  this: any,
  context: any,
  data: UUIDMetadata,
  key: PropertyKey,
  model: any
): Promise<void> {
  if (
    context.getOrUndefined?.("allowGenerationOverride") &&
    typeof model[key] !== "undefined"
  ) {
    return;
  }

  let { seed } = data;
  const { args } = data;
  if (seed && typeof seed === "function") {
    seed = seed(model, ...(args || []), context);
  }
  model[key] = await fabricUuidGenerator.generate(seed as string);
}

/**
 * @description Fabric-flavour UUID decorator factory
 * @summary Equivalent of the core `@uuid` decorator scoped to the Fabric flavour. It registers the property as required and generated under `PersistenceKeys.UUID`, runs {@link fabricUuidCreateUpdateHandler} on create (and on update when requested) at priority 54, and marks the property readonly unless updates are enabled. Supports the same call forms as the core decorator: `@fabricUuid()`, `@fabricUuid(update, seed, ...args)`, or `@fabricUuid(seed, ...args)`.
 * @param {boolean | string | function(any, ...any): string} [update=false] - Whether the UUID may be regenerated on update, or a seed string/callback when passed as the first argument
 * @param {string | function(any, ...any): string} [seed] - Fixed seed string or callback returning a seed; the callback receives the model, extra arguments, and context
 * @param {...any} args - Additional arguments forwarded to the seed callback
 * @returns {any} A composed property decorator
 * @function fabricUuid
 * @memberOf module:for-fabric.contracts
 * @example
 * ```typescript
 * import { fabricUuid } from "@decaf-ts/for-fabric/contracts";
 *
 * class Asset {
 *   @fabricUuid()
 *   id!: string;
 * }
 * ```
 */
export function fabricUuid(
  update: boolean | string | ((model: any, ...args: any[]) => string) = false,
  seed?: string | ((model: any, ...args: any[]) => string),
  ...args: any[]
): any {
  if (typeof update === "function") {
    seed = update;
    update = false;
  }

  const meta: UUIDMetadata = {
    update: update as boolean,
    seed: seed as UUIDMetadata["seed"],
    args,
  };
  const decorators: any[] = [
    required(),
    generated(PersistenceKeys.UUID),
    onCreate(fabricUuidCreateUpdateHandler, meta, { priority: 54 }),
  ];
  if (update)
    decorators.push(
      onUpdate(fabricUuidCreateUpdateHandler, meta, { priority: 54 })
    );
  if (!update) decorators.push(readonly());
  return apply(...decorators);
}

/**
 * @description Registers the Fabric primitive schema metadata for date properties
 * @summary Applies `fabric-contract-api` `Property(prop, "string")` metadata so date properties generate `{ type: "string" }` instead of an unresolvable `$ref: "string:date"`. Re-applying the same property metadata is idempotent.
 * @param {any} target - Target prototype holding the property metadata
 * @param {any} [prop] - Date property key
 * @returns {void}
 * @function fabricDateProperty
 * @memberOf module:for-fabric.contracts
 */
export function fabricDateProperty(target: any, prop?: any): void {
  Property(prop, "string")(target, prop);
}

const FABRIC_OBJECT_PROPERTIES_METADATA = "fabric:object-properties";

/**
 * @description Maps a TypeScript design type to an Ajv-resolvable JSON schema fragment
 * @summary Resolves the design type name from a constructor or string and maps it to a Fabric-compatible schema: primitives (`string`, `number`, `boolean`), `Date` to `{ type: "string" }`, `Array` to `{ type: "array", items: {} }`, `Object`/`Map` to `{ type: "object", additionalProperties: true }`, and any other class or value to `{ type: "object" }`. Returns `undefined` only when the design type itself is `undefined`, signalling the caller to fall back to `Property()`. This avoids emitting unresolvable `$ref` schemas such as `Object` or `Array`.
 * @param {any} designType - The `design:type` metadata value (constructor, string name, or undefined)
 * @returns {Record<string, any> | undefined} A JSON schema fragment, or `undefined` when no design type is present
 * @function fabricPropertySchemaForDesignType
 * @memberOf module:for-fabric.contracts
 */
function fabricPropertySchemaForDesignType(
  designType: any
): Record<string, any> | undefined {
  const name =
    typeof designType === "function"
      ? designType.name
      : typeof designType === "string"
        ? designType
        : undefined;

  if (!name)
    return typeof designType === "undefined" ? undefined : { type: "object" };

  switch (name.toLowerCase()) {
    case "string":
      return { type: "string" };
    case "number":
      return { type: "number" };
    case "boolean":
      return { type: "boolean" };
    case "date":
      return { type: "string" };
    case "array":
      return { type: "array", items: {} };
    case "object":
    case "map":
      return { type: "object", additionalProperties: true };
    default:
      return { type: "object" };
  }
}

/**
 * @description Stores a Fabric object-property schema on the target without overwriting an existing property entry
 * @summary Reads the target's own `fabric:object-properties` metadata and merges the given schema under `prop`. If the property already has an entry, the existing metadata is left untouched and no rewrite occurs. Otherwise a new metadata object is defined with the added property schema.
 * @param {any} target - Target prototype receiving the Fabric object-property metadata
 * @param {any} prop - Property key whose schema is being stored
 * @param {Record<string, any>} schema - JSON schema fragment for the property
 * @returns {void}
 * @function defineFabricObjectProperty
 * @memberOf module:for-fabric.contracts
 */
function defineFabricObjectProperty(
  target: any,
  prop: any,
  schema: Record<string, any>
): void {
  const existing =
    Reflect.getOwnMetadata(FABRIC_OBJECT_PROPERTIES_METADATA, target) || {};
  if (Object.prototype.hasOwnProperty.call(existing, prop)) return;
  Reflect.defineMetadata(
    FABRIC_OBJECT_PROPERTIES_METADATA,
    { ...existing, [prop]: schema },
    target
  );
}

/**
 * @description Fabric-flavour column decorator that registers `fabric-contract-api` property metadata for a model field
 * @summary Creates a fresh `fabric-contract-api` `Property()` decorator for each decorated property. When the target already holds a `fabric:object-properties` schema for the property, that schema is preserved and no metadata is rewritten. Date design types are mapped to `{ type: "string" }` through {@link fabricDateProperty}. All other defined design types are mapped to Ajv-resolvable schema fragments by {@link fabricPropertySchemaForDesignType} and stored via {@link defineFabricObjectProperty}: `string`/`number`/`boolean` primitives, `Date` to `{ type: "string" }`, `Array` to `{ type: "array", items: {} }`, `Object`/`Map` to `{ type: "object", additionalProperties: true }`, and custom classes to `{ type: "object" }`. This avoids unresolvable Fabric `$ref` schemas for non-primitive types. `Property()` is used only when the design type is undefined or in the `prop`-undefined fallback.
 * @param {any} target - Target prototype receiving the Fabric property metadata
 * @param {any} [prop] - Property key being decorated
 * @returns {void}
 * @function fabricColumnProperty
 * @memberOf module:for-fabric.contracts
 * @mermaid
 * sequenceDiagram
 *   autonumber
 *   participant D as fabricColumnProperty
 *   participant R as Reflect
 *   participant S as fabricPropertySchemaForDesignType
 *   participant P as fabric-contract-api Property
 *   activate D
 *   alt prop undefined
 *     D->>P: Property()(target, prop)
 *     activate P
 *     P-->>D: metadata applied
 *     deactivate P
 *   else existing schema for property
 *     D->>R: getOwnMetadata("fabric:object-properties", target)
 *     activate R
 *     R-->>D: existing schema
 *     deactivate R
 *     D-->>D: preserve existing schema
 *   else Date design type
 *     D->>R: getMetadata("design:type", target, prop)
 *     activate R
 *     R-->>D: Date
 *     deactivate R
 *     D->>P: fabricDateProperty(target, prop)
 *     activate P
 *     P-->>D: metadata applied
 *     deactivate P
 *   else defined design type
 *     D->>R: getMetadata("design:type", target, prop)
 *     activate R
 *     R-->>D: designType
 *     deactivate R
 *     D->>S: fabricPropertySchemaForDesignType(designType)
 *     activate S
 *     S-->>D: schema
 *     deactivate S
 *     D->>R: defineMetadata("fabric:object-properties", schema, target)
 *     activate R
 *     R-->>D: metadata stored
 *     deactivate R
 *   else undefined design type
 *     D->>P: Property()(target, prop)
 *     activate P
 *     P-->>D: metadata applied
 *     deactivate P
 *   end
 *   deactivate D
 */
export function fabricColumnProperty(target: any, prop?: any): void {
  if (typeof prop === "undefined") {
    Property()(target, prop as any);
    return;
  }

  const existing =
    Reflect.getOwnMetadata(FABRIC_OBJECT_PROPERTIES_METADATA, target) || {};
  if (Object.prototype.hasOwnProperty.call(existing, prop)) return;

  const designType = Reflect.getMetadata("design:type", target, prop);
  if (designType === Date || designType?.name === "Date") {
    fabricDateProperty(target, prop);
    return;
  }

  const schema = fabricPropertySchemaForDesignType(designType);
  if (schema) {
    defineFabricObjectProperty(target, prop, schema);
    return;
  }

  Property()(target, prop);
}

/**
 * @description Registers the Fabric-flavour `ValidationKeys.DATE` extension
 * @summary Extends `ValidationKeys.DATE` for {@link FabricFlavour} with {@link fabricDateProperty} so date properties resolve to a Fabric primitive schema. The registration is idempotent and must run before Fabric models are defined or evaluated.
 * @returns {void}
 * @function registerFabricDateDecoration
 * @memberOf module:for-fabric.contracts
 */
export function registerFabricDateDecoration(): void {
  Decoration.flavouredAs(FabricFlavour)
    .for(ValidationKeys.DATE)
    .extend(fabricDateProperty as any)
    .apply();
}

/**
 * @description Registers the Fabric-scoped UUID decorator with the decoration registry
 * @summary Binds {@link fabricUuid} to `PersistenceKeys.UUID` for {@link FabricFlavour} via `Decoration.flavouredAs(FabricFlavour).define(...).apply()`. This replaces the previous global `UUID.prototype.generate` monkey patch with an explicit, flavour-scoped strategy. The registration is idempotent and must run before Fabric models are defined or evaluated so `@uuid` resolves to the Fabric implementation.
 * @returns {void}
 * @function registerFabricUuidDecoration
 * @memberOf module:for-fabric.contracts
 */
export function registerFabricUuidDecoration(): void {
  Decoration.flavouredAs(FabricFlavour)
    .for(PersistenceKeys.UUID)
    .define({
      decorator: fabricUuid,
      args: [false],
    } as any)
    .apply();
}
