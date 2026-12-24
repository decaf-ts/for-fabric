import { it } from "@decaf-ts/for-testing";
import "reflect-metadata";
import "../../src/shared/overrides";

import { Model } from "@decaf-ts/decorator-validation";
import { getMockCtx } from "./ContextMock";
import { TestPublicModelContract } from "../assets/contract/serialized-contract-public-model/TestPublicModelContract";
import { TestPublicModel } from "../assets/contract/serialized-contract-public-model/TestPublicModel";
import { SegregatedPrivateDocumentContract } from "../../src/contract/SegregatedPrivateDocumentContract";
import { SegregatedPrivateDocument } from "../../src/contract/models/SegregatedDocument";

jest.setTimeout(20000);

async function waitForDispatch(contract: any) {
  const repo = contract.repo;
  const adapter = repo.adapter;
  for (let i = 0; i < 120; i++) {
    if (adapter.dispatch && adapter.dispatch.adapter === adapter) {
      return { repo, adapter };
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("Timed out waiting for FabricContractDispatch initialization");
}

describe("FabricContractAdapter observable pipeline", () => {
  describe("public model contract", () => {
    let ctx: ReturnType<typeof getMockCtx>;
    let stub: ReturnType<typeof getMockCtx>["stub"];
    let contract: TestPublicModelContract;
    let repo: any;
    let adapter: any;

    beforeAll(async () => {
      ctx = getMockCtx();
      stub = ctx.stub;
      contract = new TestPublicModelContract();
      ({ repo, adapter } = await waitForDispatch(contract));
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it("activates the contract dispatch observer and emits a native create event", async () => {
      expect(repo.observerHandler.count()).toBeGreaterThanOrEqual(1);
      expect(adapter.dispatch).toBeDefined();
      expect(adapter.dispatch.adapter).toBe(adapter);

      const setEventSpy = jest.spyOn(stub as any, "setEvent");
      const model = new TestPublicModel({
        name: "Alice",
        nif: "123456789",
        child: { name: "Child" },
      });
      await contract.create(ctx as any, model.serialize());

      expect(setEventSpy).toHaveBeenCalledTimes(1);
      const [eventName, payload] = setEventSpy.mock.calls[0];
      expect(eventName).toMatch(/^tst_user_create/);
      const parsed = JSON.parse(payload.toString("utf8"));
      expect(parsed).toHaveProperty("id");
      if (parsed.result !== undefined) {
        expect(parsed.result).not.toHaveProperty("__privateCollection");
      }
    });

    it("guards duplicate dispatch initialize so adapter methods are not double-wrapped", async () => {
      const wrappedCreate = adapter.create;
      const wrappedCreateAll = adapter.createAll;

      await adapter.dispatch["initialize"]();
      await adapter.dispatch["initialize"]();

      expect(adapter.create).toBe(wrappedCreate);
      expect(adapter.createAll).toBe(wrappedCreateAll);

      const setEventSpy = jest.spyOn(stub as any, "setEvent");
      await contract.create(
        ctx as any,
        new TestPublicModel({
          name: "SingleWrap",
          nif: "123456789",
          child: { name: "SingleChild" },
        }).serialize()
      );
      expect(setEventSpy).toHaveBeenCalledTimes(1);
    });

    it("emits exactly one bulk event for createAll (not one per item)", async () => {
      const setEventSpy = jest.spyOn(stub as any, "setEvent");
      const models = [
        new TestPublicModel({
          name: "BulkOne",
          nif: "123456789",
          child: { name: "BulkChildOne" },
        }),
        new TestPublicModel({
          name: "BulkTwo",
          nif: "987654321",
          child: { name: "BulkChildTwo" },
        }),
      ];

      await contract.createAll(
        ctx as any,
        JSON.stringify(models.map((m) => m.serialize()))
      );

      expect(setEventSpy).toHaveBeenCalledTimes(1);
      const [eventName, payload] = setEventSpy.mock.calls[0];
      expect(eventName).toMatch(/^tst_user_create/);
      const parsed = JSON.parse(payload.toString("utf8"));
      expect(Array.isArray(parsed.id)).toBe(true);
      expect(parsed.id).toHaveLength(2);
    });

    it("emits exactly one bulk event for updateAll (not one per item)", async () => {
      const created = await contract.createAll(
        ctx as any,
        JSON.stringify(
          [
            new TestPublicModel({
              name: "UpdateBulkOne",
              nif: "123456789",
              child: { name: "UpdateChildOne" },
            }),
            new TestPublicModel({
              name: "UpdateBulkTwo",
              nif: "987654321",
              child: { name: "UpdateChildTwo" },
            }),
          ].map((m) => m.serialize())
        )
      );
      const createdModels = JSON.parse(created).map((m) =>
        Model.deserialize(m)
      ) as TestPublicModel[];
      (stub as any).commit();

      const setEventSpy = jest.spyOn(stub as any, "setEvent");
      await contract.updateAll(
        ctx as any,
        JSON.stringify(
          createdModels.map(
            (m, i) =>
              new TestPublicModel({
                ...m,
                name: `UpdateBulkRenamed${i}`,
              }).serialize()
          )
        )
      );

      expect(setEventSpy).toHaveBeenCalledTimes(1);
      const [eventName, payload] = setEventSpy.mock.calls[0];
      expect(eventName).toMatch(/^tst_user_update/);
      const parsed = JSON.parse(payload.toString("utf8"));
      expect(Array.isArray(parsed.id)).toBe(true);
      expect(parsed.id).toHaveLength(2);
    });
  });

  describe("segregated model contract", () => {
    let ctx: ReturnType<typeof getMockCtx>;
    let stub: ReturnType<typeof getMockCtx>["stub"];
    let contract: SegregatedPrivateDocumentContract;

    beforeAll(async () => {
      ctx = getMockCtx();
      stub = ctx.stub;
      contract = new SegregatedPrivateDocumentContract();
      await waitForDispatch(contract);
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it("emits create events whose public payload excludes private fields", async () => {
      const setEventSpy = jest.spyOn(stub as any, "setEvent");
      const model = new SegregatedPrivateDocument({
        id: "seg-unit-1",
        title: "Public title",
        privateNoteA: "secret-a",
        privateNoteB: "secret-b",
      });

      await contract.create(ctx as any, model.serialize());

      expect(setEventSpy).toHaveBeenCalledTimes(1);
      const [eventName, payload] = setEventSpy.mock.calls[0];
      expect(eventName).toMatch(/^segregated_private_document_create/);
      const raw = payload.toString("utf8");
      const parsed = JSON.parse(raw);
      expect(parsed.id).toBe("seg-unit-1");
      expect(parsed.result).toEqual(
        expect.objectContaining({ id: "seg-unit-1", title: "Public title" })
      );
      expect(parsed.result).not.toHaveProperty("privateNoteA");
      expect(parsed.result).not.toHaveProperty("privateNoteB");
      expect(raw).not.toContain("secret-a");
      expect(raw).not.toContain("secret-b");
    });
  });
});
