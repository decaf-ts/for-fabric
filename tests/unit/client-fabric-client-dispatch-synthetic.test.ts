import { it } from "@decaf-ts/for-testing";
import "reflect-metadata";
import "../../src/shared/overrides";

import { Adapter, Context } from "@decaf-ts/core";
import type { Client } from "@grpc/grpc-js";
import { FabricClientAdapter } from "../../src/client/FabricClientAdapter";
import { FabricClientDispatch } from "../../src/client/FabricClientDispatch";
import { DefaultFabricClientFlags } from "../../src/client/constants";
import type { PeerConfig } from "../../src/shared/types";

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

const makeLogger = () => ({
  for: jest.fn().mockReturnThis(),
  clear: jest.fn().mockReturnThis(),
  info: jest.fn(),
  error: jest.fn(),
  verbose: jest.fn(),
  debug: jest.fn(),
  silly: jest.fn(),
  warn: jest.fn(),
});

const makeContext = (flags: Record<string, any> = {}) => {
  const ctx = new Context();
  ctx.accumulate({ logger: makeLogger(), ...flags } as any);
  return ctx;
};

const makeClient = () => ({ close: jest.fn() } as unknown as Client);

const createDispatch = (client?: Client) => {
  const dispatch = new FabricClientDispatch(client ?? makeClient());
  Object.defineProperty(dispatch, "log", {
    value: makeLogger(),
    configurable: true,
  });
  return dispatch;
};

const createAdapterStub = (ctx: Context, configOverrides: Partial<PeerConfig> = {}) => {
  const createMock = jest.fn();
  const updateMock = jest.fn();
  const deleteMock = jest.fn();
  const createAllMock = jest.fn();
  const updateAllMock = jest.fn();
  const deleteAllMock = jest.fn();

  const stub = {
    refresh: jest.fn().mockResolvedValue(undefined),
    context: jest.fn().mockResolvedValue(ctx),
    create: createMock,
    update: updateMock,
    delete: deleteMock,
    createAll: createAllMock,
    updateAll: updateAllMock,
    deleteAll: deleteAllMock,
    config: {
      chaincodeName: "testcc",
      channel: "testchannel",
      mspId: "Org1MSP",
      ...configOverrides,
    },
    alias: "stub-adapter",
    logCtx: jest.fn().mockImplementation((argsArr: any[]) => {
      const realCtx =
        (Array.isArray(argsArr)
          ? argsArr.find(
              (a) => a && typeof (a as any).getOrUndefined === "function"
            )
          : undefined) ?? ctx;
      return {
        log: makeLogger(),
        ctx: realCtx,
        ctxArgs: [realCtx],
        for: jest.fn().mockReturnThis(),
      };
    }),
  } as unknown as FabricClientAdapter;
  return {
    stub,
    ctx,
    crud: {
      create: createMock,
      update: updateMock,
      delete: deleteMock,
      createAll: createAllMock,
      updateAll: updateAllMock,
      deleteAll: deleteAllMock,
    },
  };
};

const mockStaticLogCtx = (ctx: Context) => {
  jest.spyOn(Adapter, "logCtx").mockImplementation((...mockArgs: any[]) => {
    const userArgs = mockArgs.slice(3);
    return {
      log: makeLogger(),
      ctx,
      ctxArgs: userArgs.length > 0 ? userArgs : [ctx],
      for: jest.fn().mockReturnThis(),
    } as any;
  });
};

type MockGateway = {
  getGatewaySpy: jest.SpyInstance;
  getNetworkMock: jest.Mock;
  getChaincodeEventsMock: jest.Mock;
  listeningStackClose: jest.Mock;
  gatewayClose: jest.Mock;
};

const mockGetGateway = (): MockGateway => {
  const listeningStackClose = jest.fn().mockResolvedValue(undefined);
  const getChaincodeEventsMock = jest.fn().mockImplementation(async () => ({
    [Symbol.asyncIterator]: async function* () {},
    close: listeningStackClose,
  }));
  const getNetworkMock = jest.fn().mockReturnValue({
    getChaincodeEvents: getChaincodeEventsMock,
  });
  const gatewayClose = jest.fn();
  const getGatewaySpy = jest
    .spyOn(FabricClientAdapter, "getGateway")
    .mockResolvedValue({
      getNetwork: getNetworkMock,
      close: gatewayClose,
    } as any);
  return {
    getGatewaySpy,
    getNetworkMock,
    getChaincodeEventsMock,
    listeningStackClose,
    gatewayClose,
  };
};

