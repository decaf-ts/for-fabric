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
import { FabricContractContext } from "../../src/contracts/ContractContext";
import { FabricContractRepositoryObservableHandler } from "../../src/contracts/FabricContractRepositoryObservableHandler";
import { FabricFlavour } from "../../src/shared/constants";
import {
  NamespaceCollection,
  privateData,
  sharedData,
} from "../../src/shared/decorators";

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

@uses(FabricFlavour)
@table("pipeline_private_doc")
@model()
class PipelinePrivateDoc extends BaseModel {
  @pk()
  id!: string;

  @column()
  title?: string;

  @column()
  @privateData("pipeline-private-col")
  privateNote?: string;

  constructor(arg?: ModelArg<PipelinePrivateDoc>) {
    super(arg);
  }
}

@uses(FabricFlavour)
@table("pipeline_shared_doc")
@model()
class PipelineSharedDoc extends BaseModel {
  @pk()
  id!: string;

  @column()
  name?: string;

  @column()
  @sharedData("pipeline-shared-col")
  sharedNote?: string;

  constructor(arg?: ModelArg<PipelineSharedDoc>) {
    super(arg);
  }
}

@uses(FabricFlavour)
@sharedData(NamespaceCollection("pipeline-namespace"))
@table("pipeline_full_shared")
@model()
class PipelineFullShared extends BaseModel {
  @pk()
  id!: string;

  @column()
  name?: string;

