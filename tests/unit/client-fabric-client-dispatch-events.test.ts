import { it } from "@decaf-ts/for-testing";
import "reflect-metadata";

import { Adapter, BaseModel, column, Context, pk, table } from "@decaf-ts/core";
import { uses } from "@decaf-ts/decoration";
import { model, Model, ModelArg } from "@decaf-ts/decorator-validation";
import type { Client } from "@grpc/grpc-js";
import { FabricClientAdapter } from "../../src/client/FabricClientAdapter";
import { FabricClientDispatch } from "../../src/client/FabricClientDispatch";
import { FabricFlavour } from "../../src/shared/constants";
import { generateFabricEventName } from "../../src/shared/events";
import type { PeerConfig } from "../../src/shared/types";

@uses(FabricFlavour)
@table("dispatch_table_model")
@model()
class DispatchTableModel extends BaseModel {
  @pk()
  id!: string;

  @column()
  name?: string;

  constructor(arg?: ModelArg<DispatchTableModel>) {
    super(arg);
  }
}

@uses(FabricFlavour)
@table("dispatch_second_model")
@model()
class DispatchSecondModel extends BaseModel {
  @pk()
  id!: string;

  constructor(arg?: ModelArg<DispatchSecondModel>) {
    super(arg);
  }
}

class InlineDispatchModel extends Model {
  @pk()
  id!: string;
}

const createContext = () => {
  const ctx = new Context();
  ctx.accumulate({
    logger: {
      for: jest.fn().mockReturnThis(),
      clear: jest.fn().mockReturnThis(),
      info: jest.fn(),
      error: jest.fn(),
      verbose: jest.fn(),
      debug: jest.fn(),
    },
  } as any);
  return ctx;
};

const createDispatch = () => {
  const client = { close: jest.fn() } as unknown as Client;
  const dispatch = new FabricClientDispatch(client);
  const log = {
    for: jest.fn().mockReturnThis(),
    error: jest.fn(),
    verbose: jest.fn(),
    info: jest.fn(),
    debug: jest.fn(),
  };
  Object.defineProperty(dispatch, "log", {
    value: log,
    configurable: true,
  });
  return { dispatch, log };
};

const createAdapterStub = (configOverrides?: Partial<PeerConfig>) => {
  const adapter = {
    refresh: jest.fn().mockResolvedValue(undefined),
    context: jest.fn().mockResolvedValue(createContext()),
    config: {
      chaincodeName: "testcc",
      channel: "testchannel",
      mspId: "Org1MSP",
      ...configOverrides,
    },
    alias: "stubbed-adapter",
    logCtx: jest.fn().mockImplementation((...args: any[]) => {
      const ctx = args[0];
      const logger = {
        for: jest.fn().mockReturnThis(),
        clear: jest.fn().mockReturnThis(),
        info: jest.fn(),
        error: jest.fn(),
        verbose: jest.fn(),
      };
      return {
        log: logger,
        ctx: ctx || createContext(),
        ctxArgs: ctx ? [ctx] : [createContext()],
        for: jest.fn().mockReturnThis(),
      };
    }),
  } as unknown as FabricClientAdapter;
  return adapter;
};

const mockAdapterLogCtx = (ctx: Context) => {
  const logger = {
    for: jest.fn().mockReturnThis(),
    clear: jest.fn().mockReturnThis(),
    info: jest.fn(),
    error: jest.fn(),
    verbose: jest.fn(),
  };
  jest.spyOn(Adapter, "logCtx").mockReturnValue({
    log: logger,
    ctx,
    ctxArgs: [ctx],
    for: jest.fn().mockReturnThis(),
  } as any);
};

