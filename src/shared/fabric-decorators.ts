/**
 * @description Fabric model and chaincode decorator factories
 * @summary Provides the Fabric contract, chaincode, channel, ownership,
 * transaction-id, and resolver helpers. Importing the shared layer restores the
 * Fabric `Model` statics and `"fabric"` segregation classifier eagerly, so these
 * decorator factories return their metadata decorators directly with no
 * separate setup step.
 * @memberOf module:for-fabric.shared
 */
import {
  AuthorizationError,
  Repo,
  ContextOf,
  ContextualArgs,
} from "@decaf-ts/core";
import {
  generated,
  NotFoundError,
  onCreate,
  onUpdate,
  readonly,
} from "@decaf-ts/db-decorators";
import { Model, required } from "@decaf-ts/decorator-validation";
import { FabricModelKeys } from "./constants";
import type { Context as HLContext } from "fabric-contract-api";
import { ClientIdentity } from "fabric-shim-api";
import { FabricERC20Contract } from "../contracts/erc20/erc20contract";
import {
  apply,
  Constructor,
  Decoration,
  metadata,
  Metadata,
  propMetadata,
} from "@decaf-ts/decoration";
import { PeerConfig } from "./types";

/**
 * @description Function that resolves a Fabric contract value from a model and context.
 * @summary Function that resolves a Fabric contract value from a model and context.
 */
export type ResolverFunction<T> = (
  model: Constructor<Model<any>>,
  config: PeerConfig,
  ...args: ContextualArgs<any>
) => Promise<T> | T;

/**
 * @description Default resolver used to determine the Fabric contract for a model.
 * @summary Default resolver used to determine the Fabric contract for a model.
 */
export const DefaultContractResolver = (
  model: Constructor<Model<any>>,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _config?: PeerConfig,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  ...args: ContextualArgs<any>
) => {
  return model.name + "Contract";
};

/**
 * @description Supported submission modes for Fabric contract transactions.
 * @summary Supported submission modes for Fabric contract transactions.
 */
export type SubmissionMode = "legacy" | "gateway";

/**
 * @description Function that resolves how a transaction is submitted to Fabric.
 * @summary Function that resolves how a transaction is submitted to Fabric.
 */
export type SubmissionResolverFunction = ResolverFunction<SubmissionMode>;

/**
 * @description Resolver that determines the chaincode name for a Fabric operation.
 * @summary Resolver that determines the chaincode name for a Fabric operation.
 */
export type ChaincodeResolver<T = string> = string | ChaincodeResolverFunction<T>;

type ChaincodeResolverFunction<T = string> = (
  ...args: any[]
) => Promise<T> | T;

/**
 * @description Metadata describing the chaincode associated with a model.
 * @summary Metadata describing the chaincode associated with a model.
 */
export type ChaincodeMetadata<T = string> = {
  resolver: ChaincodeResolver<T>;
};

/**
 * @description Resolver that determines the Fabric collection for a model property.
 * @summary Resolver that determines the Fabric collection for a model property.
 */
export type CollectionResolver = <M extends Model>(
  model: M | Constructor<M>,
  msp?: string,
  ...args: any[]
) => string;

/**
 * @description Declares the Fabric contract resolver for a model
 * @summary Stores `resolver` under the Fabric contract metadata key. The
 * resolver is later read through the static `Model.contractOf` helper restored
 * by the shared overrides; no explicit installation call is needed.
 * @param {ChaincodeResolver<string>} resolver - Literal contract name or resolver function.
 * @returns {PropertyDecorator | ClassDecorator} Metadata decorator applying the contract resolver.
 * @function contract
 * @memberOf module:for-fabric.shared
 */
export function contract(resolver: ChaincodeResolver<string>) {
  const meta: ChaincodeMetadata = { resolver };
  return metadata(FabricModelKeys.CONTRACT, meta);
}

/**
 * @description Declares the Fabric chaincode resolver for a model
 * @summary Stores `resolver` under the Fabric chaincode metadata key. The
 * resolver is later read through the static `Model.chaincodeOf` helper restored
 * by the shared overrides; no explicit installation call is needed.
 * @param {ChaincodeResolver<string>} resolver - Literal chaincode name or resolver function.
 * @returns {PropertyDecorator | ClassDecorator} Metadata decorator applying the chaincode resolver.
 * @function chaincode
 * @memberOf module:for-fabric.shared
 */
export function chaincode(resolver: ChaincodeResolver<string>) {
  const meta: ChaincodeMetadata = { resolver };
  return metadata(FabricModelKeys.CHAINCODE, meta);
}

/**
 * @description Declares the Fabric channel resolver for a model
 * @summary Stores `resolver` under the Fabric channel metadata key. The
 * resolver is later read through the static `Model.channelOf` helper restored
 * by the shared overrides; no explicit installation call is needed.
 * @param {ChaincodeResolver<string>} resolver - Literal channel name or resolver function.
 * @returns {PropertyDecorator | ClassDecorator} Metadata decorator applying the channel resolver.
 * @function channel
 * @memberOf module:for-fabric.shared
 */
export function channel(resolver: ChaincodeResolver<string>) {
  const meta: ChaincodeMetadata = { resolver };
  return metadata(FabricModelKeys.CHANNEL, meta);
}

/**
 * @description Extracts the MSP ID from either a string or ClientIdentity object
 * @param identity - The identity value which can be a string MSP ID or ClientIdentity object
 * @returns The MSP ID as a string, or undefined if not available
 */
export function extractMspId(
  identity: string | ClientIdentity | undefined
): string | undefined {
  if (!identity) return undefined;
  if (typeof identity === "string") return identity;
  return identity.getMSPID();
}