  constructor(arg?: ModelArg<PipelineFullShared>) {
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

const encode = (value: any) => new TextEncoder().encode(JSON.stringify(value));

const mockPassthroughLogCtx = () => {
  jest.spyOn(Adapter, "logCtx").mockImplementation((...mockArgs: any[]) => {
    const userArgs = mockArgs.slice(3);
    const context = userArgs[userArgs.length - 1];
    return {
      log: makeLogger(),
      ctx: context,
      ctxArgs: userArgs,
      for: jest.fn().mockReturnThis(),
    } as any;
  });
};

function contractEvent(options: {
  model: any;
  event: string;
  id: any;
  payload: any;
  owner?: string;
}) {
  const handler = new FabricContractRepositoryObservableHandler();
  const setEvent = jest.fn();
  const ctx = new FabricContractContext();
  ctx.accumulate({
    stub: { setEvent },
    logger: makeLogger(),
    observeFullResult: true,
  } as any);

  return handler
    .updateObservers(
      options.model,
      options.event,
      options.id,
      options.owner ?? "OrgbMSP",
      options.payload,
      ctx
    )
    .then(() => {
      expect(setEvent).toHaveBeenCalledTimes(1);
      const [eventName, rawBuffer] = setEvent.mock.calls[0];
      const raw = rawBuffer.toString("utf8");
      return { eventName, raw, payload: JSON.parse(raw), buffer: rawBuffer };
    });
}

function createDispatchAdapter(
  ctx: Context,
  overrides: Record<string, jest.Mock> = {}
) {
  const adapter = {
    refresh: jest.fn().mockResolvedValue(undefined),
    context: jest.fn().mockResolvedValue(ctx),
    read: jest.fn(),
    readAll: jest.fn(),
    config: {
      chaincodeName: "testcc",
      channel: "testchannel",
      mspId: "OrgbMSP",
    },
    alias: "pipeline-stub-adapter",
    logCtx: jest.fn(),
    ...overrides,
  } as unknown as FabricClientAdapter;
  return adapter;
}

function createDispatch(adapter: FabricClientAdapter, models: any[]) {
  const dispatch = new FabricClientDispatch({
    close: jest.fn(),
  } as unknown as Client);
  Object.defineProperty(dispatch, "log", {
    value: makeLogger(),
    configurable: true,
  });
  dispatch["adapter"] = adapter;
  dispatch["models"] = models;
  return dispatch;
}

function makeStack(events: Array<{ eventName: string; payload: Uint8Array }>) {
  return {
    [Symbol.asyncIterator]: async function* () {
      for (const event of events) yield event;
    },
    close: jest.fn().mockResolvedValue(undefined),
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Fabric native events pipeline — contract projection to client hydration", () => {
  afterEach(() => jest.restoreAllMocks());

  it("emits a public-only payload for partial private models and an authorized client hydrates it", async () => {
    mockPassthroughLogCtx();

    const event = await contractEvent({
      model: PipelinePrivateDoc,
      event: OperationKeys.CREATE,
      id: "p-1",
      payload: new PipelinePrivateDoc({
        id: "p-1",
        title: "Public Title",
        privateNote: "top-secret-private",
      }),
    });

    expect(event.eventName).toBe("pipeline_private_doc_create_OrgbMSP");
    expect(event.raw).not.toContain("top-secret-private");
    expect(event.raw).not.toContain('"privateNote"');
    expect(event.payload.result).toEqual(
      expect.objectContaining({ id: "p-1", title: "Public Title" })
    );
    expect(event.payload.result).not.toHaveProperty("privateNote");

    const ctx = new Context();
    ctx.accumulate({ logger: makeLogger() } as any);
    const hydrated = {
      id: "p-1",
      title: "Public Title",
      privateNote: "top-secret-private",
    };
    const adapter = createDispatchAdapter(ctx, {
      read: jest.fn().mockResolvedValue(hydrated),
    });
    const dispatch = createDispatch(adapter, [PipelinePrivateDoc]);
    dispatch["listeningStack"] = makeStack([
      { eventName: event.eventName, payload: event.buffer },
    ]);

    await (dispatch as any).handleEvents();

    expect(adapter.read).toHaveBeenCalledWith(PipelinePrivateDoc, "p-1", ctx);
    expect(adapter.refresh).toHaveBeenCalledWith(
      PipelinePrivateDoc,
      OperationKeys.CREATE,
      "p-1",
      hydrated,
      ctx
    );
  });

  it("never exposes private or shared values to an unauthorized observing client", async () => {
    mockPassthroughLogCtx();

    const privateEvent = await contractEvent({
      model: PipelinePrivateDoc,
      event: OperationKeys.UPDATE,
      id: "p-2",
      payload: new PipelinePrivateDoc({
        id: "p-2",
        title: "Private Doc",
        privateNote: "unauthorized-private-value",
      }),
    });
    const sharedEvent = await contractEvent({
      model: PipelineSharedDoc,
      event: OperationKeys.UPDATE,
      id: "s-1",
      payload: new PipelineSharedDoc({
        id: "s-1",
        name: "Shared Doc",
        sharedNote: "unauthorized-shared-value",
      }),
    });

    expect(privateEvent.raw).not.toContain("unauthorized-private-value");
    expect(privateEvent.raw).not.toContain('"privateNote"');
    expect(sharedEvent.raw).not.toContain("unauthorized-shared-value");
    expect(sharedEvent.raw).not.toContain('"sharedNote"');

    const ctx = new Context();
    ctx.accumulate({ logger: makeLogger() } as any);
    const unauthorized = new Error("NotFoundError: unauthorized private access");
    const adapter = createDispatchAdapter(ctx, {
      read: jest.fn().mockRejectedValue(unauthorized),
    });
    const dispatch = createDispatch(adapter, [
      PipelinePrivateDoc,
      PipelineSharedDoc,
    ]);
    dispatch["listeningStack"] = makeStack([
      { eventName: privateEvent.eventName, payload: privateEvent.buffer },
      { eventName: sharedEvent.eventName, payload: sharedEvent.buffer },
    ]);

    await (dispatch as any).handleEvents();

    expect(adapter.refresh).toHaveBeenCalledTimes(2);
    expect(adapter.refresh).toHaveBeenNthCalledWith(
      1,
      PipelinePrivateDoc,
      OperationKeys.UPDATE,
      "p-2",
      { id: "p-2", title: "Private Doc" },
      ctx
    );
    expect(adapter.refresh).toHaveBeenNthCalledWith(
      2,
      PipelineSharedDoc,
      OperationKeys.UPDATE,
      "s-1",
      { id: "s-1", name: "Shared Doc" },
      ctx
    );
    const observed = JSON.stringify(
      (adapter.refresh as jest.Mock).mock.calls
    );
    expect(observed).not.toContain("unauthorized-private-value");
    expect(observed).not.toContain("unauthorized-shared-value");
    expect(observed).not.toContain("privateNote");
    expect(observed).not.toContain("sharedNote");
  });

  it("emits only the pk for fully segregated models and skips hydration on delete", async () => {
    mockPassthroughLogCtx();

    const createEvent = await contractEvent({
      model: PipelineFullShared,
      event: OperationKeys.CREATE,
      id: "f-1",
      payload: new PipelineFullShared({
        id: "f-1",
        name: "fully-private-shared",
      }),
    });
    const deleteEvent = await contractEvent({
      model: PipelineFullShared,
      event: OperationKeys.DELETE,
      id: "f-1",
      payload: { id: "f-1" },
    });

    expect(createEvent.eventName).toBe("pipeline_full_shared_create_OrgbMSP");
    expect(createEvent.payload.result).toEqual({ id: "f-1" });
    expect(createEvent.raw).not.toContain("fully-private-shared");
    expect(createEvent.raw).not.toContain('"name"');
    expect(deleteEvent.payload.result).toEqual({ id: "f-1" });

    const ctx = new Context();
    ctx.accumulate({ logger: makeLogger() } as any);
    const hydrated = { id: "f-1", name: "fully-private-shared" };
    const adapter = createDispatchAdapter(ctx, {
      read: jest.fn().mockResolvedValue(hydrated),
    });
    const dispatch = createDispatch(adapter, [PipelineFullShared]);
    dispatch["listeningStack"] = makeStack([
      { eventName: createEvent.eventName, payload: createEvent.buffer },
      { eventName: deleteEvent.eventName, payload: deleteEvent.buffer },
    ]);

    await (dispatch as any).handleEvents();

    expect(adapter.read).toHaveBeenCalledTimes(1);
    expect(adapter.read).toHaveBeenCalledWith(PipelineFullShared, "f-1", ctx);
    expect(adapter.refresh).toHaveBeenNthCalledWith(
      1,
      PipelineFullShared,
      OperationKeys.CREATE,
      "f-1",
      hydrated,
      ctx
    );
    expect(adapter.refresh).toHaveBeenNthCalledWith(
      2,
      PipelineFullShared,
      OperationKeys.DELETE,
      "f-1",
      { id: "f-1" },
      ctx
    );
  });

  it("projects bulk payloads without secrets and hydrates authorized entries via readAll", async () => {
    mockPassthroughLogCtx();

    const event = await contractEvent({
      model: PipelinePrivateDoc,
      event: BulkCrudOperationKeys.CREATE_ALL,
      id: ["b-1", "b-2"],
      payload: [
        new PipelinePrivateDoc({
          id: "b-1",
          title: "Bulk One",
          privateNote: "bulk-private-one",
        }),
        new PipelinePrivateDoc({
          id: "b-2",
          title: "Bulk Two",
          privateNote: "bulk-private-two",
        }),
      ],
    });

    expect(event.eventName).toBe(
      "pipeline_private_doc_createAll_OrgbMSP"
    );
    expect(event.payload.id).toEqual(["b-1", "b-2"]);
    expect(event.payload.result).toEqual([
      expect.objectContaining({ id: "b-1", title: "Bulk One" }),
      expect.objectContaining({ id: "b-2", title: "Bulk Two" }),
    ]);
    expect(event.raw).not.toContain("bulk-private-one");
    expect(event.raw).not.toContain("bulk-private-two");
    expect(event.raw).not.toContain('"privateNote"');

    const ctx = new Context();
    ctx.accumulate({ logger: makeLogger() } as any);
    const hydrated = [
      { id: "b-1", title: "Bulk One", privateNote: "bulk-private-one" },
      { id: "b-2", title: "Bulk Two", privateNote: "bulk-private-two" },
    ];
    const adapter = createDispatchAdapter(ctx, {
      readAll: jest.fn().mockResolvedValue(hydrated),
    });
    const dispatch = createDispatch(adapter, [PipelinePrivateDoc]);
    dispatch["listeningStack"] = makeStack([
      { eventName: event.eventName, payload: event.buffer },
    ]);

    await (dispatch as any).handleEvents();

    expect(adapter.readAll).toHaveBeenCalledWith(
      PipelinePrivateDoc,
      ["b-1", "b-2"],
      ctx
    );
    expect(adapter.refresh).toHaveBeenCalledWith(
      PipelinePrivateDoc,
      BulkCrudOperationKeys.CREATE_ALL,
      ["b-1", "b-2"],
      hydrated,
      ctx
    );
  });
});
