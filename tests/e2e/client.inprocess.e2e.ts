import { it } from "@decaf-ts/for-testing";
import fs from "fs";
import path from "path";
import { Model, model, ModelArg, required } from "@decaf-ts/decorator-validation";
import { uses } from "@decaf-ts/decoration";
import {
  BaseModel,
  Condition,
  Context,
  OrderDirection,
  pk,
  Repository,
  Sequence,
  table,
  UnsupportedError,
} from "@decaf-ts/core";
import {
  BulkCrudOperationKeys,
  InternalError,
  OperationKeys,
} from "@decaf-ts/db-decorators";
import { Logging } from "@decaf-ts/logging";
import {
  FabricClientAdapter,
  FabricClientContext,
  FabricClientRepository,
  FabricClientDispatch,
} from "../../src/client";
import { CoreUtils, getAkiAndSerialFromCert } from "../../src/client/utils";
import { FabricERC20ClientRepository } from "../../src/client/erc20";
import { ERC20Token, ERC20Wallet } from "../../src/contracts/erc20/models";
import { FabricFlavour } from "../../src/shared/constants";
import { contract, chaincode, channel, submission } from "../../src/shared/decorators";
import { MissingPKCSS11Lib } from "../../src/shared/errors";
import { HSMSignerFactoryCustom } from "../../src/client/fabric-hsm";
import { getIdentity, getSigner, extractPrivateKey } from "../../src/client/fabric-fs";
import { CryptoUtils } from "../../src/client/crypto";
import { OtherProduct } from "../../src/contract/models/OtherProduct";
import { Address } from "../../src/contract/Address";
import {
  caConfigFor,
  createOrgAdapter,
  ensureOrgCrypto,
  peerConfigFor,
} from "./fabric.helpers";

jest.setTimeout(120000);

const dataDir = ensureOrgCrypto("orga");
const certDir = path.join(dataDir, "client/msp/signcerts");
const keyDir = path.join(dataDir, "client/msp/keystore");
const certPem = fs.readFileSync(
  path.join(certDir, fs.readdirSync(certDir)[0]),
  "utf8"
);
const keyPem = fs.readFileSync(
  path.join(keyDir, fs.readdirSync(keyDir)[0]),
  "utf8"
);

@uses(FabricFlavour)
@table("inproc_legacy_model")
@model()
class InprocLegacyModel extends BaseModel {
  @pk()
  id!: string;

  constructor(arg?: ModelArg<InprocLegacyModel>) {
    super(arg);
  }
}

@uses(FabricFlavour)
@contract("decorated-contract")
@chaincode("decorated-chaincode")
@channel("decorated-channel")
@submission("legacy")
@table("inproc_decorated_legacy_model")
@model()
class InprocDecoratedLegacyModel extends BaseModel {
  @pk()
  id!: string;

  constructor(arg?: ModelArg<InprocDecoratedLegacyModel>) {
    super(arg);
  }
}

