import { it } from "@decaf-ts/for-testing";
import "reflect-metadata";

import { BaseModel, PagingError, pk, Repository, table } from "@decaf-ts/core";
import { model, ModelArg } from "@decaf-ts/decorator-validation";
import { FabricContractPaginator } from "../../src/contracts/FabricContractPaginator";
import { FabricContractContext } from "../../src/contracts/ContractContext";

@table("contract_paginator_doc")
@model()
class ContractPaginatorDoc extends BaseModel {
  @pk()
  id!: string;

  constructor(arg?: ModelArg<ContractPaginatorDoc>) {
    super(arg);
  }
}

const logger = {
  for: jest.fn().mockReturnThis(),
  clear: jest.fn().mockReturnThis(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
  verbose: jest.fn(),
  silly: jest.fn(),
} as any;

const makeContext = () => {
  const ctx = new FabricContractContext();
  ctx.accumulate({
    logger,
    identity: { getMSPID: () => "Org1MSP", getID: () => "paginator-test-id" },
    stub: {
      getDateTimestamp: () => new Date(),
      getTxID: () => "paginator-test-tx",
      getChannelId: () => "paginator-test-channel",
    },
  } as any);
  Object.defineProperty(ctx, "logger", {
    get: () => logger,
    configurable: true,
  });
  return ctx;
};

const makeAdapter = () => {
  const adapter: any = {
    alias: "contract-paginator-test-adapter",
    logCtx: jest.fn((args: any[]) => {
      const arr = args.filter((arg) => typeof arg !== "undefined");
      const context = arr.find(
        (arg) => arg instanceof FabricContractContext
      );
      const ctx = context || makeContext();
      const rest = arr.filter((arg) => arg !== context);
      const response: any = { log: logger, ctx, ctxArgs: [...rest, ctx] };
      response.for = () => response;
      return response;
    }),
  };
  return adapter;
};

const preparedQuery = {
  method: "findByOrderByInventedName",
  args: [],
  params: { direction: "asc" },
} as any;

const makeResults = (prefix: string) =>
  [1, 2, 3].map((n) => ({ id: `${prefix}-${n}` }));

const ids = (rows: any[]) => rows.map((row) => row.id);

describe("FabricContractPaginator previous() bookmark handling", () => {
  let statement: jest.Mock;

  beforeEach(() => {
    statement = jest.fn(async (_method: string, params: any) => {
      if (params.offset === 1) {
        if (params.bookmark !== undefined) {
          return {
            data: [{ id: "stale-bookmark-result" }],
            current: 1,
            total: 3,
            count: 9,
            bookmark: "stale-page-bookmark",
          };
        }
        return {
          data: makeResults("page1"),
          current: 1,
          total: 3,
          count: 9,
          bookmark: "bookmark-page-1",
        };
      }
      if (params.offset === 2) {
        if (params.bookmark !== "bookmark-page-1") {
          return {
            data: [{ id: "unexpected-bookmark-result" }],
            current: 2,
            total: 3,
            count: 9,
            bookmark: "unexpected-bookmark",
          };
        }
        return {
          data: makeResults("page2"),
          current: 2,
          total: 3,
          count: 9,
          bookmark: "bookmark-page-2",
        };
      }
      if (params.offset === 3) {
        if (params.bookmark !== "bookmark-page-2") {
          return {
            data: [{ id: "unexpected-bookmark-result" }],
            current: 3,
            total: 3,
            count: 9,
            bookmark: undefined,
          };
        }
        return {
          data: makeResults("page3"),
          current: 3,
          total: 3,
          count: 9,
          bookmark: undefined,
        };
      }
      throw new Error(`Unexpected pagination request: ${JSON.stringify(params)}`);
    });
    jest
      .spyOn(Repository, "forModel")
      .mockReturnValue({ statement } as any);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const makePaginator = () =>
    new FabricContractPaginator(
      makeAdapter(),
      preparedQuery,
      3,
      ContractPaginatorDoc
    );

  it("previous() from page 2 returns the full page 1 without a stale bookmark", async () => {
    const paginator = makePaginator();

    const page1 = await paginator.page(1);
    expect(ids(page1)).toEqual(["page1-1", "page1-2", "page1-3"]);

    const page2 = await paginator.page(2, "bookmark-page-1");
    expect(ids(page2)).toEqual(["page2-1", "page2-2", "page2-3"]);
    expect(paginator.current).toBe(2);

    const back = await paginator.previous();
    expect(ids(back)).toEqual(["page1-1", "page1-2", "page1-3"]);
    expect(paginator.current).toBe(1);

    const offsetOneCalls = statement.mock.calls.filter(
      (call) => call[1]?.offset === 1
    );
    expect(offsetOneCalls).toHaveLength(2);
    expect(offsetOneCalls[1][1].bookmark).toBeUndefined();
  });

  it("previous() from page 3 uses the cached bookmark for page 2", async () => {
    const paginator = makePaginator();

    await paginator.page(1);
    await paginator.page(2, "bookmark-page-1");
    const page3 = await paginator.page(3, "bookmark-page-2");
    expect(ids(page3)).toEqual(["page3-1", "page3-2", "page3-3"]);
    expect(paginator.current).toBe(3);

    const back = await paginator.previous();
    expect(ids(back)).toEqual(["page2-1", "page2-2", "page2-3"]);
    expect(paginator.current).toBe(2);

    const offsetTwoCalls = statement.mock.calls.filter(
      (call) => call[1]?.offset === 2
    );
    expect(offsetTwoCalls).toHaveLength(2);
    expect(offsetTwoCalls[1][1].bookmark).toBe("bookmark-page-1");
  });

  it("previous() throws PagingError when an earlier page was never visited forward", async () => {
    const paginator = makePaginator();
    paginator.apply({
      data: [],
      current: 3,
      total: 3,
      count: 9,
      bookmark: "bookmark-page-3",
    });

    await expect(paginator.previous()).rejects.toThrow(PagingError);
    expect(statement).not.toHaveBeenCalled();
  });
});
