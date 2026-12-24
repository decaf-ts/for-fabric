import { it } from "@decaf-ts/for-testing";
import "reflect-metadata";
import "../../src/shared/overrides";

import { Adapter, BaseModel, column, Context, pk, table } from "@decaf-ts/core";
import { uses } from "@decaf-ts/decoration";
import { model, ModelArg } from "@decaf-ts/decorator-validation";
import { BulkCrudOperationKeys, OperationKeys } from "@decaf-ts/db-decorators";
import type { Client } from "@grpc/grpc-js";
import { FabricClientAdapter } from "../../src/client/FabricClientAdapter";
import { FabricClientDispatch } from "../../src/client/FabricClientDispatch";
import { FabricFlavour } from "../../src/shared/constants";
import { privateData, sharedData } from "../../src/shared/decorators";

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

@uses(FabricFlavour)
@table("dispatch_public_model")
@model()
class DispatchPublicModel extends BaseModel {
  @pk()
  id!: string;

  @column()
  title?: string;

  constructor(arg?: ModelArg<DispatchPublicModel>) {
    super(arg);
  }
}

@uses(FabricFlavour)
@table("dispatch_seg_partial")
@model()
class DispatchPartialSegregated extends BaseModel {
  @pk()
  id!: string;

  @column()
  title?: string;

  @column()
  @privateData("dispatch-private-col")
  privateNote?: string;

  @column()
  @sharedData("dispatch-shared-col")
  sharedNote?: string;

  constructor(arg?: ModelArg<DispatchPartialSegregated>) {
    super(arg);
  }
}

// ---------------------------------------------------------------------------
// Helpers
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

const createDispatch = () => {
  const client = { close: jest.fn() } as unknown as Client;
  const dispatch = new FabricClientDispatch(client);
  Object.defineProperty(dispatch, "log", {
    value: makeLogger(),
    configurable: true,
  });
  return dispatch;
};