function encode(value: any) {
  return new TextEncoder().encode(value);
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const makeStubSafe = () => ({} as any);

describe("for-fabric E2E (in-process): client adapter, dispatch, helpers and ERC20 client", () => {
  it("covers FabricClientAdapter private helpers and error parsing", async () => {
    const adapter = new FabricClientAdapter(
      peerConfigFor("orgb", {
        allowGatewayOverride: true,
        legacyMspCount: 2,
        mspMap: {
          OrgaMSP: [
            {
              endpoint: "orga-peer-0:7050",
              alias: "orga-peer-0",
              tlsCert: path.join(dataDir, "tls-ca-cert.pem"),
            },
          ],
        },
      }) as any,
      `inproc-adapter-${Date.now()}`
    );

    // basic helpers
    expect((adapter as any).decode(Buffer.from("hello"))).toBe("hello");
    expect((adapter as any).prepareLegacyArgs(["s", { a: 1 }])).toEqual([
      "s",
      '{"a":1}',
    ]);
    expect((adapter as any).buildLegacyTransient(undefined)).toBeUndefined();
    expect((adapter as any).buildLegacyTransient({})).toBeUndefined();
    const transient = (adapter as any).buildLegacyTransient({ t: { a: 1 } });
    expect(transient.t.toString()).toBe('{"a":1}');
    expect((adapter as any).resolveLegacyMspCount()).toBe(2);
    const badConfigAdapter = new FabricClientAdapter(
      peerConfigFor("orgb", { legacyMspCount: 0 }) as any,
      `inproc-adapter-bad-${Date.now()}`
    );
    expect((badConfigAdapter as any).resolveLegacyMspCount()).toBe(1);
    expect((adapter as any).pickLegacyCandidates([], 2)).toEqual([]);
    expect(
      (adapter as any).pickLegacyCandidates(
        [{ endpoint: "a" }, { endpoint: "b" }],
        1
      )
    ).toHaveLength(1);

    // endpoint helpers
    expect((adapter as any).extractHost("grpcs://host:7050")).toBe("host");
    expect((adapter as any).ensureGrpcUrl("host:7050")).toBe("grpcs://host:7050");
    expect((adapter as any).ensureGrpcUrl("grpc://host")).toBe("grpc://host");
    expect((adapter as any).isLocalEndpoint("localhost:7050")).toBe(true);
    expect((adapter as any).isLocalEndpoint("127.0.0.1:7050")).toBe(true);
    expect((adapter as any).isLocalEndpoint("peer:7050")).toBe(false);
    expect(
      (adapter as any).shouldTreatPeersAsLocalhost([
        { peerEndpoint: "localhost:7050", mspId: "m", peerHostAlias: "a" },
      ])
    ).toBe(true);

    const tlsPath = path.join(dataDir, "tls-ca-cert.pem");
    const peers = (adapter as any).normalizeLegacyPeers([
      {
        mspId: "OrgbMSP",
        peerEndpoint: "localhost:7250",
        peerHostAlias: "localhost",
        tlsCert: tlsPath,
      },
      {
        mspId: "OrgaMSP",
        peerEndpoint: "localhost:7050",
        peerHostAlias: "localhost",
        tlsCert: tlsPath,
      },
    ]);
    expect(peers.length).toBeGreaterThanOrEqual(2);

    const ctx = await adapter.context(OperationKeys.READ, {}, OtherProduct);
    ctx.accumulate({ endorsingOrgs: ["OrgaMSP"] } as any);
    const legacyPeers = (adapter as any).buildLegacyPeerConfigs(ctx);
    expect(legacyPeers.length).toBe(2);
    const noMapAdapter = new FabricClientAdapter(
      peerConfigFor("orgb") as any,
      `inproc-adapter-nomap-${Date.now()}`
    );
    const noMapCtx = await noMapAdapter.context(OperationKeys.READ, {}, OtherProduct);
    noMapCtx.accumulate({ endorsingOrgs: "OrgaMSP" } as any);
    expect(() => (noMapAdapter as any).buildLegacyPeerConfigs(noMapCtx)).toThrow(
      UnsupportedError
    );
    const invalidMapAdapter = new FabricClientAdapter(
      peerConfigFor("orgb", {
        mspMap: { OrgaMSP: [{ endpoint: "" }] },
      }) as any,
      `inproc-adapter-invalidmap-${Date.now()}`
    );
    const invCtx = await invalidMapAdapter.context(OperationKeys.READ, {}, OtherProduct);
    invCtx.accumulate({ endorsingOrgs: ["OrgaMSP"] } as any);
    expect(() => (invalidMapAdapter as any).buildLegacyPeerConfigs(invCtx)).toThrow(
      UnsupportedError
    );

    // pem reading
    await expect((adapter as any).readPemInput(undefined)).rejects.toThrow(
      InternalError
    );
    expect(await (adapter as any).readPemInput(Buffer.from("buf"))).toBe("buf");
    expect(await (adapter as any).readPemInput("-----BEGIN CERTIFICATE-----\nx")).toContain(
      "BEGIN CERTIFICATE"
    );
    expect(await (adapter as any).readPemInput(certDir)).toContain(
      "BEGIN CERTIFICATE"
    );
    expect(
      await (adapter as any).readPemInput(path.join(certDir, fs.readdirSync(certDir)[0]))
    ).toContain("BEGIN CERTIFICATE");
    const identityMaterial = await (adapter as any).resolveLegacyIdentityMaterial();
    expect(identityMaterial.certificate).toContain("BEGIN CERTIFICATE");

    const profile = await (adapter as any).buildLegacyConnectionProfile(peers);
    expect(profile.channels[adapter.config.channel]).toBeDefined();
    expect(profile.peers[peers[0].name].url).toContain("grpcs://");

    // config / flag helpers
    const configCtx = await adapter.context(OperationKeys.READ, {}, OtherProduct);
    configCtx.accumulate({
      chaincodeName: "cc2",
      contractName: "ct2",
      mspId: "MSP2",
      channel: "chan2",
      sizeLimit: 10,
      keyCertOrDirectoryPath: "k",
      certCertOrDirectoryPath: "c",
      endorsingOrgs: "OrgaMSP",
    } as any);
    expect((adapter as any).configFor(configCtx)).toEqual(
      expect.objectContaining({
        chaincodeName: "cc2",
        contractName: "ct2",
        mspId: "MSP2",
        channel: "chan2",
        sizeLimit: 10,
      })
    );
    expect((adapter as any).shouldForceGatewayHydration(configCtx)).toBe(true);
    expect((adapter as any).getEndorsingOrganizations(configCtx)).toBe("OrgaMSP");
    const endorsingCtx = await adapter.context(OperationKeys.READ, {}, OtherProduct);
    endorsingCtx.accumulate({ endorsingOrgs: ["A", "B"] } as any);
    expect((adapter as any).getEndorsingOrganizations(endorsingCtx)).toEqual([
      "A",
      "B",
    ]);

    // shouldUseLegacyGateway
    expect(
      await (adapter as any).shouldUseLegacyGateway(ctx, "SomeContract")
    ).toBe(false);
    const legacyCtx = await adapter.context(OperationKeys.CREATE, {}, InprocLegacyModel);
    legacyCtx.accumulate({ legacy: true } as any);
    expect(
      await (adapter as any).shouldUseLegacyGateway(
        legacyCtx,
        InprocLegacyModel
      )
    ).toBe(true);
    expect(
      await (adapter as any).shouldUseLegacyGateway(
        configCtx,
        InprocDecoratedLegacyModel
      )
    ).toBe(true);

    // rebuild / transient helpers
    expect((adapter as any).shouldRebuildWithTransient(undefined)).toBe(false);
    const rebuildCtx = await adapter.context(OperationKeys.READ, {}, OtherProduct);
    rebuildCtx.accumulate({ rebuildWithTransient: true } as any);
    expect((adapter as any).shouldRebuildWithTransient(rebuildCtx)).toBe(true);
    const opCtx = await adapter.context(OperationKeys.READ, {}, OtherProduct);
    expect((adapter as any).shouldRebuildWithTransient(opCtx, "findBy")).toBe(true);
    const bareCtx: any = { getOrUndefined: () => undefined };
    expect((adapter as any).shouldRebuildWithTransient(bareCtx, "findBy")).toBe(true);
    expect((adapter as any).shouldRebuildWithTransient(bareCtx, "create")).toBe(false);
    expect((adapter as any).shouldRebuildWithTransient(bareCtx)).toBe(false);
    expect((adapter as any).resolveOperation(opCtx, "custom")).toBe("custom");
    expect((adapter as any).resolveOperation(opCtx)).toBe("read");
    expect((adapter as any).resolveOperation(bareCtx)).toBeUndefined();

    expect((adapter as any).hasMeaningfulTransientData(undefined)).toBe(false);
    expect((adapter as any).hasMeaningfulTransientData(null)).toBe(false);
    expect((adapter as any).hasMeaningfulTransientData({})).toBe(false);
    expect((adapter as any).hasMeaningfulTransientData([])).toBe(false);
    expect((adapter as any).hasMeaningfulTransientData([undefined])).toBe(false);
    expect((adapter as any).hasMeaningfulTransientData([{ a: 1 }])).toBe(true);
    expect((adapter as any).hasMeaningfulTransientData({ a: undefined })).toBe(false);
    expect((adapter as any).hasMeaningfulTransientData(5)).toBe(true);

    const overrideCtx = await adapter.context(OperationKeys.CREATE, {}, OtherProduct);
    overrideCtx.accumulate({
      allowContextTransientMap: true,
      evaluateTimeout: 42,
    } as any);
    expect(
      (adapter as any).injectTransientOverrides(undefined, overrideCtx)
    ).toEqual(expect.objectContaining({ __overrides: expect.any(Object) }));
    expect(
      (adapter as any).injectTransientOverrides({ a: 1 }, overrideCtx)
    ).toEqual(expect.objectContaining({ a: 1 }));
    const emptyCtx = await adapter.context(OperationKeys.CREATE, {}, OtherProduct);
    expect((adapter as any).injectTransientOverrides(undefined, emptyCtx)).toBeUndefined();
    expect((adapter as any).injectTransientOverrides({}, emptyCtx)).toBeUndefined();

    // revert behavior with transient rebuild
    const readCtxWithOp = await adapter.context(OperationKeys.READ, {}, Address);
    const revertedWithTransient = adapter.revert(
      { id: 1, street: "s", city: "c", number: 1 },
      Address,
      1,
      { city: "overridden" },
      readCtxWithOp
    );
    expect(revertedWithTransient.city).toBe("overridden");
    const writeCtx = new FabricClientContext();
    writeCtx.accumulate({
      rebuildWithTransient: false,
      operation: OperationKeys.CREATE,
      stub: makeStubSafe(),
      logger: Logging.get(),
    } as any);
    const revertedWithout = adapter.revert(
      { id: 2, street: "s", city: "c", number: 1 },
      Address,
      2,
      { city: "overridden" },
      writeCtx
    );
    expect(revertedWithout.city).toBe("c");

    // context chaining branches
    const baseCtx = await adapter.context(OperationKeys.READ, {}, OtherProduct);
    const sameCtx = new FabricClientContext();
    sameCtx.accumulate({
      operation: OperationKeys.READ,
      affectedTables: OtherProduct,
      logger: Logging.get(),
    } as any);
    expect(
      await adapter.context(OperationKeys.READ, {}, OtherProduct, sameCtx)
    ).toBe(sameCtx);
    const childCtx = await adapter.context(OperationKeys.UPDATE, {}, OtherProduct, baseCtx);
    expect(childCtx).not.toBe(baseCtx);
    const plainCtx = new Context();
    const wrapped = await adapter.context(OperationKeys.READ, {}, OtherProduct, plainCtx);
    expect(wrapped).not.toBe(plainCtx);
    const fakeCtxArg = { some: "arg" };
    const withArg = await adapter.context(
      OperationKeys.READ,
      {},
      OtherProduct,
      fakeCtxArg as any
    );
    expect(withArg).toBeInstanceOf(FabricClientContext);

    // parseError static branches
    const cases: Array<[string, string]> = [
      ["MVCC_READ_CONFLICT", "MvccReadConflictError"],
      ["DEADLINE_EXCEEDED", "TransactionTimeoutError"],
      ["chaincode stream terminated", "QueryResultTooLargeError"],
      ["ENDORSEMENT_POLICY_FAILURE", "EndorsementPolicyError"],
      ["PHANTOM_READ_CONFLICT", "PhantomReadConflictError"],
      ["ValidationError: bad", "ValidationError"],
      ["NotFoundError: missing", "NotFoundError"],
      ["ConflictError: dup", "ConflictError"],
      ["BadRequestError: bad", "BadRequestError"],
      ["QueryError: q", "QueryError"],
      ["PagingError: p", "PagingError"],
      ["UnsupportedError: u", "UnsupportedError"],
      ["MigrationError: m", "MigrationError"],
      ["ObserverError: o", "ObserverError"],
      ["AuthorizationError: a", "AuthorizationError"],
      ["ForbiddenError: f", "ForbiddenError"],
      ["ConnectionError: c", "ConnectionError"],
      ["SerializationError: s", "SerializationError"],
      ["random failure", "InternalError"],
    ];
    for (const [message, expected] of cases) {
      const parsed = FabricClientAdapter["parseError"](new Error(message));
      expect(parsed.constructor.name).toBe(expected);
    }
    expect(
      FabricClientAdapter["parseError"]("VALIDATION ValidationError")
    ).toBeDefined();

    // getContract / getNetwork helpers
    const network = { getContract: jest.fn().mockReturnValue({}) };
    const gateway = { getNetwork: jest.fn().mockReturnValue(network) };
    const cctx = await adapter.context(OperationKeys.READ, {}, InprocDecoratedLegacyModel);
    await FabricClientAdapter.getContract(
      gateway as any,
      adapter.config,
      "StaticContract",
      cctx as any
    );
    expect(network.getContract).toHaveBeenCalledWith(
      adapter.config.chaincodeName,
      "StaticContract"
    );
    await FabricClientAdapter.getContract(
      gateway as any,
      adapter.config,
      InprocDecoratedLegacyModel,
      cctx as any
    );
    expect((adapter as any).chaincodeFor(InprocDecoratedLegacyModel, cctx)).toBe(
      "decorated-chaincode"
    );
    expect((adapter as any).channelFor(InprocDecoratedLegacyModel, cctx)).toBe(
      "decorated-channel"
    );
    expect((adapter as any).contractFor(InprocDecoratedLegacyModel, cctx)).toBe(
      "decorated-contract"
    );
    expect((adapter as any).chaincodeFor(InprocLegacyModel, cctx)).toBe(
      adapter.config.chaincodeName
    );
    expect((adapter as any).channelFor(InprocLegacyModel, cctx)).toBe(
      adapter.config.channel
    );
    expect((adapter as any).contractFor(InprocLegacyModel, cctx)).toBe(
      "InprocLegacyModelContract"
    );
    expect(FabricClientAdapter.getNetwork(gateway as any, "chan")).toBe(network);
    const brokenGateway = {
      getNetwork: jest.fn(() => {
        throw new Error("NotFoundError: no channel");
      }),
    };
    expect(() =>
      FabricClientAdapter.getNetwork(brokenGateway as any, "chan")
    ).toThrow();
    const brokenContractNetwork = {
      getContract: jest.fn(() => {
        throw new Error("QueryError: bad contract");
      }),
    };
    const brokenGateway2 = { getNetwork: jest.fn(() => brokenContractNetwork) };
    await expect(
      FabricClientAdapter.getContract(brokenGateway2 as any, adapter.config, "X")
    ).rejects.toThrow();

    // view and raw methods with stubbed transaction evaluation
    const evalSpy = jest.spyOn(adapter, "evaluateTransaction");
    evalSpy.mockResolvedValueOnce(
      encode(JSON.stringify({ rows: [{ key: "a", value: 1 }] }))
    );
    const viewRes = await adapter.view("ddoc", "view", { include_docs: true }, cctx as any);
    expect(viewRes.rows).toHaveLength(1);
    evalSpy.mockResolvedValueOnce(encode("not-json"));
    await expect(adapter.view("d", "v", {}, cctx as any)).rejects.toThrow();

    evalSpy.mockResolvedValueOnce(
      encode(JSON.stringify([{ a: 1 }, { b: 2 }]))
    );
    const rawRes = await adapter.raw({ selector: {} }, true, OtherProduct, cctx as any);
    expect(Array.isArray(rawRes)).toBe(true);
    evalSpy.mockResolvedValueOnce(encode(JSON.stringify([])));
    expect(await adapter.raw({ selector: {} }, true, OtherProduct, cctx as any)).toEqual([]);
    evalSpy.mockResolvedValueOnce(encode(JSON.stringify({ a: 1 })));
    expect(await adapter.raw({ selector: {} }, true, OtherProduct, cctx as any)).toEqual({ a: 1 });
    evalSpy.mockResolvedValueOnce(encode("bad-json"));
    await expect(
      adapter.raw({ selector: {} }, true, OtherProduct, cctx as any)
    ).rejects.toThrow();

    evalSpy.mockResolvedValueOnce(encode(JSON.stringify({ healthcheck: true })));
    expect(
      await adapter.healthcheck(OtherProduct, cctx as any)
    ).toEqual({ healthcheck: true });
    evalSpy.mockRestore();

    // client createAll/updateAll/deleteAll paths with stubbed transaction
    const bulkAdapter = new FabricClientAdapter(
      peerConfigFor("orgb") as any,
      `inproc-adapter-bulk-${Date.now()}`
    );
    const serialized = bulkAdapter["serializer"].serialize(
      new OtherProduct({
        productCode: "00000000000000",
        inventedName: "x",
        nameMedicinalProduct: "y",
      }),
      "OtherProduct"
    );
    const submitSpy = jest
      .spyOn(bulkAdapter, "submitTransaction")
      .mockImplementation(async (_ctx: any, _api: string, args: any[]) => {
        const count = JSON.parse(args[0]).length;
        return encode(JSON.stringify(Array.from({ length: count }, () => serialized)));
      });
    const bulkCtx = await bulkAdapter.context(
      OperationKeys.CREATE,
      {},
      OtherProduct
    );
    await bulkAdapter.createAll(
      OtherProduct,
      ["00000000000000", "11111111111111"],
      [
        { productCode: "00000000000000" },
        { productCode: "11111111111111" },
      ],
      {},
      bulkCtx as any
    );
    await bulkAdapter.updateAll(
      OtherProduct,
      ["00000000000000"],
      [{ productCode: "00000000000000" }],
      {},
      bulkCtx as any
    );
    await bulkAdapter.deleteAll(
      OtherProduct,
      ["00000000000000"],
      bulkCtx as any
    );
    submitSpy.mockRestore();
  });

  it("covers dispatch helpers, native observers and event handling", async () => {
    const adapter = new FabricClientAdapter(
      peerConfigFor("orgb") as any,
      `inproc-dispatch-${Date.now()}`
    );

    expect(() => {
      const d = new FabricClientDispatch(undefined as any);
      d.observe({} as any);
    }).toThrow(UnsupportedError);

    // native chaincode event path via adapter.observe and a mocked gateway
    const received: Array<{
      model: any;
      event: any;
      id: any;
      args: any[];
    }> = [];
    const refresh = jest.fn(
      async (model: any, event: any, id: any, ...args: any[]) => {
        received.push({ model, event, id, args });
      }
    );
    const observer = { refresh };
    const stack = {
      [Symbol.asyncIterator]: async function* () {
        yield {
          eventName: "other_product_create_OrgbMSP",
          payload: encode(
            JSON.stringify({
              id: "id-1",
              result: { productCode: "id-1", inventedName: "Native" },
            })
          ),
        };
        yield {
          eventName: "other_product_update_OrgbMSP",
          payload: encode(JSON.stringify({ id: "id-2" })),
        };
      },
      close: jest.fn().mockResolvedValue(undefined),
    };
    const getChaincodeEvents = jest.fn().mockResolvedValue(stack);
    const gatewayClose = jest.fn();
    const getGatewaySpy = jest
      .spyOn(FabricClientAdapter, "getGateway")
      .mockResolvedValue({
        getNetwork: () => ({ getChaincodeEvents }),
        close: gatewayClose,
      } as any);
    adapter.observe(observer as any);
    for (let i = 0; i < 200; i++) {
      if (refresh.mock.calls.length >= 2) break;
      await wait(25);
    }
    const dispatch = (adapter as any).dispatch as FabricClientDispatch;
    expect(getGatewaySpy).toHaveBeenCalled();
    expect(getChaincodeEvents).toHaveBeenCalledWith(adapter.config.chaincodeName);
    expect(dispatch).toBeDefined();
    expect(dispatch.initialized).toBe(true);
    expect(received.length).toBeGreaterThanOrEqual(2);
    expect(received[0].model).toBe(OtherProduct);
    expect(received[0].event).toBe(OperationKeys.CREATE);
    expect(received[0].id).toBe("id-1");
    expect(received[0].args[0]).toEqual({
      productCode: "id-1",
      inventedName: "Native",
    });
    expect(received[1].model).toBe(OtherProduct);
    expect(received[1].event).toBe(OperationKeys.UPDATE);
    expect(received[1].id).toBe("id-2");
    await dispatch.close();
    getGatewaySpy.mockRestore();
    const ctx = await adapter.context(OperationKeys.CREATE, {}, OtherProduct);

    // updateObservers when no adapter is observed
    const lone = new FabricClientDispatch(undefined as any);
    await expect(
      lone.updateObservers("OtherProduct", OperationKeys.CREATE, "x", ctx as any)
    ).resolves.toBeUndefined();

    // handleEvents with listeningStack
    const events = [
      {
        eventName: "wallet_create_OrgbMSP",
        payload: encode(JSON.stringify({ id: "evt-1", result: { ok: true } })),
      },
      {
        eventName: "wallet_update_OrgaMSP",
        payload: encode(JSON.stringify({ id: "evt-2" })),
      },
      {
        eventName: "wallet_delete_OrgbMSP",
        payload: encode(JSON.stringify({ id: "evt-3" })),
      },
    ];
    const refreshSpy = jest.fn().mockResolvedValue(undefined);
    const stubAdapter: any = {
      config: {
        chaincodeName: "cc",
        channel: "chan",
        mspId: "OrgbMSP",
        mspEventOnly: true,
      },
      refresh: refreshSpy,
      context: jest.fn(async () => ctx),
      log: { for: jest.fn().mockReturnThis(), error: jest.fn(), info: jest.fn(), verbose: jest.fn(), debug: jest.fn() },
      logCtx: undefined,
    };
    stubAdapter.logCtx = async () => {
      const result: any = { log: stubAdapter.log, ctxArgs: [], ctx };
      result.for = () => result;
      return result;
    };
    const dispatch2 = new FabricClientDispatch(undefined as any);
    Object.defineProperty(dispatch2, "log", {
      value: {
        for: jest.fn().mockReturnThis(),
        error: jest.fn(),
        info: jest.fn(),
        verbose: jest.fn(),
        debug: jest.fn(),
      },
      configurable: true,
    });
    await expect((dispatch2 as any).handleEvents(ctx)).rejects.toThrow(
      InternalError
    );
    (dispatch2 as any).adapter = stubAdapter;
    (dispatch2 as any).models = [{ name: "OtherProduct" }];
    const closeSpy = jest.fn();
    (dispatch2 as any).listeningStack = {
      [Symbol.asyncIterator]: async function* () {
        for (const e of events) yield e;
      },
      close: closeSpy,
    };
    await (dispatch2 as any).handleEvents(ctx);
    expect(refreshSpy).toHaveBeenCalled();
    expect(
      refreshSpy.mock.calls.some(
        (call) => JSON.stringify(call).includes("evt-1")
      )
    ).toBe(true);
    // different owner filtered out by mspEventOnly
    expect(
      refreshSpy.mock.calls.some(
        (call) => JSON.stringify(call).includes("evt-2")
      )
    ).toBe(false);

    // handleEvents ignores stream when no adapter
    const noAdapter = new FabricClientDispatch(undefined as any);
    Object.defineProperty(noAdapter, "log", {
      value: {
        for: jest.fn().mockReturnThis(),
        error: jest.fn(),
        info: jest.fn(),
        verbose: jest.fn(),
        debug: jest.fn(),
      },
      configurable: true,
    });
    (noAdapter as any).listeningStack = {
      [Symbol.asyncIterator]: async function* () {},
      close: jest.fn(),
    };
    await (noAdapter as any).handleEvents(ctx);

    // close with a listening stack that throws on close
    const closeErr = new FabricClientDispatch(undefined as any);
    Object.defineProperty(closeErr, "log", {
      value: {
        for: jest.fn().mockReturnThis(),
        error: jest.fn(),
        info: jest.fn(),
        verbose: jest.fn(),
        debug: jest.fn(),
      },
      configurable: true,
    });
    const closeAdapter = new FabricClientAdapter(
      peerConfigFor("orgb") as any,
      `inproc-dispatch-close-${Date.now()}`
    );
    (closeErr as any).adapter = closeAdapter;
    (closeErr as any).listeningStack = {
      [Symbol.asyncIterator]: async function* () {},
      close: jest.fn(async () => {
        throw new Error("close fail");
      }),
    };
    await expect(closeErr.close(ctx as any)).resolves.toBeUndefined();

    // iterator error path triggers close
    const failing = new FabricClientDispatch(undefined as any);
    Object.defineProperty(failing, "log", {
      value: {
        for: jest.fn().mockReturnThis(),
        error: jest.fn(),
        info: jest.fn(),
        verbose: jest.fn(),
        debug: jest.fn(),
      },
      configurable: true,
    });
    const makeFakeLogCtx = (base: any) => {
      const result: any = { log: base.log, ctxArgs: [], ctx };
      result.for = () => result;
      return async () => result;
    };
    const failingAdapter: any = {
      config: {
        chaincodeName: "cc",
        channel: "chan",
        mspId: "OrgbMSP",
        mspEventOnly: false,
      },
      refresh: jest.fn(),
      context: jest.fn(async () => ctx),
      log: stubAdapter.log,
      logCtx: makeFakeLogCtx(stubAdapter),
    };
    (failing as any).adapter = failingAdapter;
    (failing as any).models = [{ name: "OtherProduct" }];
    (failing as any).listeningStack = {
      // eslint-disable-next-line require-yield
      [Symbol.asyncIterator]: async function* () {
        throw new Error("stream broken");
      },
      close: jest.fn(),
    };
    await (failing as any).handleEvents(ctx);
  });

  it("covers FabricERC20ClientRepository methods with stubbed transactions", async () => {
    const adapter = new FabricClientAdapter(
      peerConfigFor("orgb", { contractName: "ERC20Contract" }) as any,
      `inproc-erc20-${Date.now()}`
    );
    const repo = new FabricERC20ClientRepository(adapter);

    const evalSpy = jest
      .spyOn(adapter, "evaluateTransaction")
      .mockImplementation(async (_ctx: any, api: string) => {
        switch (api) {
          case "TokenName":
            return encode("TestToken");
          case "Symbol":
            return encode("TST");
          case "Decimals":
            return encode("2");
          case "TotalSupply":
            return encode("1000");
          case "BalanceOf":
            return encode("500");
          case "Allowance":
            return encode("25");
          case "ClientAccountBalance":
            return encode("100");
          case "ClientAccountID":
            return encode("acct-1");
          case "CheckInitialized":
            return encode("");
          default:
            return encode("0");
        }
      });
    const submitSpy = jest
      .spyOn(adapter, "submitTransaction")
      .mockImplementation(async (_ctx: any, api: string) => {
        if (
          api === "Transfer" ||
          api === "TransferFrom" ||
          api === "Approve" ||
          api === "Initialize"
        ) {
          return encode("true");
        }
        if (api === "Allowance") {
          return encode("25");
        }
        return encode("ok");
      });

    expect(await repo.tokenName()).toBe("TestToken");
    expect(await repo.symbol()).toBe("TST");
    expect(await repo.decimals()).toBe(2);
    expect(await repo.totalSupply()).toBe(1000);
    expect(await repo.balanceOf("owner")).toBe(500);
    expect(await repo.transfer("to", 10)).toBe(true);
    expect(await repo.transferFrom("from", "to", 5)).toBe(true);
    expect(await repo.approve("spender", 15)).toBe(true);
    expect(await repo.allowance("owner", "spender")).toBe(25);
    expect(
      await repo.initialize(
        new ERC20Token({ name: "TestToken", symbol: "TST", decimals: 2 })
      )
    ).toBe(true);
    await expect(repo.checkInitialized()).resolves.toBeUndefined();
    await repo.mint(100);
    await repo.burn(50);
    await repo.burnFrom("acct", 10);
    expect(await repo.clientAccountBalance()).toBe(100);
    expect(await repo.clientAccountID()).toBe("acct-1");
    expect(repo.decode(encode("abc"))).toBe("abc");

    // updateObservers branches
    const ercCtx = await adapter.context(OperationKeys.CREATE, {}, ERC20Wallet);
    const savedHandler = (repo as any).observerHandler;
    (repo as any).observerHandler = undefined;
    await expect(
      repo.updateObservers(
        ERC20Wallet,
        OperationKeys.CREATE,
        "wallet-1",
        ercCtx as any
      )
    ).rejects.toThrow(InternalError);
    const updateObservers = jest.fn().mockResolvedValue(undefined);
    Object.assign(repo, {
      observerHandler: { count: () => 1, updateObservers },
    });
    const parseSpy = jest
      .spyOn(Sequence, "parseValue")
      .mockImplementation((_t: any, v: any) => `parsed-${v}` as any);
    await repo.updateObservers(
      ERC20Wallet,
      OperationKeys.CREATE,
      "w-1",
      ercCtx as any
    );
    await repo.updateObservers(
      ERC20Wallet,
      BulkCrudOperationKeys.CREATE_ALL,
      ["w-1", "w-2"],
      ercCtx as any
    );
    await repo.updateObservers(
      ERC20Wallet,
      OperationKeys.CREATE,
      undefined as any,
      ercCtx as any
    );
    expect(updateObservers).toHaveBeenCalled();
    (repo as any).observerHandler = savedHandler;
    parseSpy.mockRestore();
    evalSpy.mockRestore();
    submitSpy.mockRestore();
  });

  it("covers CoreUtils helpers, crypto/fs and HSM error path with real materials", async () => {
    const cfg = caConfigFor("orgb");
    const caUser = await CoreUtils.getCAUser(
      "orgb.ca",
      keyPem,
      certPem,
      "OrgbMSP"
    );
    expect(caUser.getName()).toBe("orgb.ca");
    const suite1 = CoreUtils.getCryptoSuite();
    const suite2 = CoreUtils.getCryptoSuite();
    expect(suite1).toBeDefined();
    expect(suite2).toBeDefined();
    const suiteOpt = CoreUtils.getCryptoSuite({} as any);
    expect(CoreUtils.getCryptoSuite({} as any)).toBe(suiteOpt);

    await expect(
      CoreUtils.getCAUser("orgb.ca", undefined, certPem, "OrgbMSP")
    ).rejects.toThrow();

    const ski = await CoreUtils.getCertificateSKI(certPem);
    expect(Buffer.isBuffer(ski)).toBe(true);
    const hsmKey = await CoreUtils.getHSMEnrollmentKey(
      {
        getKey: jest.fn(async () => ({ isPrivate: () => true })),
      } as any,
      certPem,
      {
        library: "/x",
        pin: "1",
        keyIdHex: "abcd",
      } as any
    );
    expect(hsmKey).toBeDefined();
    await expect(
      CoreUtils.getHSMEnrollmentKey(
        { getKey: jest.fn(async () => null) } as any,
        certPem,
        { library: "/x", pin: "1" } as any
      )
    ).rejects.toThrow();
    expect(() =>
      CoreUtils.getSoftwareEnrollmentKey({ createKeyFromRaw: jest.fn() } as any, undefined)
    ).toThrow();

    const identity = await CoreUtils.getIdentity("OrgbMSP", certDir);
    expect(identity.mspId).toBe("OrgbMSP");
    expect(Buffer.from(identity.credentials as any).toString()).toContain(
      "BEGIN CERTIFICATE"
    );
    expect(await CoreUtils.getFirstDirFileName(certDir)).toContain("cert");
    expect(await CoreUtils.getFirstDirFileNameContent(certDir)).toContain(
      "BEGIN CERTIFICATE"
    );
    expect(
      await CoreUtils.getFileContent(path.join(certDir, fs.readdirSync(certDir)[0]))
    ).toContain("BEGIN CERTIFICATE");
    expect(await CoreUtils.readFile(Buffer.from("abc"))).toEqual(Buffer.from("abc"));
    expect(
      (await CoreUtils.readFile(path.join(certDir, fs.readdirSync(certDir)[0]))).toString()
    ).toContain("BEGIN CERTIFICATE");
    // CoreUtils.getSigner resolves to a signer function in Node (via
    // crypto.createPrivateKey) and in browsers (via WebCrypto).
    const coreSigner = await CoreUtils.getSigner(keyDir);
    expect(typeof coreSigner).toBe("function");
    const priv = await (CoreUtils as any).extractPrivateKey(Buffer.from(keyPem));
    expect(priv).toBeDefined();

    const { aki, serial } = getAkiAndSerialFromCert(certPem);
    expect(aki).toMatch(/^[0-9A-F]+$/);
    expect(serial.length).toBeGreaterThan(0);
    expect(() => getAkiAndSerialFromCert("not-a-cert")).toThrow();

    // fabric-fs public API with real certs
    expect((await getIdentity("OrgbMSP", certDir)).mspId).toBe("OrgbMSP");
    expect(typeof (await getSigner(keyDir))).toBe("function");
    expect((await extractPrivateKey(Buffer.from(keyPem))) as CryptoKey).toBeDefined();

    // HSM error paths
    expect(() => new HSMSignerFactoryCustom("/missing/lib.so")).toThrow(
      MissingPKCSS11Lib
    );
    const hsmAdapter = await createOrgAdapter("orgb", {
      hsm: {
        library: "/missing/lib.so",
        pin: "1234",
        tokenLabel: "e2e",
        slot: 0,
      },
    } as any);
    const hsmRepo = new FabricClientRepository(hsmAdapter, Address, true);
    await expect(
      hsmRepo.read(1, await hsmAdapter.context(OperationKeys.READ, {}, Address))
    ).rejects.toThrow(UnsupportedError);
    await hsmAdapter.shutdown();

    // CryptoUtils additional branches
    const signature = await CryptoUtils.sign(keyPem, Buffer.from("data"));
    expect(await CryptoUtils.verify(certPem, signature, Buffer.from("data"))).toBe(
      true
    );
    await expect(
      CryptoUtils.verify("not-a-cert", signature, Buffer.from("data"))
    ).rejects.toThrow();
    await expect(CryptoUtils.extractPublicKey(certPem)).rejects.toThrow();
    expect(CryptoUtils.decode(CryptoUtils.encode("abc"))).toBe("abc");
    void cfg;
  });
});