describe("FabricClientDispatch events", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("forwards chaincode events to the observed adapter", async () => {
    const { dispatch } = createDispatch();
    const adapter = createAdapterStub();
    dispatch["adapter"] = adapter;
    dispatch["models"] = [{ name: "Fallback" }];
    const ctx = createContext();
    mockAdapterLogCtx(ctx);

    dispatch["listeningStack"] = {
      [Symbol.asyncIterator]: async function* () {
        yield {
          eventName: "assets_create_Org1MSP",
          payload: new TextEncoder().encode(JSON.stringify({ id: "evt-1" })),
        };
      },
      close: jest.fn(),
    };

    await (dispatch as any).handleEvents(ctx);
    expect(adapter.refresh).toHaveBeenCalledWith(
      "assets",
      "create",
      "evt-1",
      ctx
    );
  });

  it("ignores chaincode events targeting a different MSP when mspEventOnly is true", async () => {
    const { dispatch } = createDispatch();
    const adapter = createAdapterStub({ mspEventOnly: true });
    dispatch["adapter"] = adapter;
    dispatch["models"] = [{ name: "Fallback" }];
    const ctx = createContext();
    mockAdapterLogCtx(ctx);

    dispatch["listeningStack"] = {
      [Symbol.asyncIterator]: async function* () {
        yield {
          eventName: "wallets_update_OtherOrg",
          payload: new TextEncoder().encode(JSON.stringify({ id: "evt-2" })),
        };
      },
      close: jest.fn(),
    };

    await (dispatch as any).handleEvents(ctx);
    expect(adapter.refresh).not.toHaveBeenCalled();
  });

  it("forwards events from a different MSP when mspEventOnly is false (default)", async () => {
    const { dispatch } = createDispatch();
    // mspEventOnly not set — defaults to false
    const adapter = createAdapterStub();
    dispatch["adapter"] = adapter;
    dispatch["models"] = [{ name: "Fallback" }];
    const ctx = createContext();
    mockAdapterLogCtx(ctx);

    dispatch["listeningStack"] = {
      [Symbol.asyncIterator]: async function* () {
        yield {
          eventName: "wallets_update_OtherOrg",
          payload: new TextEncoder().encode(JSON.stringify({ id: "evt-x" })),
        };
      },
      close: jest.fn(),
    };

    await (dispatch as any).handleEvents(ctx);
    // Event must reach the adapter even though owner !== mspId
    expect(adapter.refresh).toHaveBeenCalledWith(
      "wallets",
      "update",
      "evt-x",
      ctx
    );
  });

  it("forwards events from the same MSP when mspEventOnly is true", async () => {
    const { dispatch } = createDispatch();
    const adapter = createAdapterStub({ mspEventOnly: true });
    dispatch["adapter"] = adapter;
    dispatch["models"] = [{ name: "Fallback" }];
    const ctx = createContext();
    mockAdapterLogCtx(ctx);

    dispatch["listeningStack"] = {
      [Symbol.asyncIterator]: async function* () {
        yield {
          eventName: "assets_create_Org1MSP",
          payload: new TextEncoder().encode(JSON.stringify({ id: "evt-y" })),
        };
      },
      close: jest.fn(),
    };

    await (dispatch as any).handleEvents(ctx);
    expect(adapter.refresh).toHaveBeenCalledWith(
      "assets",
      "create",
      "evt-y",
      ctx
    );
  });

  it("forwards events with no owner segment regardless of mspEventOnly", async () => {
    const { dispatch } = createDispatch();
    const adapter = createAdapterStub({ mspEventOnly: true });
    dispatch["adapter"] = adapter;
    dispatch["models"] = [{ name: "Fallback" }];
    const ctx = createContext();
    mockAdapterLogCtx(ctx);

    dispatch["listeningStack"] = {
      [Symbol.asyncIterator]: async function* () {
        // Event name has no owner segment (only table_event)
        yield {
          eventName: "assets_create",
          payload: new TextEncoder().encode(JSON.stringify({ id: "evt-z" })),
        };
      },
      close: jest.fn(),
    };

    await (dispatch as any).handleEvents(ctx);
    // owner is undefined → MSP filter is skipped even when mspEventOnly=true
    expect(adapter.refresh).toHaveBeenCalledWith(
      "assets",
      "create",
      "evt-z",
      ctx
    );
  });

  it("includes result payloads when provided", async () => {
    const { dispatch } = createDispatch();
    const adapter = createAdapterStub();
    dispatch["adapter"] = adapter;
    dispatch["models"] = [{ name: "Fallback" }];
    const ctx = createContext();
    mockAdapterLogCtx(ctx);

    const observerSpy = jest
      .spyOn(dispatch, "updateObservers")
      .mockResolvedValue(undefined);

    dispatch["listeningStack"] = {
      [Symbol.asyncIterator]: async function* () {
        yield {
          eventName: "assets_update_Org1MSP",
          payload: new TextEncoder().encode(
            JSON.stringify({ id: "evt-3", result: { value: 1 } })
          ),
        };
      },
      close: jest.fn(),
    };

    await (dispatch as any).handleEvents(ctx);

    expect(observerSpy).toHaveBeenCalledWith(
      "assets",
      "update",
      "evt-3",
      { value: 1 },
      expect.any(Context)
    );
  });

  it("contract-side event format (mspId in name, result in payload) reaches adapter.refresh without mspId", async () => {
    // Simulate the exact event format that FabricContractRepositoryObservableHandler
    // emits after the ContractAdapter.updateObservers fix: the mspId is encoded in the
    // event name via generateFabricEventName, and the payload carries { id, result }.
    const { dispatch } = createDispatch();
    const adapter = createAdapterStub();
    dispatch["adapter"] = adapter;
    dispatch["models"] = [{ name: "Fallback" }];
    const ctx = createContext();

    // Use a pass-through logCtx mock: returns all user args as ctxArgs so that
    // result payloads are forwarded to adapter.refresh (unlike the simple mock that
    // only returns [ctx]).
    const logger = {
      for: jest.fn().mockReturnThis(),
      clear: jest.fn().mockReturnThis(),
      info: jest.fn(),
      error: jest.fn(),
      verbose: jest.fn(),
    };
    jest.spyOn(Adapter, "logCtx").mockImplementation((...mockArgs: any[]) => {
      // Adapter.logCtx is called as logCtx(fn, event, flag, ...userArgs)
      const userArgs = mockArgs.slice(3);
      const context = userArgs[userArgs.length - 1] ?? ctx;
      return {
        log: logger,
        ctx: context,
        ctxArgs: userArgs.length > 0 ? userArgs : [ctx],
        for: jest.fn().mockReturnThis(),
      } as any;
    });

    const mspId = "Org1MSP"; // matches adapter.config.mspId
    const resultPayload = { name: "Alice", nif: "123456789" };

    // This is the event name generated by generateFabricEventName(table, event, owner)
    // where owner = mspId extracted from ctx.stub.getMspID() on the contract side.
    const eventName = generateFabricEventName("Wallet", "create", mspId);
    const eventPayload = new TextEncoder().encode(
      JSON.stringify({ id: "w-1", result: resultPayload })
    );

    dispatch["listeningStack"] = {
      [Symbol.asyncIterator]: async function* () {
        yield { eventName, payload: eventPayload };
      },
      close: jest.fn(),
    };

    await (dispatch as any).handleEvents(ctx);

    // adapter.refresh must be called with (model, event, id, result, ctx) —
    // the mspId from the event name must NOT appear in the refresh arguments.
    expect(adapter.refresh).toHaveBeenCalledWith(
      "Wallet", // table name (no mspId)
      "create",
      "w-1",
      resultPayload, // result forwarded as-is
      ctx // context (no mspId)
    );
    expect(adapter.refresh).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      mspId, // mspId must NOT appear in the args after id
      expect.anything()
    );
  });

  it("ignores a late event stream once the adapter is gone", async () => {
    const { dispatch } = createDispatch();

    dispatch["listeningStack"] = {
      // eslint-disable-next-line require-yield
      [Symbol.asyncIterator]: async function* () {
        throw new Error("the late stream must not be iterated");
      },
      close: jest.fn(),
    };

    await expect(
      (dispatch as any).handleEvents(createContext())
    ).resolves.toBeUndefined();
  });

  it("stops reading the stream when the last observer leaves mid-stream", async () => {
    const { dispatch } = createDispatch();
    const adapter = createAdapterStub();
    dispatch["adapter"] = adapter;
    dispatch["models"] = [{ name: "Fallback" }];
    const ctx = createContext();
    mockAdapterLogCtx(ctx);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    dispatch["listeningStack"] = {
      [Symbol.asyncIterator]: async function* () {
        yield {
          eventName: "assets_create_Org1MSP",
          payload: new TextEncoder().encode(JSON.stringify({ id: "before" })),
        };
        await gate;
        yield {
          eventName: "assets_update_Org1MSP",
          payload: new TextEncoder().encode(JSON.stringify({ id: "after" })),
        };
      },
      close: jest.fn(),
    };

    const handling = (dispatch as any).handleEvents(ctx);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(adapter.refresh).toHaveBeenCalledTimes(1);

    // `Adapter.unObserve()` clears the dispatch adapter synchronously while
    // the stream keeps iterating.
    dispatch["adapter"] = undefined;
    release();

    await expect(handling).resolves.toBeUndefined();
    expect(adapter.refresh).toHaveBeenCalledTimes(1);
  });

  it("abandons the gateway subscription when closed during startup", async () => {
    const { dispatch } = createDispatch();
    const adapter = createAdapterStub();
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

  const encode = (value: any) => new TextEncoder().encode(JSON.stringify(value));

  const makeStack = (events: any[]) => ({
    [Symbol.asyncIterator]: async function* () {
      for (const event of events) yield event;
    },
    close: jest.fn().mockResolvedValue(undefined),
  });

  const mockPassThroughLogCtx = () => {
    jest.spyOn(Adapter, "logCtx").mockImplementation((...mockArgs: any[]) => {
      const userArgs = mockArgs.slice(3);
      const context = userArgs[userArgs.length - 1];
      return {
        log: {
          for: jest.fn().mockReturnThis(),
          clear: jest.fn().mockReturnThis(),
          info: jest.fn(),
          error: jest.fn(),
          verbose: jest.fn(),
          debug: jest.fn(),
        },
        ctx: context,
        ctxArgs: userArgs,
        for: jest.fn().mockReturnThis(),
      } as any;
    });
  };

  it("resolves the target model by registered class name", async () => {
    const { dispatch } = createDispatch();
    const adapter = createAdapterStub();
    const ctx = createContext();
    dispatch["adapter"] = adapter;
    dispatch["models"] = [];
    dispatch["listeningStack"] = makeStack([
      {
        eventName: "DispatchTableModel_create_Org1MSP",
        payload: encode({ id: "cls-1", result: { id: "cls-1", name: "n" } }),
      },
    ]);
    mockPassThroughLogCtx();

    expect(Model.get("DispatchTableModel")).toBe(DispatchTableModel);

    await (dispatch as any).handleEvents(ctx);

    expect(adapter.refresh).toHaveBeenCalledWith(
      DispatchTableModel,
      "create",
      "cls-1",
      { id: "cls-1", name: "n" },
      ctx
    );
  });

  it("resolves the target model by @table name from the dispatch model list", async () => {
    const { dispatch } = createDispatch();
    const adapter = createAdapterStub();
    const ctx = createContext();
    dispatch["adapter"] = adapter;
    dispatch["models"] = [DispatchTableModel];
    dispatch["listeningStack"] = makeStack([
      {
        eventName: "dispatch_table_model_create_Org1MSP",
        payload: encode({ id: "tbl-1", result: { id: "tbl-1", name: "n" } }),
      },
    ]);
    mockPassThroughLogCtx();

    await (dispatch as any).handleEvents(ctx);

    expect(adapter.refresh).toHaveBeenCalledWith(
      DispatchTableModel,
      "create",
      "tbl-1",
      { id: "tbl-1", name: "n" },
      ctx
    );
  });

  it("falls back to Adapter.models(FabricFlavour) when resolving by @table name", async () => {
    const { dispatch } = createDispatch();
    const adapter = createAdapterStub();
    const ctx = createContext();
    dispatch["adapter"] = adapter;
    dispatch["models"] = [];
    dispatch["listeningStack"] = makeStack([
      {
        eventName: "dispatch_table_model_update_Org1MSP",
        payload: encode({ id: "tbl-2", result: { id: "tbl-2", name: "u" } }),
      },
    ]);
    mockPassThroughLogCtx();

    expect(Adapter.models(FabricFlavour)).toContain(DispatchTableModel);

    await (dispatch as any).handleEvents(ctx);

    expect(adapter.refresh).toHaveBeenCalledWith(
      DispatchTableModel,
      "update",
      "tbl-2",
      { id: "tbl-2", name: "u" },
      ctx
    );
  });

  it("matches a model in the dispatch model list by class name", async () => {
    const { dispatch } = createDispatch();
    const adapter = createAdapterStub();
    const ctx = createContext();
    dispatch["adapter"] = adapter;
    dispatch["models"] = [InlineDispatchModel];
    dispatch["listeningStack"] = makeStack([
      {
        eventName: "InlineDispatchModel_create_Org1MSP",
        payload: encode({ id: "inline-1" }),
      },
    ]);
    mockAdapterLogCtx(ctx);

    await (dispatch as any).handleEvents(ctx);

    expect(adapter.refresh).toHaveBeenCalledWith(
      InlineDispatchModel,
      "create",
      "inline-1",
      ctx
    );
  });

  it("builds a per-event context with the event operation and resolved model", async () => {
    const { dispatch } = createDispatch();
    const adapter = createAdapterStub();
    const createCtx = createContext();
    const updateCtx = createContext();
    (adapter.context as jest.Mock).mockImplementation(async (_op, _overrides, model) =>
      model === DispatchTableModel ? createCtx : updateCtx
    );
    dispatch["adapter"] = adapter;
    dispatch["models"] = [DispatchTableModel, DispatchSecondModel];
    dispatch["listeningStack"] = makeStack([
      {
        eventName: "dispatch_table_model_create_Org1MSP",
        payload: encode({ id: "ctx-1", result: { id: "ctx-1" } }),
      },
      {
        eventName: "dispatch_second_model_update_Org1MSP",
        payload: encode({ id: "ctx-2", result: { id: "ctx-2" } }),
      },
    ]);
    mockPassThroughLogCtx();

    await (dispatch as any).handleEvents();

    expect(adapter.context).toHaveBeenNthCalledWith(
      1,
      "create",
      { correlationId: "testcc" },
      DispatchTableModel
    );
    expect(adapter.context).toHaveBeenNthCalledWith(
      2,
      "update",
      { correlationId: "testcc" },
      DispatchSecondModel
    );
    expect(adapter.refresh).toHaveBeenNthCalledWith(
      1,
      DispatchTableModel,
      "create",
      "ctx-1",
      { id: "ctx-1" },
      createCtx
    );
    expect(adapter.refresh).toHaveBeenNthCalledWith(
      2,
      DispatchSecondModel,
      "update",
      "ctx-2",
      { id: "ctx-2" },
      updateCtx
    );
  });

  it("processes events sequentially and preserves stream ordering", async () => {
    const { dispatch } = createDispatch();
    const adapter = createAdapterStub();
    const ctx = createContext();
    dispatch["adapter"] = adapter;
    dispatch["models"] = [DispatchTableModel];
    dispatch["listeningStack"] = makeStack([
      {
        eventName: "dispatch_table_model_create_Org1MSP",
        payload: encode({ id: "first" }),
      },
      {
        eventName: "dispatch_table_model_update_Org1MSP",
        payload: encode({ id: "second" }),
      },
    ]);
    mockPassThroughLogCtx();

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const order: string[] = [];
    (adapter.refresh as jest.Mock).mockImplementation(
      async (_model: any, _event: any, id: any) => {
        order.push(`start:${String(id)}`);
        if (id === "first") await gate;
        order.push(`end:${String(id)}`);
      }
    );

    const handling = (dispatch as any).handleEvents();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(order).toEqual(["start:first"]);

    release();
    await handling;

    expect(order).toEqual([
      "start:first",
      "end:first",
      "start:second",
      "end:second",
    ]);
  });

  it("skips unknown events, malformed payloads and per-event errors without killing the stream", async () => {
    const { dispatch, log } = createDispatch();
    const adapter = createAdapterStub();
    const ctx = createContext();
    dispatch["adapter"] = adapter;
    dispatch["models"] = [DispatchTableModel];
    dispatch["listeningStack"] = makeStack([
      {
        eventName: "garbage",
        payload: encode({ id: "unknown-1" }),
      },
      {
        eventName: "dispatch_table_model_create_Org1MSP",
        payload: new TextEncoder().encode("{not valid json"),
      },
      {
        eventName: "dispatch_table_model_create_Org1MSP",
        payload: encode({ id: "boom" }),
      },
      {
        eventName: "dispatch_table_model_create_Org1MSP",
        payload: encode({ id: "ok", result: { id: "ok" } }),
      },
    ]);
    mockPassThroughLogCtx();
    (adapter.refresh as jest.Mock).mockImplementation(
      async (_model: any, _event: any, id: any) => {
        if (id === "boom") throw new Error("refresh exploded");
      }
    );

    await (dispatch as any).handleEvents();

    expect(adapter.refresh).toHaveBeenCalledTimes(2);
    expect(adapter.refresh).toHaveBeenNthCalledWith(
      1,
      DispatchTableModel,
      "create",
      "boom",
      ctx
    );
    expect(adapter.refresh).toHaveBeenNthCalledWith(
      2,
      DispatchTableModel,
      "create",
      "ok",
      { id: "ok" },
      ctx
    );
    expect(log.error).toHaveBeenCalled();
  });

  it("re-subscribes through the observed adapter after observers leave and return", async () => {
    const adapter = new FabricClientAdapter(
      {
        cryptoPath: "/tmp",
        keyCertOrDirectoryPath: "key",
        certCertOrDirectoryPath: "cert",
        tlsCert: "tls",
        peerEndpoint: "localhost:7051",
        peerHostAlias: "localhost",
        chaincodeName: "testcc",
        mspId: "Org1MSP",
        channel: "mychannel",
        evaluateTimeout: 5,
        endorseTimeout: 15,
        submitTimeout: 5,
        commitTimeout: 60,
      } as PeerConfig,
      `adapter-lifecycle-${Math.random().toString(36).slice(2)}`
    );
    jest.spyOn(adapter, "getClient").mockReturnValue({
      close: jest.fn(),
    } as unknown as Client);

    const getChaincodeEventsMock = jest
      .fn()
      .mockImplementation(async () => makeStack([]));
    const gatewayClose = jest.fn();
    jest.spyOn(FabricClientAdapter, "getGateway").mockImplementation(
      async () =>
        ({
          getNetwork: () => ({
            getChaincodeEvents: getChaincodeEventsMock,
          }),
          close: gatewayClose,
        }) as any
    );

    const waitFor = async (predicate: () => boolean) => {
      for (let i = 0; i < 80; i++) {
        if (predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error("Timed out waiting for dispatch lifecycle state");
    };

    const observerOne = { refresh: jest.fn().mockResolvedValue(undefined) };
    const unobserve = adapter.observe(observerOne as any);
    await waitFor(
      () =>
        (adapter as any).dispatch?.initialized === true &&
        getChaincodeEventsMock.mock.calls.length === 1
    );
    expect(gatewayClose).not.toHaveBeenCalled();

    unobserve();
    await waitFor(() => gatewayClose.mock.calls.length === 1);
    const firstDispatch = (adapter as any).dispatch;
    expect(firstDispatch.initialized).toBe(false);

    const observerTwo = { refresh: jest.fn().mockResolvedValue(undefined) };
    adapter.observe(observerTwo as any);
    await waitFor(
      () =>
        (adapter as any).dispatch?.initialized === true &&
        getChaincodeEventsMock.mock.calls.length === 2
    );

    expect(firstDispatch).toBe((adapter as any).dispatch);
    expect((adapter as any).dispatch.listeningStack).toBeDefined();

    await (adapter as any).dispatch.close();
  });

});
