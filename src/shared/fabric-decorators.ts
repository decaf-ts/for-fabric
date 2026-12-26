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
import { installFabricShared } from "./extensions";

export type ResolverFunction<T> = (
  model: Constructor<Model<any>>,
  config: PeerConfig,
  ...args: ContextualArgs<any>
) => Promise<T> | T;

export const DefaultContractResolver = (
  model: Constructor<Model<any>>,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _config?: PeerConfig,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  ...args: ContextualArgs<any>
) => {
  return model.name + "Contract";
};

export type SubmissionMode = "legacy" | "gateway";

export type SubmissionResolverFunction = ResolverFunction<SubmissionMode>;

export type ChaincodeResolver<T = string> =
  | string
  | ((...args: any[]) => Promise<T> | T);

export type ChaincodeMetadata<T = string> = {
  resolver: ChaincodeResolver<T>;
};

export type CollectionResolver = <M extends Model>(
  model: M | Constructor<M>,
  msp?: string,
  ...args: any[]
) => string;

export function contract(resolver: ChaincodeResolver<string>) {
  installFabricShared();
  const meta: ChaincodeMetadata = { resolver };
  return metadata(FabricModelKeys.CONTRACT, meta);
}

export function chaincode(resolver: ChaincodeResolver<string>) {
  installFabricShared();
  const meta: ChaincodeMetadata = { resolver };
  return metadata(FabricModelKeys.CHAINCODE, meta);
}

export function channel(resolver: ChaincodeResolver<string>) {
  installFabricShared();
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

export function ownedBy() {
  installFabricShared();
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

export function transactionId() {
  installFabricShared();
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
