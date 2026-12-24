import { it } from "@decaf-ts/for-testing";
import { Model, model, ModelArg, required } from "@decaf-ts/decorator-validation";
import { uses } from "@decaf-ts/decoration";
import { NotFoundError } from "@decaf-ts/db-decorators";
import {
  AuthorizationError,
  column,
  Context,
  InternalError,
  OrderDirection,
  pk,
  table,
  UnsupportedError,
  ValidationError,
} from "@decaf-ts/core";
import { FabricContractContext } from "../../src/contracts/ContractContext";
import { BaseModel } from "../../src/contract/models/BaseModel";
import { FabricFlavour } from "../../src/shared/constants";
import {
  applyMirrorFlags,
  applySegregationFlags,
  chaincode,
  channel,
  contract,
  createMirrorHandler,
  DefaultContractResolver,
  deleteMirrorHandler,
  evalMirrorMetadata,
  extractMspId,
  extractSegregatedCollections,
  mirror,
  mirrorWriteGuard,
  NamespaceCollection,
  ownedBy,
  ownedByOnCreate,
  privateData,
  readMirrorHandler,
  segregatedDataOnCreate,
  segregatedDataOnDelete,
  segregatedDataOnRead,
  segregatedDataOnUpdate,
  sharedData,
  submission,
  transactionId,
  transactionIdOnCreate,
  updateMirrorHandler,
} from "../../src/shared/decorators";
import {
  AllowanceError,
  BalanceError,
  EndorsementError,
  EndorsementPolicyError,
  MissingContextError,
  MissingPKCSS11Lib,
  MvccReadConflictError,
  NotInitializedError,
  OverflowError,
  PhantomReadConflictError,
  QueryResultTooLargeError,
  RegistrationError,
  TransactionBufferSizeError,
  TransactionLimitsError,
  TransactionTimeoutError,
  UnauthorizedPrivateDataAccess,
} from "../../src/shared/errors";
import {
  DeterministicSerializer,
  sortKeysOnlyRecursive,
} from "../../src/shared/DeterministicSerializer";
import { SimpleDeterministicSerializer } from "../../src/shared/SimpleDeterministicSerializer";
import {
  generateFabricEventName,
  parseEventName,
} from "../../src/shared/events";
import { canonicalMspId, mspIdMatches } from "../../src/shared/msp";
import { add, sub, safeParseInt } from "../../src/shared/math";

jest.setTimeout(60000);

const logger = {
  for: jest.fn().mockReturnThis(),
  clear: jest.fn().mockReturnThis(),
  info: jest.fn(),
  error: jest.fn(),
  verbose: jest.fn(),
  debug: jest.fn(),
  silly: jest.fn(),
  warn: jest.fn(),
};

const makeStub = () => ({
  getCreator: () => ({ mspid: "Aeon" }),
  getTxID: () => "tx-1",
  getDateTimestamp: () => new Date(),
});

const makeIdentity = (msp = "Aeon", id = "id-1") => ({
  getID: () => id,
  getMSPID: () => msp,
  getIDBytes: () => Buffer.from(id),
  getAttributeValue: (name: string) =>
    name === "roles" ? JSON.stringify(["admin"]) : null,
});

function makeCtx(opts: {
  msp?: string;
  allowMirroring?: boolean;
  identity?: any;
  stub?: any;
} = {}) {
  const ctx = new FabricContractContext();
  ctx.accumulate({
    allowMirroring: opts.allowMirroring ?? true,
    stub: opts.stub ?? makeStub(),
    identity: opts.identity ?? makeIdentity(opts.msp ?? "Aeon"),
    logger,
    segregated: undefined,
  } as any);
  return ctx;
}

@uses(FabricFlavour)
@table("inproc_public_model")
@model()
class InprocPublicModel extends BaseModel {
  @pk()
  id!: string;

  @column()
  @required()
  name!: string;

  @ownedBy()
  owner?: string;

  constructor(arg?: ModelArg<InprocPublicModel>) {
    super(arg);
  }
}

@uses(FabricFlavour)
@sharedData(NamespaceCollection("inproc-ns"))
@table("inproc_shared_model")
@model()
class InprocSharedModel extends BaseModel {
  @pk()
  @mirror("inproc-mirror", "orga")
  id!: string;