/**
 * Decorator for marking methods that require ownership authorization.
 * Checks the owner of the token before allowing the method to be executed.
 *
 * @example
 * ```typescript
 * class TokenContract extends Contract {
 *   @Owner()
 *   async Mint(ctx: Context, amount: number) {
 *     // Mint token logic
 *   }
 * }
 * ```
 *
 * @returns {MethodDecorator} A method decorator that checks ownership authorization.
 */
export function Owner() {
  return function (
    target: any,
    propertyKey: string,
    descriptor: PropertyDescriptor
  ) {
    const originalMethod = descriptor.value;

    descriptor.value = async function (
      this: FabricERC20Contract,
      ...args: any[]
    ) {
      const ctx: HLContext = args[0];
      const acountId = ctx.clientIdentity.getID();

      const select = await (this as FabricERC20Contract)[
        "tokenRepository"
      ].select();

      const tokens = await select.execute(ctx);

      if (tokens.length == 0) {
        throw new NotFoundError("No tokens avaialble");
      }

      if (tokens.length > 1) {
        throw new NotFoundError(`To many token available : ${tokens.length}`);
      }

      if (tokens[0].owner != acountId) {
        throw new AuthorizationError(
          `User not authorized to run ${propertyKey} on the token`
        );
      }

      return await originalMethod.apply(this, args);
    };

    return descriptor;
  };
}

/**
 * @description Marks a property as owned by the current identity on record creation.
 * @summary Marks a property as owned by the current identity on record creation.
 * @param {any} this - The this input.
 * @param {any} context - The context input.
 * @param {any} data - The data input.
 * @param {any} key - The key input.
 * @param {any} model - The model input.
 * @returns {any} The resulting value.
 */
export async function ownedByOnCreate<
  M extends Model<boolean>,
  R extends Repo<M>,
  V,
>(
  this: R,
  context: ContextOf<R>,
  data: V,
  key: keyof M,
  model: M
): Promise<void> {
  const { stub } = context as any;

  const allowGenerationOverride =
    context.getOrUndefined("allowGenerationOverride") || false;

  const creator = await stub.getCreator();
  let owner = creator.mspid;
  context.logger.info(
    `Expected mspid to be ${model[key]} | ${owner}. \n Using allowGenerationOverride: ${allowGenerationOverride}`
  );

  if (allowGenerationOverride) owner = model[key] ? model[key] : owner;

  const setOwnedByKeyValue = function <M extends Model>(
    target: M,
    propertyKey: string,
    value: string | number | bigint
  ) {
    Object.defineProperty(target, propertyKey, {
      enumerable: true,
      writable: false,
      configurable: true,
      value: value,
    });
  };

  setOwnedByKeyValue(model, key as string, owner);
}

/**
 * @description Declares the owning organization property for a Fabric model
 * @summary Registers the `ownedBy` decoration so decorated properties are
 * required, generated, readonly, populated from the client identity on create,
 * and recorded in Fabric ownership metadata. The public helper returns the
 * decoration factory directly; the shared overrides are already applied at
 * import time and no explicit installation call is needed.
 * @returns {any} The decoration factory for the `@ownedBy()` helper.
 * @function ownedBy
 * @memberOf module:for-fabric.shared
 */
export function ownedBy() {
  function ownedBy() {
    return function (obj: any, attribute?: any) {
      return apply(
        required(),
        generated(),
        readonly(),
        onCreate(ownedByOnCreate),
        propMetadata(
          Metadata.key(FabricModelKeys.FABRIC, FabricModelKeys.OWNED_BY),
          attribute
        )
      )(obj, attribute);
    };
  }

  return Decoration.for(FabricModelKeys.OWNED_BY)
    .define({
      decorator: ownedBy,
      args: [],
    })
    .apply();
}

/**
 * @description Marks a property to receive the Fabric transaction identifier on record creation.
 * @summary Marks a property to receive the Fabric transaction identifier on record creation.
 * @param {any} this - The this input.
 * @param {any} context - The context input.
 * @param {any} data - The data input.
 * @param {any} key - The key input.
 * @param {any} model - The model input.
 * @returns {any} The resulting value.
 */
export async function transactionIdOnCreate<
  M extends Model<boolean>,
  R extends Repo<M>,
  V,
>(
  this: R,
  context: ContextOf<R>,
  data: V,
  key: keyof M,
  model: M
): Promise<void> {
  const allowGenerationOverride =
    context.getOrUndefined("allowGenerationOverride") || false;
  if (allowGenerationOverride && typeof model[key] !== "undefined") return;
  const { stub } = context as any;
  model[key] = stub.getTxID();
}

/**
 * @description Declares the Fabric transaction ID property for a model
 * @summary Registers the `transactionId` decoration so decorated properties are
 * required, readonly, populated from the Fabric stub transaction ID on create
 * and update, and recorded in Fabric transaction metadata. The public helper
 * returns the decoration factory directly; the shared overrides are already
 * applied at import time and no explicit installation call is needed.
 * @returns {any} The decoration factory for the `@transactionId()` helper.
 * @function transactionId
 * @memberOf module:for-fabric.shared
 */
export function transactionId() {
  function transactionId() {
    return function (obj: any, attribute?: any) {
      return apply(
        required(),
        readonly(),
        onCreate(transactionIdOnCreate),
        onUpdate(transactionIdOnCreate),
        propMetadata(
          Metadata.key(
            FabricModelKeys.FABRIC,
            attribute,
            FabricModelKeys.TRANSACTION_ID
          ),
          attribute
        )
      )(obj, attribute);
    };
  }

  return Decoration.for(FabricModelKeys.TRANSACTION_ID)
    .define({
      decorator: transactionId,
      args: [],
    })
    .apply();
}
