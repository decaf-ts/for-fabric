import { it } from "@decaf-ts/for-testing";
import "reflect-metadata";

import { Context } from "@decaf-ts/core";
import { Model, model } from "@decaf-ts/decorator-validation";
import { installFabricShared } from "../../src/shared/extensions";
import type { PeerConfig } from "../../src/shared/types";

installFabricShared();
import * as barrel from "../../src/shared/decorators";
import * as fabricDecorators from "../../src/shared/fabric-decorators";
import * as mirrorDecorators from "../../src/shared/fabric-mirror-decorators";
import * as segregatedDecorators from "../../src/shared/fabric-segregated-decorators";
import type {
  ResolverFunction,
  SubmissionMode,
  SubmissionResolverFunction,
  ChaincodeResolver,
  ChaincodeMetadata,
  CollectionResolver,
  MirrorCondition,
  MirrorAllowFunction,
  MirrorMetadata,
  SegregatedDataMetadata,
} from "../../src/shared/decorators";

const typeParity: {
  contractResolver?: ResolverFunction<string>;
  submissionMode?: SubmissionMode;
  submissionResolver?: SubmissionResolverFunction;
  chaincodeResolver?: ChaincodeResolver<string>;
  chaincodeMetadata?: ChaincodeMetadata<string>;
  collectionResolver?: CollectionResolver;
  mirrorCondition?: MirrorCondition;
  mirrorAllow?: MirrorAllowFunction;
  mirrorMetadata?: MirrorMetadata;
  segregatedMetadata?: SegregatedDataMetadata;
} = {};
void typeParity;

const expectedRuntimeExports = [
  "DefaultContractResolver",
  "contract",
  "chaincode",
  "channel",
  "extractMspId",
  "Owner",
  "ownedByOnCreate",
  "ownedBy",
  "transactionIdOnCreate",
  "transactionId",
  "evalMirrorMetadata",
  "createMirrorHandler",
  "updateMirrorHandler",
  "deleteMirrorHandler",
  "mirrorWriteGuard",
  "readMirrorHandler",
  "mirror",
  "ModelCollection",
  "NamespaceCollection",
  "ImplicitPrivateCollection",
  "SEGREGATED_COLLECTION_EXTRACTION_PRIORITY",
  "applySegregationFlags",
  "applyMirrorFlags",
  "extractSegregatedCollections",
  "segregatedDataOnCreate",
  "segregatedDataOnRead",
  "segregatedDataOnUpdate",
  "segregatedDataOnDelete",
  "privateData",
  "sharedData",
  "submission",
] as const;

const createConfig = (): PeerConfig =>
  ({
    channel: "fallback-channel",
    chaincodeName: "fallback-chaincode",
    contractName: "fallback-contract",
  }) as PeerConfig;

describe("shared/decorators barrel export parity", () => {
  it("preserves every runtime export from the pre-split decorators module", () => {
    for (const name of expectedRuntimeExports) {
      expect((barrel as Record<string, unknown>)[name]).toBeDefined();
    }
  });

  it("re-exports the split modules without changing symbol identity", () => {
    for (const split of [
      fabricDecorators,
      mirrorDecorators,
      segregatedDecorators,
    ]) {
      for (const [name, value] of Object.entries(split)) {
        expect((barrel as Record<string, unknown>)[name]).toBe(value);
      }
    }
  });

  it("resolves functional chaincode and channel resolvers with context", async () => {
    const ctx = new Context();
    const config = createConfig();
    const chaincodeResolver = jest.fn(
      (model: any, cfg: PeerConfig, suffix: string, inputCtx: Context) =>
        `${model.name}:chaincode:${cfg.channel}:${suffix}:${
          inputCtx === ctx ? "ctx" : "missing"
        }`
    );
    const channelResolver = jest.fn(
      async (model: any, cfg: PeerConfig, suffix: string, inputCtx: Context) =>
        `${model.name}:channel:${cfg.chaincodeName}:${suffix}:${
          inputCtx === ctx ? "ctx" : "missing"
        }`
    );

    @model()
    @barrel.chaincode(chaincodeResolver)
    @barrel.channel(channelResolver)
    class DynamicChaincodeChannelModel extends Model {}

    await expect(
      Promise.resolve(
        Model.chaincodeOf(
          DynamicChaincodeChannelModel,
          config,
          "suffix",
          ctx as any
        )
      )
    ).resolves.toBe(
      "DynamicChaincodeChannelModel:chaincode:fallback-channel:suffix:ctx"
    );
    await expect(
      Promise.resolve(
        Model.channelOf(
          DynamicChaincodeChannelModel,
          config,
          "suffix",
          ctx as any
        )
      )
    ).resolves.toBe(
      "DynamicChaincodeChannelModel:channel:fallback-chaincode:suffix:ctx"
    );
    expect(chaincodeResolver).toHaveBeenCalledWith(
      DynamicChaincodeChannelModel,
      config,
      "suffix",
      ctx
    );
    expect(channelResolver).toHaveBeenCalledWith(
      DynamicChaincodeChannelModel,
      config,
      "suffix",
      ctx
    );
  });

  it("keeps static chaincode/channel/contract decorators unchanged", () => {
    @model()
    @barrel.chaincode("static-chaincode")
    @barrel.channel("static-channel")
    @barrel.contract("static-contract")
    class StaticDecoratedModel extends Model {}

    expect(Model.chaincodeOf(StaticDecoratedModel)).toBe("static-chaincode");
    expect(Model.channelOf(StaticDecoratedModel)).toBe("static-channel");
    expect(Model.contractOf(StaticDecoratedModel)).toBe("static-contract");
  });

  it("keeps mirror, privateData, sharedData, submission and ownership handlers exported", () => {
    expect(barrel.mirror).toBe(mirrorDecorators.mirror);
    expect(barrel.privateData).toBe(segregatedDecorators.privateData);
    expect(barrel.sharedData).toBe(segregatedDecorators.sharedData);
    expect(barrel.submission).toBe(segregatedDecorators.submission);
    expect(barrel.Owner).toBe(fabricDecorators.Owner);
    expect(barrel.ownedBy).toBe(fabricDecorators.ownedBy);
    expect(barrel.ownedByOnCreate).toBe(fabricDecorators.ownedByOnCreate);
    expect(barrel.transactionId).toBe(fabricDecorators.transactionId);
    expect(barrel.transactionIdOnCreate).toBe(
      fabricDecorators.transactionIdOnCreate
    );
  });
});