  @column()
  @required()
  name!: string;

  @ownedBy()
  owner?: string;

  constructor(arg?: ModelArg<InprocSharedModel>) {
    super(arg);
  }
}

@uses(FabricFlavour)
@table("inproc_private_model")
@model()
class InprocPrivateModel extends BaseModel {
  @pk()
  id!: string;

  @column()
  @privateData("inproc-private-col")
  secret?: string;

  @column()
  @sharedData("inproc-shared-col")
  sharedNote?: string;

  @ownedBy()
  owner?: string;

  constructor(arg?: ModelArg<InprocPrivateModel>) {
    super(arg);
  }
}

@uses(FabricFlavour)
@contract("inproc-custom-contract")
@chaincode("inproc-chaincode")
@channel("inproc-channel")
@submission("gateway")
@table("inproc_decorated_model")
@model()
class InprocDecoratedModel extends BaseModel {
  @pk()
  id!: string;

  constructor(arg?: ModelArg<InprocDecoratedModel>) {
    super(arg);
  }
}

describe("for-fabric E2E (in-process): shared decorators, overrides and helpers", () => {
  it("exposes Model override helpers and decorator metadata", () => {
    const shared = new InprocSharedModel({
      id: "s-1",
      name: "shared",
      owner: "OrgbMSP",
    });
    const priv = new InprocPrivateModel({
      id: "p-1",
      secret: "shh",
      sharedNote: "note",
      owner: "OrgbMSP",
    });

    expect(Model.isShared(InprocSharedModel as any)).toBe(true);
    expect(shared.isShared()).toBe(true);
    expect(Model.isPrivate(InprocPrivateModel as any)).toBe(true);
    expect(priv.isPrivate()).toBe(true);
    expect(Model.mirrored(InprocSharedModel as any)).toBeTruthy();
    expect(Model.mirroredAt(InprocSharedModel as any)?.mspId).toBe("orga");
    expect(Model.ownerOf(shared)).toBe("OrgbMSP");
    expect(Model.ownerOf(priv)).toBe("OrgbMSP");
    expect(Model.ownerOf(new InprocDecoratedModel())).toBeUndefined();

    const cols = Model.collectionsFor(InprocPrivateModel as any);
    expect(cols.privateCols).toEqual(["inproc-private-col"]);
    expect(cols.sharedCols).toEqual(["inproc-shared-col"]);

    const segregatedPriv = priv.segregate();
    expect(segregatedPriv.transient?.secret).toBe("shh");
    expect(segregatedPriv.privates?.secret).toBe("shh");
    expect(segregatedPriv.shared?.sharedNote).toBe("note");
    expect(segregatedPriv.public?.id).toBe("p-1");

    const publicModel = new InprocPublicModel({ id: "pub", name: "n" });
    expect(Model.segregate(publicModel).model).toBe(publicModel);

    // static resolution decorators
    expect(Model.contractOf(InprocDecoratedModel, {} as any)).toBe(
      "inproc-custom-contract"
    );
    expect(Model.chaincodeOf(InprocDecoratedModel, {} as any)).toBe(
      "inproc-chaincode"
    );
    expect(Model.channelOf(InprocDecoratedModel, {} as any)).toBe(
      "inproc-channel"
    );
    expect(Model.submissionOf(InprocDecoratedModel, {} as any)).toBe("gateway");
    expect(DefaultContractResolver(InprocPublicModel as any)).toBe(
      "InprocPublicModelContract"
    );
    expect(Model.contractOf(InprocPublicModel, {} as any)).toBeUndefined();
    expect(Model.chaincodeOf(InprocPublicModel, {} as any)).toBeUndefined();
    expect(Model.channelOf(InprocPublicModel, {} as any)).toBeUndefined();
    expect(Model.submissionOf(InprocPublicModel, {} as any)).toBeUndefined();

    // functional resolvers
    const resolver = jest.fn(
      (_m: any, _c: any, suffix: string, ctx: Context<any>) =>
        `resolved-${suffix}-${ctx ? "ctx" : "noctx"}`
    );
    @uses(FabricFlavour)
    @contract(resolver)
    @chaincode(resolver)
    @channel(resolver)
    @submission(resolver)
    @table("inproc_dynamic_model")
    @model()
    class DynamicModel extends BaseModel {
      @pk()
      id!: string;
    }
    const ctx = new Context();
    expect(Model.contractOf(DynamicModel as any, {}, "s", ctx)).toBe(
      "resolved-s-ctx"
    );
    expect(Model.chaincodeOf(DynamicModel as any, {}, "s", ctx)).toBe(
      "resolved-s-ctx"
    );
    expect(Model.channelOf(DynamicModel as any, {}, "s", ctx)).toBe(
      "resolved-s-ctx"
    );
    expect(Model.submissionOf(DynamicModel as any, {}, "s", ctx)).toBe(
      "resolved-s-ctx"
    );
    expect(() => Model.contractOf(DynamicModel as any, {})).toThrow(
      InternalError
    );
    expect(() => Model.chaincodeOf(DynamicModel as any, {})).toThrow(
      InternalError
    );
    expect(() => Model.channelOf(DynamicModel as any, {})).toThrow(
      InternalError
    );
    expect(() => Model.submissionOf(DynamicModel as any, {})).toThrow(
      InternalError
    );
  });

  it("runs ownedBy, transactionId and mirror metadata helpers", async () => {
    const ctx = makeCtx();
    const model = new InprocPublicModel({ id: "own-1", name: "n" });
    await (ownedByOnCreate as any).call(
      {} as any,
      ctx,
      {},
      "owner",
      model
    );
    expect(model.owner).toBe("Aeon");

    const overrideCtx = makeCtx();
    overrideCtx.accumulate({
      allowGenerationOverride: true,
    } as any);
    const overrideModel = new InprocPublicModel({
      id: "own-2",
      name: "n",
      owner: "OverrideMSP",
    });
    await (ownedByOnCreate as any).call(
      {} as any,
      overrideCtx,
      {},
      "owner",
      overrideModel
    );
    expect(overrideModel.owner).toBe("OverrideMSP");

    const tx = { tx: "" };
    await (transactionIdOnCreate as any).call(
      {} as any,
      ctx,
      {},
      "tx",
      tx
    );
    expect(tx.tx).toBe("tx-1");

    // evalMirrorMetadata: string and resolver function
    expect(
      await evalMirrorMetadata(model, "col-direct", ctx as any)
    ).toBe("col-direct");
    const fnResolver = jest.fn((_m: any, msp: string) => `col-${msp}`);
    expect(
      await evalMirrorMetadata(model, fnResolver, ctx as any)
    ).toBe("col-Aeon");
    await expect(
      evalMirrorMetadata(model, (() => undefined) as any, ctx as any)
    ).rejects.toThrow(InternalError);
  });

  it("exercises mirror create/update/delete handlers and guards", async () => {
    const mirrorMeta = Model.mirroredAt(InprocSharedModel as any)!;
    const model = new InprocSharedModel({
      id: "m-1",
      name: "mirror",
      owner: "Aeon",
    });

    const createdFlags: any[] = [];
    const adapterDelete = jest.fn(async (_clazz: any, _id: any) => ({}));
    const fakeRepo: any = {
      class: InprocSharedModel,
      adapter: { delete: adapterDelete },
      override(flags: any) {
        createdFlags.push(flags);
        return {
          create: jest.fn(async (m: any) => m),
          update: jest.fn(async (m: any) => m),
        };
      },
    };

    const ctx = makeCtx();
    await createMirrorHandler.call(
      fakeRepo,
      ctx,
      mirrorMeta,
      "id",
      model
    );
    expect(createdFlags[0]).toEqual(
      expect.objectContaining({ mirror: true, mirrorCollection: "inproc-mirror" })
    );
    expect(ctx.getOrUndefined("mirror")).toBeUndefined();

    // allowMirroring false short-circuits
    const disabledCtx = makeCtx({ allowMirroring: false });
    await createMirrorHandler.call(
      fakeRepo,
      disabledCtx,
      mirrorMeta,
      "id",
      model
    );
    expect(createdFlags.length).toBe(1);

    // allow predicate false short-circuits
    await createMirrorHandler.call(
      fakeRepo,
      ctx,
      { ...mirrorMeta, allow: () => false },
      "id",
      model
    );
    expect(createdFlags.length).toBe(1);

    await updateMirrorHandler.call(
      fakeRepo,
      ctx,
      mirrorMeta,
      "id",
      model
    );
    expect(createdFlags.length).toBe(2);

    await deleteMirrorHandler.call(
      fakeRepo,
      ctx,
      mirrorMeta,
      "id",
      model
    );
    expect(createdFlags.length).toBe(2);
    expect(adapterDelete).toHaveBeenCalledTimes(1);
    expect(adapterDelete.mock.calls[0][0]).toBe(InprocSharedModel);
    expect(adapterDelete.mock.calls[0][1]).toBe("m-1");
    expect(ctx.getOrUndefined("mirror")).toBeUndefined();

    // delete handler swallows NotFoundError
    const missingRepo: any = {
      class: InprocSharedModel,
      adapter: {
        delete: jest.fn(async () => {
          throw new NotFoundError("already gone");
        }),
      },
    };
    await expect(
      deleteMirrorHandler.call(
        missingRepo,
        ctx,
        mirrorMeta,
        "id",
        model
      )
    ).resolves.toBeUndefined();

    // delete handler rethrows non-NotFound errors
    const throwingRepo: any = {
      class: InprocSharedModel,
      adapter: {
        delete: jest.fn(async () => {
          throw new Error("delete exploded");
        }),
      },
    };
    await expect(
      deleteMirrorHandler.call(
        throwingRepo,
        ctx,
        mirrorMeta,
        "id",
        model
      )
    ).rejects.toThrow("delete exploded");

    // mirrorWriteGuard
    const guardCtx = makeCtx({ msp: "OrgaMSP" });
    await expect(
      mirrorWriteGuard.call({} as any, guardCtx, mirrorMeta, "id", model)
    ).rejects.toThrow(AuthorizationError);

    const guardNonMirror = makeCtx({ msp: "OrgbMSP" });
    await expect(
      mirrorWriteGuard.call({} as any, guardNonMirror, mirrorMeta, "id", model)
    ).resolves.toBeUndefined();

    await expect(
      mirrorWriteGuard.call(
        {} as any,
        makeCtx({ allowMirroring: false }),
        mirrorMeta,
        "id",
        model
      )
    ).resolves.toBeUndefined();

    // condition guard
    await expect(
      mirrorWriteGuard.call(
        {} as any,
        makeCtx({ msp: "SpecialMSP" }),
        { ...mirrorMeta, condition: (msp: string) => msp === "SpecialMSP" },
        "id",
        model
      )
    ).rejects.toThrow(AuthorizationError);

    // readMirrorHandler routes matching msp to mirror collection
    const readerCtx = makeCtx({ msp: "OrgaMSP" });
    await readMirrorHandler.call(
      {} as any,
      readerCtx,
      mirrorMeta,
      "id",
      model
    );
    expect(readerCtx.getOrUndefined("mirror")).toBe(true);
    expect(readerCtx.getOrUndefined("mirrorCollection")).toBe("inproc-mirror");
    expect(readerCtx.isFullySegregated).toBe(true);
    expect(readerCtx.getReadCollections()).toContain("inproc-mirror");

    const nonReaderCtx = makeCtx({ msp: "OrgbMSP" });
    await readMirrorHandler.call(
      {} as any,
      nonReaderCtx,
      mirrorMeta,
      "id",
      model
    );
    expect(nonReaderCtx.getOrUndefined("mirror")).toBeUndefined();

    await expect(
      readMirrorHandler.call(
        {} as any,
        makeCtx({ allowMirroring: false }),
        mirrorMeta,
        "id",
        model
      )
    ).resolves.toBeUndefined();
  });

  it("exercises segregation handlers and mirror flag application", async () => {
    const sharedCtx = makeCtx({ msp: "OrgaMSP" });
    await applyMirrorFlags(
      {} as any,
      InprocSharedModel as any,
      "OrgaMSP",
      sharedCtx as any
    );
    expect(sharedCtx.getOrUndefined("mirror")).toBe(true);
    expect(sharedCtx.getOrUndefined("mirrorCollection")).toBe("inproc-mirror");
    expect(sharedCtx.getReadCollections()).toContain("inproc-mirror");

    const nonMirrorCtx = makeCtx({ msp: "OrgbMSP" });
    await applyMirrorFlags(
      {} as any,
      InprocSharedModel as any,
      "OrgbMSP",
      nonMirrorCtx as any
    );
    expect(nonMirrorCtx.getOrUndefined("mirror")).toBeUndefined();

    const noMirrorCtx = makeCtx();
    await applyMirrorFlags(
      {} as any,
      InprocPublicModel as any,
      "Aeon",
      noMirrorCtx as any
    );

    const flagCtx = makeCtx();
    applySegregationFlags(
      new InprocSharedModel({ id: "x", name: "n" }),
      ["col-1", "col-2"],
      flagCtx
    );
    expect(flagCtx.isFullySegregated).toBe(true);
    expect(flagCtx.getReadCollections()).toEqual(["col-1", "col-2"]);

    const publicFlagCtx = makeCtx();
    applySegregationFlags(
      new InprocPublicModel({ id: "x", name: "n" }),
      ["col-1"],
      publicFlagCtx
    );
    expect(publicFlagCtx.isFullySegregated).toBe(false);

    // extractSegregatedCollections via resolver + owner override
    const sharedModel = new InprocSharedModel({
      id: "s-9",
      name: "n",
      owner: "OrgbMSP",
    });
    const extractCtx = makeCtx();
    await extractSegregatedCollections.call(
      {} as any,
      extractCtx as any,
      { collections: (m: any, msp: string) => `${m.constructor.name}-${msp}` } as any,
      "name",
      sharedModel
    );
    expect(extractCtx.isFullySegregated).toBe(true);
    expect(extractCtx.getReadCollections()).toContain("InprocSharedModel-OrgbMSP");
    expect(
      extractCtx.getSequenceSegregation(
        Model.sequenceName(sharedModel, "pk")
      )
    ).toBeDefined();

    const overrideExtractCtx = makeCtx();
    overrideExtractCtx.accumulate({
      allowGenerationOverride: true,
      ownerOverride: "ForcedMSP",
    } as any);
    await extractSegregatedCollections.call(
      {} as any,
      overrideExtractCtx as any,
      { collections: "overridden-col" } as any,
      "name",
      sharedModel
    );
    expect(overrideExtractCtx.getReadCollections()).toContain("overridden-col");

    const noMspCtx = makeCtx();
    noMspCtx.accumulate({ identity: undefined } as any);
    await extractSegregatedCollections.call(
      {} as any,
      noMspCtx as any,
      { collections: "x" } as any,
      "name",
      new InprocSharedModel({ id: "no-owner", name: "n" })
    );
    expect(noMspCtx.getReadCollections()).toEqual([]);

    // segregatedDataOnCreate
    const createCtx = makeCtx({ msp: "Aeon" });
    const privModel = new InprocPrivateModel({ id: "p-9", secret: "s" });
    await segregatedDataOnCreate.call(
      {} as any,
      createCtx as any,
      { collections: "col-create" } as any,
      "secret",
      privModel
    );
    expect(createCtx.getSegregatedWrites()).toEqual({ "col-create": ["secret"] });

    await expect(
      segregatedDataOnCreate.call(
        {} as any,
        createCtx as any,
        [{ collections: "a" }, { collections: "b" }] as any,
        ["secret", "sharedNote"],
        privModel
      )
    ).rejects.toThrow(UnsupportedError);

    await expect(
      segregatedDataOnCreate.call(
        {} as any,
        makeCtx(),
        { collections: "a" } as any,
        ["secret", "sharedNote"],
        privModel
      )
    ).rejects.toThrow(InternalError);

    const noMspCreateCtx = makeCtx();
    noMspCreateCtx.accumulate({ identity: undefined } as any);
    await expect(
      segregatedDataOnCreate.call(
        {} as any,
        noMspCreateCtx as any,
        { collections: "a" } as any,
        "secret",
        new InprocPrivateModel({ id: "p-10" })
      )
    ).rejects.toThrow(ValidationError);

    // segregatedDataOnRead
    const readCtx = makeCtx({ msp: "Aeon" });
    await segregatedDataOnRead.call(
      {} as any,
      readCtx as any,
      { collections: "col-read" } as any,
      "secret",
      privModel
    );
    expect(readCtx.getReadCollections()).toContain("col-read");

    await expect(
      segregatedDataOnRead.call(
        {} as any,
        readCtx as any,
        [{ collections: "a" }, { collections: "b" }] as any,
        ["secret"],
        privModel
      )
    ).rejects.toThrow(InternalError);

    const noMspReadCtx = makeCtx();
    noMspReadCtx.accumulate({ identity: undefined } as any);
    await expect(
      segregatedDataOnRead.call(
        {} as any,
        noMspReadCtx as any,
        { collections: "a" } as any,
        "secret",
        new InprocPrivateModel({ id: "p-11" })
      )
    ).rejects.toThrow(ValidationError);

    // segregatedDataOnUpdate
    const updateCtx = makeCtx({ msp: "Aeon" });
    await segregatedDataOnUpdate.call(
      {} as any,
      updateCtx as any,
      { collections: "col-update" } as any,
      "secret",
      privModel,
      privModel
    );
    expect(updateCtx.getSegregatedWrites()).toEqual({ "col-update": ["secret"] });

    await expect(
      segregatedDataOnUpdate.call(
        {} as any,
        updateCtx as any,
        [{ collections: "a" }, { collections: "b" }] as any,
        ["secret", "sharedNote"],
        privModel,
        privModel
      )
    ).rejects.toThrow(UnsupportedError);

    await expect(
      segregatedDataOnUpdate.call(
        {} as any,
        updateCtx as any,
        [{ collections: "a" }, { collections: "b" }] as any,
        ["secret"],
        privModel,
        privModel
      )
    ).rejects.toThrow(InternalError);

    // segregatedDataOnDelete
    const deleteCtx = makeCtx({ msp: "Aeon" });
    await segregatedDataOnDelete.call(
      {} as any,
      deleteCtx as any,
      { collections: "col-delete" } as any,
      ["secret"],
      privModel
    );
    expect(deleteCtx.getReadCollections()).toContain("col-delete");

    await expect(
      segregatedDataOnDelete.call(
        {} as any,
        deleteCtx as any,
        [{ collections: "a" }, { collections: "b" }] as any,
        ["secret"],
        privModel
      )
    ).rejects.toThrow(InternalError);

    const noMspDeleteCtx = makeCtx();
    noMspDeleteCtx.accumulate({ identity: undefined } as any);
    await expect(
      segregatedDataOnDelete.call(
        {} as any,
        noMspDeleteCtx as any,
        { collections: "a" } as any,
        ["secret"],
        new InprocPrivateModel({ id: "p-12" })
      )
    ).rejects.toThrow(ValidationError);
  });

  it("covers extractMspId, errors, serializers, events, msp and math helpers", () => {
    expect(extractMspId("OrgaMSP")).toBe("OrgaMSP");
    expect(extractMspId(makeIdentity("OrgcMSP") as any)).toBe("OrgcMSP");
    expect(extractMspId(undefined)).toBeUndefined();

    const errors = [
      new OverflowError("a"),
      new BalanceError("b"),
      new AllowanceError("c"),
      new RegistrationError("d"),
      new MissingContextError("e"),
      new UnauthorizedPrivateDataAccess("f"),
      new NotInitializedError("g"),
      new MissingPKCSS11Lib("h"),
      new EndorsementError("i"),
      new MvccReadConflictError("j"),
      new PhantomReadConflictError("k"),
      new EndorsementPolicyError("l"),
      new TransactionLimitsError("m"),
      new TransactionTimeoutError("n"),
      new TransactionBufferSizeError("o"),
      new QueryResultTooLargeError("p"),
    ];
    expect(errors.every((e) => e instanceof Error)).toBe(true);
    expect(errors.map((e) => e.constructor.name)).toEqual([
      "OverflowError",
      "BalanceError",
      "AllowanceError",
      "RegistrationError",
      "MissingContextError",
      "UnauthorizedPrivateDataAccess",
      "NotInitializedError",
      "MissingPKCSS11Lib",
      "EndorsementError",
      "MvccReadConflictError",
      "PhantomReadConflictError",
      "EndorsementPolicyError",
      "TransactionLimitsError",
      "TransactionTimeoutError",
      "TransactionBufferSizeError",
      "QueryResultTooLargeError",
    ]);

    // DeterministicSerializer
    const det = new DeterministicSerializer<any>();
    const serialized = det.serialize(
      new InprocSharedModel({ id: "det-1", name: "det", owner: "Aeon" })
    );
    expect(serialized).toContain("__model");
    const restored = det.deserialize(serialized);
    expect(restored).toBeInstanceOf(InprocSharedModel);
    expect(() => det.deserialize("{}")).toThrow();
    expect(sortKeysOnlyRecursive(null)).toBeNull();
    expect(sortKeysOnlyRecursive([{ b: 1, a: 2 }])).toEqual([{ a: 2, b: 1 }]);
    expect(sortKeysOnlyRecursive(new Date(0))).toBeInstanceOf(Date);

    // relation pre-serialization branch
    const relDet = new DeterministicSerializer<any>();
    const relSpy = jest
      .spyOn(Model, "relations")
      .mockReturnValue(["imageData", "strengths"] as any);
    const relSer = relDet.serialize(
      new InprocSharedModel({ id: "det-rel", name: "rel", owner: "Aeon" })
    );
    expect(relSer).toBeDefined();
    relSpy.mockRestore();

    // SimpleDeterministicSerializer
    const simple = new SimpleDeterministicSerializer<any>();
    const simpleSer = simple.serialize(
      new InprocSharedModel({ id: "s-1", name: "s", owner: "Aeon" })
    );
    expect(simpleSer).toContain("__model");
    const noAnchor = simple.serialize(
      new InprocSharedModel({ id: "s-2", name: "s", owner: "Aeon" }),
      false
    );
    expect(noAnchor).not.toContain("__model");
    expect(simple.deserialize(simpleSer)).toBeDefined();
    const simpleRelSpy = jest
      .spyOn(Model, "relations")
      .mockReturnValue(["imageData"] as any);
    expect(
      simple.serialize(
        new InprocSharedModel({ id: "s-3", name: "s", owner: "Aeon" })
      )
    ).toBeDefined();
    simpleRelSpy.mockRestore();

    // events
    expect(generateFabricEventName("t", "create")).toBe("t_create");
    expect(generateFabricEventName("t", "create", "Org")).toBe(
      "t_create_Org"
    );
    expect(parseEventName("only-one").table).toBeUndefined();
    expect(parseEventName("a_b_c_d").event).toBe("a_b_c_d");

    // msp
    expect(mspIdMatches(undefined, "orga")).toBe(false);
    expect(mspIdMatches("OrgaMSP", undefined)).toBe(false);
    expect(canonicalMspId("orgb", ["OrgaMSP", "OrgbMSP"])).toBe("OrgbMSP");
    expect(canonicalMspId("orgz")).toBe("OrgzMSP");

    // math
    expect(add(1, 2)).toBe(3);
    expect(sub(5, 2)).toBe(3);
    expect(safeParseInt("123")).toBe(123);
    expect(() => safeParseInt("12a")).toThrow(ValidationError);
    expect(() => add(Number.MAX_VALUE, Number.MAX_VALUE)).toThrow(OverflowError);
    expect(() => sub(-Number.MAX_VALUE, Number.MAX_VALUE)).toThrow(
      OverflowError
    );
  });
});

describe("for-fabric E2E (in-process): snake_case table event name parsing", () => {
  it("round-trips event names for tables containing underscores", () => {
    const eventName = generateFabricEventName("other_product", "create", "OrgbMSP");
    expect(parseEventName(eventName)).toEqual({
      table: "other_product",
      event: "create",
      owner: "OrgbMSP",
    });
  });
});