const createAdapterStub = (ctx: Context) => {
  const stub = {
    refresh: jest.fn().mockResolvedValue(undefined),
    context: jest.fn().mockResolvedValue(ctx),
    read: jest.fn(),
    readAll: jest.fn(),
    config: {
      chaincodeName: "testcc",
      channel: "testchannel",
      mspId: "Org1MSP",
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
  return stub;
};

/** Pass result/context args through exactly as FabricClientDispatch supplied them. */
const mockStaticLogCtx = (ctx: Context) => {
  jest.spyOn(Adapter, "logCtx").mockImplementation((...mockArgs: any[]) => {
    const userArgs = mockArgs.slice(3);
    return {
      log: makeLogger(),
      ctx,
      ctxArgs: userArgs,
      for: jest.fn().mockReturnThis(),
    } as any;
  });
};

const encode = (value: any) => new TextEncoder().encode(JSON.stringify(value));

const makeStack = (events: any[]) => ({
  [Symbol.asyncIterator]: async function* () {
    for (const event of events) yield event;
  },
  close: jest.fn().mockResolvedValue(undefined),
});

async function dispatchEvents(
  events: any[],
  options: {
    ctx?: Context;
    models?: any[];
  } = {}
) {
  const ctx = options.ctx ?? makeContext();
  const dispatch = createDispatch();
  const adapter = createAdapterStub(ctx);
  dispatch["adapter"] = adapter;
  dispatch["models"] = options.models ?? [
    DispatchPublicModel,
    DispatchPartialSegregated,
  ];
  dispatch["listeningStack"] = makeStack(events);
  mockStaticLogCtx(ctx);
  await (dispatch as any).handleEvents();
  return { dispatch, adapter, ctx };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("FabricClientDispatch — native event hydration and fallback", () => {
  afterEach(() => jest.restoreAllMocks());

  it("hydrates a partially segregated private model on create via adapter.read", async () => {
    const hydrated = { id: "p-1", title: "public", privateNote: "secret" };
    const ctx = makeContext();
    const dispatch = createDispatch();
    const adapter = createAdapterStub(ctx);
    (adapter.read as jest.Mock).mockResolvedValue(hydrated);
    dispatch["adapter"] = adapter;
    dispatch["models"] = [DispatchPartialSegregated];
    dispatch["listeningStack"] = makeStack([
      {
        eventName: "dispatch_seg_partial_create_Org1MSP",
        payload: encode({
          id: "p-1",
          result: { id: "p-1", title: "public" },
        }),
      },
    ]);
    mockStaticLogCtx(ctx);

    await (dispatch as any).handleEvents();

    expect(adapter.context).toHaveBeenCalledWith(
      OperationKeys.CREATE,
      { correlationId: "testcc" },
      DispatchPartialSegregated
    );
    expect(adapter.read).toHaveBeenCalledWith(
      DispatchPartialSegregated,
      "p-1",
      ctx
    );
    expect(adapter.refresh).toHaveBeenCalledWith(
      DispatchPartialSegregated,
      OperationKeys.CREATE,
      "p-1",
      hydrated,
      ctx
    );
  });

  it("hydrates a partially segregated shared model on update via adapter.read", async () => {
    const hydrated = { id: "s-1", title: "public", sharedNote: "shared" };
    const ctx = makeContext();
    const dispatch = createDispatch();
    const adapter = createAdapterStub(ctx);
    (adapter.read as jest.Mock).mockResolvedValue(hydrated);
    dispatch["adapter"] = adapter;
    dispatch["models"] = [DispatchPartialSegregated];
    dispatch["listeningStack"] = makeStack([
      {
        eventName: "dispatch_seg_partial_update_Org1MSP",
        payload: encode({
          id: "s-1",
          result: { id: "s-1", title: "public" },
        }),
      },
    ]);
    mockStaticLogCtx(ctx);

    await (dispatch as any).handleEvents();

    expect(adapter.context).toHaveBeenCalledWith(
      OperationKeys.UPDATE,
      { correlationId: "testcc" },
      DispatchPartialSegregated
    );
    expect(adapter.read).toHaveBeenCalledWith(
      DispatchPartialSegregated,
      "s-1",
      ctx
    );
    expect(adapter.refresh).toHaveBeenCalledWith(
      DispatchPartialSegregated,
      OperationKeys.UPDATE,
      "s-1",
      hydrated,
      ctx
    );
  });

  it("hydrates bulk createAll events via adapter.readAll", async () => {
    const hydrated = [
      { id: "b-1", title: "first", privateNote: "secret-1" },
      { id: "b-2", title: "second", privateNote: "secret-2" },
    ];
    const ctx = makeContext();
    const dispatch = createDispatch();
    const adapter = createAdapterStub(ctx);
    (adapter.readAll as jest.Mock).mockResolvedValue(hydrated);
    dispatch["adapter"] = adapter;
    dispatch["models"] = [DispatchPartialSegregated];
    dispatch["listeningStack"] = makeStack([
      {
        eventName: "dispatch_seg_partial_createAll_Org1MSP",
        payload: encode({
          id: ["b-1", "b-2"],
          result: [
            { id: "b-1", title: "first" },
            { id: "b-2", title: "second" },
          ],
        }),
      },
    ]);
    mockStaticLogCtx(ctx);

    await (dispatch as any).handleEvents();

    expect(adapter.context).toHaveBeenCalledWith(
      BulkCrudOperationKeys.CREATE_ALL,
      { correlationId: "testcc" },
      DispatchPartialSegregated
    );
    expect(adapter.read).not.toHaveBeenCalled();
    expect(adapter.readAll).toHaveBeenCalledWith(
      DispatchPartialSegregated,
      ["b-1", "b-2"],
      ctx
    );
    expect(adapter.refresh).toHaveBeenCalledWith(
      DispatchPartialSegregated,
      BulkCrudOperationKeys.CREATE_ALL,
      ["b-1", "b-2"],
      hydrated,
      ctx
    );
  });

  it("hydrates bulk updateAll events via adapter.readAll", async () => {
    const hydrated = [
      { id: "u-1", title: "updated-1", sharedNote: "shared-1" },
      { id: "u-2", title: "updated-2", sharedNote: "shared-2" },
    ];
    const ctx = makeContext();
    const dispatch = createDispatch();
    const adapter = createAdapterStub(ctx);
    (adapter.readAll as jest.Mock).mockResolvedValue(hydrated);
    dispatch["adapter"] = adapter;
    dispatch["models"] = [DispatchPartialSegregated];
    dispatch["listeningStack"] = makeStack([
      {
        eventName: "dispatch_seg_partial_updateAll_Org1MSP",
        payload: encode({
          id: ["u-1", "u-2"],
          result: [
            { id: "u-1", title: "updated-1" },
            { id: "u-2", title: "updated-2" },
          ],
        }),
      },
    ]);
    mockStaticLogCtx(ctx);

    await (dispatch as any).handleEvents();

    expect(adapter.context).toHaveBeenCalledWith(
      BulkCrudOperationKeys.UPDATE_ALL,
      { correlationId: "testcc" },
      DispatchPartialSegregated
    );
    expect(adapter.read).not.toHaveBeenCalled();
    expect(adapter.readAll).toHaveBeenCalledWith(
      DispatchPartialSegregated,
      ["u-1", "u-2"],
      ctx
    );
    expect(adapter.refresh).toHaveBeenCalledWith(
      DispatchPartialSegregated,
      BulkCrudOperationKeys.UPDATE_ALL,
      ["u-1", "u-2"],
      hydrated,
      ctx
    );
  });

  it("does not hydrate delete events", async () => {
    const ctx = makeContext();
    const dispatch = createDispatch();
    const adapter = createAdapterStub(ctx);
    (adapter.read as jest.Mock).mockRejectedValue(new Error("must not read"));
    dispatch["adapter"] = adapter;
    dispatch["models"] = [DispatchPartialSegregated];
    dispatch["listeningStack"] = makeStack([
      {
        eventName: "dispatch_seg_partial_delete_Org1MSP",
        payload: encode({
          id: "d-1",
          result: { id: "d-1", title: "deleted" },
        }),
      },
    ]);
    mockStaticLogCtx(ctx);

    await (dispatch as any).handleEvents();

    expect(adapter.read).not.toHaveBeenCalled();
    expect(adapter.readAll).not.toHaveBeenCalled();
    expect(adapter.refresh).toHaveBeenCalledWith(
      DispatchPartialSegregated,
      OperationKeys.DELETE,
      "d-1",
      { id: "d-1", title: "deleted" },
      ctx
    );
  });

  it("does not hydrate bulk deleteAll events", async () => {
    const ctx = makeContext();
    const dispatch = createDispatch();
    const adapter = createAdapterStub(ctx);
    (adapter.readAll as jest.Mock).mockRejectedValue(new Error("must not read"));
    dispatch["adapter"] = adapter;
    dispatch["models"] = [DispatchPartialSegregated];
    dispatch["listeningStack"] = makeStack([
      {
        eventName: "dispatch_seg_partial_deleteAll_Org1MSP",
        payload: encode({
          id: ["da-1", "da-2"],
          result: [
            { id: "da-1", title: "deleted-1" },
            { id: "da-2", title: "deleted-2" },
          ],
        }),
      },
    ]);
    mockStaticLogCtx(ctx);

    await (dispatch as any).handleEvents();

    expect(adapter.read).not.toHaveBeenCalled();
    expect(adapter.readAll).not.toHaveBeenCalled();
    expect(adapter.refresh).toHaveBeenCalledWith(
      DispatchPartialSegregated,
      BulkCrudOperationKeys.DELETE_ALL,
      ["da-1", "da-2"],
      [
        { id: "da-1", title: "deleted-1" },
        { id: "da-2", title: "deleted-2" },
      ],
      ctx
    );
  });

  it("falls back to the public event projection when read rejects and keeps the stream alive", async () => {
    const ctx = makeContext();
    const dispatch = createDispatch();
    const adapter = createAdapterStub(ctx);
    (adapter.read as jest.Mock)
      .mockRejectedValueOnce(new Error("NotFoundError: unauthorized"))
      .mockResolvedValueOnce({ id: "p-2", title: "second", privateNote: "ok" });
    dispatch["adapter"] = adapter;
    dispatch["models"] = [DispatchPartialSegregated];
    dispatch["listeningStack"] = makeStack([
      {
        eventName: "dispatch_seg_partial_create_Org1MSP",
        payload: encode({
          id: "p-1",
          result: { id: "p-1", title: "public-only" },
        }),
      },
      {
        eventName: "dispatch_seg_partial_create_Org1MSP",
        payload: encode({
          id: "p-2",
          result: { id: "p-2", title: "second" },
        }),
      },
    ]);
    mockStaticLogCtx(ctx);

    await (dispatch as any).handleEvents();

    expect(adapter.read).toHaveBeenCalledTimes(2);
    expect(adapter.refresh).toHaveBeenNthCalledWith(
      1,
      DispatchPartialSegregated,
      OperationKeys.CREATE,
      "p-1",
      { id: "p-1", title: "public-only" },
      ctx
    );
    expect(adapter.refresh).toHaveBeenNthCalledWith(
      2,
      DispatchPartialSegregated,
      OperationKeys.CREATE,
      "p-2",
      { id: "p-2", title: "second", privateNote: "ok" },
      ctx
    );
  });

  it("falls back to the public projection array when readAll rejects", async () => {
    const ctx = makeContext();
    const dispatch = createDispatch();
    const adapter = createAdapterStub(ctx);
    (adapter.readAll as jest.Mock).mockRejectedValue(
      new Error("NotFoundError: unauthorized")
    );
    dispatch["adapter"] = adapter;
    dispatch["models"] = [DispatchPartialSegregated];
    dispatch["listeningStack"] = makeStack([
      {
        eventName: "dispatch_seg_partial_createAll_Org1MSP",
        payload: encode({
          id: ["f-1", "f-2"],
          result: [
            { id: "f-1", title: "public-1" },
            { id: "f-2", title: "public-2" },
          ],
        }),
      },
    ]);
    mockStaticLogCtx(ctx);

    await (dispatch as any).handleEvents();

    expect(adapter.readAll).toHaveBeenCalledWith(
      DispatchPartialSegregated,
      ["f-1", "f-2"],
      ctx
    );
    expect(adapter.refresh).toHaveBeenCalledWith(
      DispatchPartialSegregated,
      BulkCrudOperationKeys.CREATE_ALL,
      ["f-1", "f-2"],
      [
        { id: "f-1", title: "public-1" },
        { id: "f-2", title: "public-2" },
      ],
      ctx
    );
  });

  it("does not hydrate public models and forwards the event result", async () => {
    const ctx = makeContext();
    const dispatch = createDispatch();
    const adapter = createAdapterStub(ctx);
    dispatch["adapter"] = adapter;
    dispatch["models"] = [DispatchPublicModel];
    dispatch["listeningStack"] = makeStack([
      {
        eventName: "dispatch_public_model_create_Org1MSP",
        payload: encode({
          id: "pub-1",
          result: { id: "pub-1", title: "public" },
        }),
      },
    ]);
    mockStaticLogCtx(ctx);

    await (dispatch as any).handleEvents();

    expect(adapter.read).not.toHaveBeenCalled();
    expect(adapter.readAll).not.toHaveBeenCalled();
    expect(adapter.refresh).toHaveBeenCalledWith(
      DispatchPublicModel,
      OperationKeys.CREATE,
      "pub-1",
      { id: "pub-1", title: "public" },
      ctx
    );
  });

  it("passes only the context when the event has no result payload", async () => {
    const { adapter, ctx } = await dispatchEvents([
      {
        eventName: "dispatch_public_model_delete_Org1MSP",
        payload: encode({ id: "pub-2" }),
      },
    ]);

    expect(adapter.refresh).toHaveBeenCalledWith(
      DispatchPublicModel,
      OperationKeys.DELETE,
      "pub-2",
      ctx
    );
  });
});