// ---------------------------------------------------------------------------
// Suite 1: FabricClientDispatch always uses the native gateway event stream
// ---------------------------------------------------------------------------

describe("FabricClientDispatch — native gateway lifecycle", () => {
  afterEach(() => jest.restoreAllMocks());

  async function initGateway() {
    const ctx = makeContext();
    const { stub: adapter, crud } = createAdapterStub(ctx);
    const dispatch = createDispatch();
    const gateway = mockGetGateway();

    dispatch["adapter"] = adapter;
    dispatch["models"] = [];

    jest.spyOn(dispatch as any, "handleEvents").mockResolvedValue(undefined);
    mockStaticLogCtx(ctx);

    await dispatch["initialize"]();

    return { dispatch, adapter, ctx, crud, gateway };
  }

  it("opens a real gateway chaincode-event subscription on initialize", async () => {
    const { dispatch, gateway } = await initGateway();

    expect(gateway.getGatewaySpy).toHaveBeenCalledTimes(1);
    expect(gateway.getNetworkMock).toHaveBeenCalledWith("testchannel");
    expect(gateway.getChaincodeEventsMock).toHaveBeenCalledWith("testcc");
    expect((dispatch as any).initialized).toBe(true);
    expect((dispatch as any).listeningStack).toBeDefined();
    expect((dispatch as any).gateway).toBeDefined();
  });

  it("does not wrap CRUD methods on the observed adapter", async () => {
    const ctx = makeContext();
    const { stub: adapter, crud } = createAdapterStub(ctx);
    const dispatch = createDispatch();
    const gateway = mockGetGateway();

    const before = {
      create: (adapter as any).create,
      update: (adapter as any).update,
      delete: (adapter as any).delete,
      createAll: (adapter as any).createAll,
      updateAll: (adapter as any).updateAll,
      deleteAll: (adapter as any).deleteAll,
    };

    dispatch["adapter"] = adapter;
    dispatch["models"] = [];
    jest.spyOn(dispatch as any, "handleEvents").mockResolvedValue(undefined);
    mockStaticLogCtx(ctx);

    await dispatch["initialize"]();

    expect((adapter as any).create).toBe(before.create);
    expect((adapter as any).update).toBe(before.update);
    expect((adapter as any).delete).toBe(before.delete);
    expect((adapter as any).createAll).toBe(before.createAll);
    expect((adapter as any).updateAll).toBe(before.updateAll);
    expect((adapter as any).deleteAll).toBe(before.deleteAll);
    expect(gateway.getGatewaySpy).toHaveBeenCalledTimes(1);

    // Local CRUD calls do not emit synthetic observer notifications.
    await (adapter as any).create({}, "p-1", {}, {}, ctx);
    await (adapter as any).update({}, "p-1", {}, {}, ctx);
    await (adapter as any).delete({}, "p-1", ctx);
    expect(crud.create).toHaveBeenCalledTimes(1);
    expect(crud.update).toHaveBeenCalledTimes(1);
    expect(crud.delete).toHaveBeenCalledTimes(1);
    expect(adapter.refresh).not.toHaveBeenCalled();
  });

  it("does not open a second subscription while already initialized", async () => {
    const { dispatch, gateway } = await initGateway();

    await dispatch["initialize"]();
    await dispatch["initialize"]();

    expect(gateway.getGatewaySpy).toHaveBeenCalledTimes(1);
    expect(gateway.getChaincodeEventsMock).toHaveBeenCalledTimes(1);
  });

  it("close releases the subscription and gateway, resets state and permits re-subscribe", async () => {
    const ctx = makeContext();
    const { stub: adapter } = createAdapterStub(ctx);
    const dispatch = createDispatch();
    const firstStackClose = jest.fn().mockResolvedValue(undefined);
    const firstGatewayClose = jest.fn();
    const secondStackClose = jest.fn().mockResolvedValue(undefined);
    const secondGatewayClose = jest.fn();
    const getChaincodeEventsMock = jest
      .fn()
      .mockResolvedValueOnce({
        [Symbol.asyncIterator]: async function* () {},
        close: firstStackClose,
      })
      .mockResolvedValueOnce({
        [Symbol.asyncIterator]: async function* () {},
        close: secondStackClose,
      });
    const getGatewaySpy = jest
      .spyOn(FabricClientAdapter, "getGateway")
      .mockResolvedValueOnce({
        getNetwork: () => ({ getChaincodeEvents: getChaincodeEventsMock }),
        close: firstGatewayClose,
      } as any)
      .mockResolvedValueOnce({
        getNetwork: () => ({ getChaincodeEvents: getChaincodeEventsMock }),
        close: secondGatewayClose,
      } as any);

    dispatch["adapter"] = adapter;
    dispatch["models"] = [];
    jest.spyOn(dispatch as any, "handleEvents").mockResolvedValue(undefined);
    mockStaticLogCtx(ctx);

    await dispatch["initialize"]();
    expect((dispatch as any).initialized).toBe(true);
    expect((dispatch as any).listeningStack).toBeDefined();
    expect((dispatch as any).gateway).toBeDefined();

    await dispatch.close();

    expect(firstStackClose).toHaveBeenCalledTimes(1);
    expect(firstGatewayClose).toHaveBeenCalledTimes(1);
    expect((dispatch as any).initialized).toBe(false);
    expect((dispatch as any).listeningStack).toBeUndefined();
    expect((dispatch as any).gateway).toBeUndefined();

    await dispatch["initialize"]();

    expect(getGatewaySpy).toHaveBeenCalledTimes(2);
    expect(getChaincodeEventsMock).toHaveBeenCalledTimes(2);
    expect((dispatch as any).initialized).toBe(true);
    expect((dispatch as any).listeningStack).toBeDefined();
    expect((dispatch as any).gateway).toBeDefined();

    await dispatch.close();
    expect(secondStackClose).toHaveBeenCalledTimes(1);
    expect(secondGatewayClose).toHaveBeenCalledTimes(1);
  });

  it("close still resets state when the listener stack or gateway close fails", async () => {
    const ctx = makeContext();
    const { stub: adapter } = createAdapterStub(ctx);
    const dispatch = createDispatch();
    const getGatewaySpy = jest
      .spyOn(FabricClientAdapter, "getGateway")
      .mockResolvedValue({
        getNetwork: () => ({
          getChaincodeEvents: jest.fn().mockResolvedValue({
            [Symbol.asyncIterator]: async function* () {},
            close: jest.fn().mockRejectedValue(new Error("stack close failed")),
          }),
        }),
        close: jest.fn(() => {
          throw new Error("gateway close failed");
        }),
      } as any);

    dispatch["adapter"] = adapter;
    dispatch["models"] = [];
    jest.spyOn(dispatch as any, "handleEvents").mockResolvedValue(undefined);
    mockStaticLogCtx(ctx);

    await dispatch["initialize"]();
    expect(getGatewaySpy).toHaveBeenCalledTimes(1);

    await expect(dispatch.close()).resolves.toBeUndefined();
    expect((dispatch as any).initialized).toBe(false);
    expect((dispatch as any).listeningStack).toBeUndefined();
    expect((dispatch as any).gateway).toBeUndefined();
  });

  it("initialize throws when no adapter is observed", async () => {
    const dispatch = createDispatch();
    mockStaticLogCtx(makeContext());

    await expect(dispatch["initialize"]()).rejects.toThrow(
      "No adapter or config observed for dispatch"
    );
  });

  it("abandons the gateway subscription when closed during startup", async () => {
    const ctx = makeContext();
    const { stub: adapter } = createAdapterStub(ctx);
    const dispatch = createDispatch();
    dispatch["adapter"] = adapter;
    dispatch["models"] = [];

    let releaseGateway!: (gateway: any) => void;
    const gatewayPromise = new Promise<any>((resolve) => {
      releaseGateway = resolve;
    });
    jest
      .spyOn(FabricClientAdapter, "getGateway")
      .mockReturnValue(gatewayPromise as any);

    const initializing = (dispatch as any).initialize();
    await new Promise((resolve) => setTimeout(resolve, 0));

    await dispatch.close();

    const gateway = {
      close: jest.fn().mockResolvedValue(undefined),
      getNetwork: jest.fn(),
    };
    releaseGateway(gateway);
    await initializing;

    expect(gateway.getNetwork).not.toHaveBeenCalled();
    expect(gateway.close).toHaveBeenCalled();
  });

  it("a cancelled superseded stream does not close a newly subscribed session", async () => {
    const ctx = makeContext();
    const { stub: adapter } = createAdapterStub(ctx);
    const dispatch = createDispatch();
    mockStaticLogCtx(ctx);

    let rejectOld!: (reason: any) => void;
    const oldStack = {
      [Symbol.asyncIterator]: () => ({
        next: () =>
          new Promise((_resolve, reject) => {
            rejectOld = reject;
          }),
      }),
      close: jest.fn().mockResolvedValue(undefined),
    };
    const newStack = {
      [Symbol.asyncIterator]: () => ({
        next: () => new Promise(() => {}),
      }),
      close: jest.fn().mockResolvedValue(undefined),
    };
    const oldGatewayClose = jest.fn();
    const newGatewayClose = jest.fn();
    const getChaincodeEventsMock = jest
      .fn()
      .mockResolvedValueOnce(oldStack)
      .mockResolvedValueOnce(newStack);
    jest
      .spyOn(FabricClientAdapter, "getGateway")
      .mockResolvedValueOnce({
        getNetwork: () => ({
          getChaincodeEvents: getChaincodeEventsMock,
        }),
        close: oldGatewayClose,
      } as any)
      .mockResolvedValueOnce({
        getNetwork: () => ({
          getChaincodeEvents: getChaincodeEventsMock,
        }),
        close: newGatewayClose,
      } as any);

    dispatch["adapter"] = adapter;
    dispatch["models"] = [];
    const firstGeneration = dispatch.currentGeneration();
    await dispatch["initialize"]();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(typeof rejectOld).toBe("function");

    await dispatch.close();
    expect(dispatch.isSuperseded(firstGeneration)).toBe(true);
    expect(oldStack.close).toHaveBeenCalledTimes(1);
    expect(oldGatewayClose).toHaveBeenCalledTimes(1);

    await dispatch["initialize"]();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((dispatch as any).initialized).toBe(true);
    expect((dispatch as any).listeningStack).toBe(newStack);

    rejectOld(
      Object.assign(new Error("CANCELLED: Cancelled on client"), { code: 1 })
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect((dispatch as any).initialized).toBe(true);
    expect((dispatch as any).listeningStack).toBe(newStack);
    expect((dispatch as any).adapter).toBe(adapter);
    expect(newStack.close).not.toHaveBeenCalled();
    expect(newGatewayClose).not.toHaveBeenCalled();

    await dispatch.close();
  });

  it("stops dispatching events from a superseded stream after re-subscribe", async () => {
    const ctx = makeContext();
    const { stub: adapter } = createAdapterStub(ctx);
    const dispatch = createDispatch();
    mockStaticLogCtx(ctx);

    let releaseOld!: (value: any) => void;
    const oldNext = jest
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseOld = resolve;
          })
      )
      .mockResolvedValue({ done: true, value: undefined });
    const oldStack = {
      [Symbol.asyncIterator]: () => ({ next: oldNext }),
      close: jest.fn().mockResolvedValue(undefined),
    };
    const newStack = {
      [Symbol.asyncIterator]: () => ({
        next: () => new Promise(() => {}),
      }),
      close: jest.fn().mockResolvedValue(undefined),
    };
    const getChaincodeEventsMock = jest
      .fn()
      .mockResolvedValueOnce(oldStack)
      .mockResolvedValueOnce(newStack);
    jest
      .spyOn(FabricClientAdapter, "getGateway")
      .mockResolvedValueOnce({
        getNetwork: () => ({
          getChaincodeEvents: getChaincodeEventsMock,
        }),
        close: jest.fn(),
      } as any)
      .mockResolvedValueOnce({
        getNetwork: () => ({
          getChaincodeEvents: getChaincodeEventsMock,
        }),
        close: jest.fn(),
      } as any);

    dispatch["adapter"] = adapter;
    dispatch["models"] = [];
    await dispatch["initialize"]();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(typeof releaseOld).toBe("function");

    await dispatch.close();
    await dispatch["initialize"]();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((dispatch as any).listeningStack).toBe(newStack);

    releaseOld({
      done: false,
      value: {
        eventName: "assets_create_Org1MSP",
        payload: new TextEncoder().encode(JSON.stringify({ id: "old-1" })),
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(adapter.refresh).not.toHaveBeenCalled();
    expect((dispatch as any).initialized).toBe(true);
    expect((dispatch as any).listeningStack).toBe(newStack);

    await dispatch.close();
  });
});

// ---------------------------------------------------------------------------
// Suite 2: FabricClientAdapter shutdown procedure
// ---------------------------------------------------------------------------

describe("FabricClientAdapter — shutdown procedure", () => {
  const makePeerConfig = (overrides: Partial<PeerConfig> = {}): PeerConfig => ({
    cryptoPath: "/tmp",
    keyCertOrDirectoryPath: "key",
    certCertOrDirectoryPath: "cert",
    tlsCert: "tls",
    peerEndpoint: "localhost:7051",
    peerHostAlias: "peer0.org1.example.com",
    chaincodeName: "testcc",
    mspId: "Org1MSP",
    channel: "mychannel",
    evaluateTimeout: 5,
    endorseTimeout: 15,
    submitTimeout: 5,
    commitTimeout: 60,
    ...overrides,
  });

  afterEach(() => jest.restoreAllMocks());

  it("closes the gRPC client on shutdown", async () => {
    const adapter = new FabricClientAdapter(
      makePeerConfig(),
      `adapter-${Math.random()}`
    );
    const fakeClient = { close: jest.fn() };
    (adapter as any)._client = fakeClient;

    await adapter.shutdown();

    expect(fakeClient.close).toHaveBeenCalledTimes(1);
  });

  it("closes the dispatch when shutting down", async () => {
    const adapter = new FabricClientAdapter(
      makePeerConfig(),
      `adapter-${Math.random()}`
    );
    const fakeClient = { close: jest.fn() };
    (adapter as any)._client = fakeClient;

    const mockDispatch = {
      close: jest.fn().mockResolvedValue(undefined),
    };
    (adapter as any).dispatch = mockDispatch;

    await adapter.shutdown();

    expect(mockDispatch.close).toHaveBeenCalledTimes(1);
    expect(fakeClient.close).toHaveBeenCalledTimes(1);
  });

  it("does not throw when no dispatch or client is attached", async () => {
    const adapter = new FabricClientAdapter(
      makePeerConfig(),
      `adapter-${Math.random()}`
    );
    jest.spyOn(adapter, "getClient").mockReturnValue(undefined as any);
    await expect(adapter.shutdown()).resolves.toBeUndefined();
  });

  it("Dispatch() passes the gRPC client to FabricClientDispatch", () => {
    const adapter = new FabricClientAdapter(
      makePeerConfig(),
      `adapter-${Math.random()}`
    );
    const fakeClient = { close: jest.fn() } as unknown as Client;
    jest.spyOn(adapter, "getClient").mockReturnValue(fakeClient);

    const dispatch = adapter.Dispatch();

    expect(dispatch).toBeInstanceOf(FabricClientDispatch);
    expect((dispatch as any).client).toBe(fakeClient);
  });

  it("no longer exposes a syntheticEvents flag in defaults or config", () => {
    const adapter = new FabricClientAdapter(
      makePeerConfig(),
      `adapter-${Math.random()}`
    );

    expect("syntheticEvents" in (DefaultFabricClientFlags as any)).toBe(false);
    expect((adapter.config as any).syntheticEvents).toBeUndefined();
  });
});
