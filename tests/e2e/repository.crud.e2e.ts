import { it } from "@decaf-ts/for-testing";
import { Model } from "@decaf-ts/decorator-validation";
import {
  AuthorizationError,
  Condition,
  OrderDirection,
  Paginator,
} from "@decaf-ts/core";
import {
  ConflictError,
  NotFoundError,
  OperationKeys,
} from "@decaf-ts/db-decorators";
import { MigrationError } from "@decaf-ts/core/migrations";
import { FabricClientRepository } from "../../src/client";
import { Address } from "../../src/contract/Address";
import { User } from "../../src/contract/User";
import { Product } from "../../src/contract/models/Product";
import { ProductStrength } from "../../src/contract/models/ProductStrength";
import { Market } from "../../src/contract/models/Market";
import { Batch } from "../../src/contract/models/Batch";
import { Audit } from "../../src/contract/models/Audit";
import { OtherProduct } from "../../src/contract/models/OtherProduct";
import { OtherProductShared } from "../../src/contract/models/OtherProductShared";
import { generateGtin, getBatch } from "../../src/contract/models/gtin";
import {
  createOrgAdapter,
  HEAVY_TIMEOUTS,
  repoFor,
  uniqueId,
} from "./fabric.helpers";

jest.setTimeout(300000);

describe("for-fabric E2E: repository APIs against real network (orgb)", () => {
  let adapter: Awaited<ReturnType<typeof createOrgAdapter>>;

  beforeAll(async () => {
    adapter = await createOrgAdapter("orgb");
  });

  afterAll(async () => {
    await adapter?.shutdown?.();
  });

  describe("Address: sequences, CRUD, bulk, errors", () => {
    let addressRepo: FabricClientRepository<Address>;
    let created: Address[];

    beforeAll(() => {
      addressRepo = repoFor(adapter, Address);
    });

    it("creates with a generated numeric sequence id and reads it back", async () => {
      const createdOne = await addressRepo
        .override(HEAVY_TIMEOUTS)
        .create(
          new Address({
            city: "Lisbon",
            street: "Rua Augusta",
            number: 1,
          })
        );

      expect(createdOne).toBeInstanceOf(Address);
      expect(typeof createdOne.id).toBe("number");
      expect(Number.isFinite(createdOne.id)).toBe(true);
      expect(createdOne.city).toBe("Lisbon");
      expect(createdOne.msp).toBe("OrgbMSP");

      const read = await addressRepo.read(createdOne.id);
      expect(read).toBeInstanceOf(Address);
      expect(read.id).toBe(createdOne.id);
      expect(read.street).toBe("Rua Augusta");

      const updated = await addressRepo.update(
        new Address({ ...read, city: "Porto", number: 2 })
      );
      expect(updated.city).toBe("Porto");
      expect(updated.number).toBe(2);

      const deleted = await addressRepo.delete(createdOne.id);
      expect(deleted.id).toBe(createdOne.id);
      await expect(addressRepo.read(createdOne.id)).rejects.toThrow(
        NotFoundError
      );
    });

    it("creates, reads, updates and deletes in bulk", async () => {
      const models = Array.from({ length: 5 }, (_, i) => {
        const city = i === 0 ? "GroupCity" : `BulkCity${i}`;
        return new Address({
          city,
          street: `Street ${i}`,
          number: 100 + i,
        });
      });

      created = await addressRepo
        .override(HEAVY_TIMEOUTS)
        .createAll(models);
      expect(created).toHaveLength(5);
      expect(created.every((c) => c instanceof Address)).toBe(true);
      const ids = created.map((c) => c.id);
      expect(new Set(ids).size).toBe(5);

      const read = await addressRepo.readAll(ids);
      expect(read).toHaveLength(5);
      expect(read.map((r) => r.street).sort()).toEqual(
        models.map((m) => m.street).sort()
      );

      const updated = await addressRepo
        .override(HEAVY_TIMEOUTS)
        .updateAll(
          created.map((c) => new Address({ ...c, city: "UpdatedCity" }))
        );
      expect(updated.every((u) => u.city === "UpdatedCity")).toBe(true);

      const deleted = await addressRepo
        .override(HEAVY_TIMEOUTS)
        .deleteAll(ids);
      expect(deleted).toHaveLength(5);

      for (const id of ids) {
        await expect(addressRepo.read(id)).rejects.toThrow(NotFoundError);
      }
    });
  });

  describe("User and sequences", () => {
    it("creates and reads a User with generated numeric id", async () => {
      const repo = repoFor(adapter, User);
      const created = await repo.override(HEAVY_TIMEOUTS).create(
        new User({ name: uniqueId("user") })
      );
      expect(created).toBeInstanceOf(User);
      expect(typeof created.id).toBe("number");
      const read = await repo.read(created.id);
      expect(read.name).toBe(created.name);
      await repo.delete(created.id);
      await expect(repo.read(created.id)).rejects.toThrow(NotFoundError);
    });
  });

  describe("Product: relations cascade, audit, errors", () => {
    it("creates a Product with strengths and markets and removes them on delete", async () => {
      const repo = repoFor(adapter, Product);
      const productCode = generateGtin();
      const created = await repo.override(HEAVY_TIMEOUTS).create(
        new Product({
          productCode,
          inventedName: "E2E Product",
          nameMedicinalProduct: "E2E Product 100mg",
          strengths: [
            { productCode, strength: "100mg", substance: "Ibuprofen" },
            { productCode, strength: "200mg", substance: "Ibuprofen" },
          ],
          markets: [
            {
              productCode,
              marketId: "PT",
              nationalCode: "PT",
              mahName: "E2E MAH PT",
            },
          ],
        })
      );

      expect(created.productCode).toBe(productCode);
      expect(created.version).toBe(1);
      expect((created.strengths || []).length).toBe(2);
      expect((created.markets || []).length).toBe(1);

      const read = await repo.read(productCode);
      expect(read.inventedName).toBe("E2E Product");
      expect((read.strengths || []).length).toBe(2);
      expect((read.markets || []).length).toBe(1);

      // Audit entry created by @audit
      const auditRepo = repoFor(adapter, Audit);
      const auditAll = await auditRepo
        .select()
        .where(Condition.attribute<Audit>("model").eq(Model.tableName(Product)))
        .execute();
      const audits = auditAll.filter((a) => a.action === OperationKeys.CREATE);
      expect(
        audits.some(
          (a) => a.diffs && JSON.stringify(a.diffs).includes(productCode)
        )
      ).toBe(true);

      // Duplicate create surfaces ConflictError
      await expect(
        repo.override(HEAVY_TIMEOUTS).create(
          new Product({
            productCode,
            inventedName: "Dup",
            nameMedicinalProduct: "Dup",
          })
        )
      ).rejects.toThrow(ConflictError);

      // Update increments version
      const updated = await repo.override(HEAVY_TIMEOUTS).update(
        new Product({ ...read, inventedName: "E2E Product Updated" })
      );
      expect(updated.inventedName).toBe("E2E Product Updated");
      expect(updated.version).toBe(2);

      // Cascade delete removes product, strengths and markets
      const strengthRepo = repoFor(adapter, ProductStrength);
      const marketRepo = repoFor(adapter, Market);
      const strengthIds = (updated.strengths || []).map((s: any) =>
        typeof s === "string" ? s : s.id
      );
      const marketIds = (updated.markets || []).map((m: any) =>
        typeof m === "string" ? m : m.id
      );

      await repo.override(HEAVY_TIMEOUTS).delete(productCode);
      await expect(repo.read(productCode)).rejects.toThrow(NotFoundError);

      for (const id of strengthIds) {
        await expect(strengthRepo.read(id)).rejects.toThrow(NotFoundError);
      }
      for (const id of marketIds) {
        await expect(marketRepo.read(id)).rejects.toThrow(NotFoundError);
      }
    });
  });

  describe("Batch: audit and blocked delete", () => {
    it("creates, updates and audits a Batch, and rejects DELETE", async () => {
      const repo = repoFor(adapter, Batch);
      const productCode = generateGtin();
      const batchNumber = getBatch();
      const id = `${productCode}:${batchNumber}`;

      const created = await repo.override(HEAVY_TIMEOUTS).create(
        new Batch({
          productCode,
          batchNumber,
          expiryDate: new Date("2030-01-01T00:00:00.000Z"),
          manufacturerName: "E2E Manufacturer",
        })
      );
      expect(created.id).toBe(id);
      expect(created.manufacturerName).toBe("E2E Manufacturer");

      const read = await repo.read(id);
      expect(read.id).toBe(id);

      const updated = await repo.override(HEAVY_TIMEOUTS).update(
        new Batch({ ...read, batchRecall: true })
      );
      expect(updated.batchRecall).toBe(true);

      const auditRepo = repoFor(adapter, Audit);
      const audits = await auditRepo
        .select()
        .where(Condition.attribute<Audit>("model").eq(Model.tableName(Batch)))
        .execute();
      expect(audits.length).toBeGreaterThanOrEqual(1);

      // Batch blocks DELETE
      await expect(
        repo.override(HEAVY_TIMEOUTS).delete(id)
      ).rejects.toThrow();
      // still present
      const stillThere = await repo.read(id);
      expect(stillThere.id).toBe(id);
    });

    it("rejects read of missing record with NotFoundError", async () => {
      const repo = repoFor(adapter, Batch);
      await expect(repo.read("000:missing")).rejects.toThrow(NotFoundError);
    });
  });

  describe("Query, statements, pagination and aggregates (OtherProduct)", () => {
    const ids: string[] = [];
    const runTag = uniqueId("q").replace(/[^a-zA-Z0-9]/g, "");

    beforeAll(async () => {
      const repo = repoFor(adapter, OtherProduct);
      const models = Array.from({ length: 8 }, (_, i) => {
        const code = generateGtin();
        ids.push(code);
        return new OtherProduct({
          productCode: code,
          inventedName: `query-name-${runTag}-${i}`,
          nameMedicinalProduct: `query-med-${runTag}-${i % 2}`,
          productRecall: i % 3 === 0,
          internalMaterialCode: i < 4 ? `IMC-${runTag}-${i}` : undefined,
        });
      });
      await repo.override(HEAVY_TIMEOUTS).createAll(models);
    });

    it("supports listBy, findBy, findOneBy, paginateBy and sort order", async () => {
      const repo = repoFor(adapter, OtherProduct);

      const asc = await repo.override(HEAVY_TIMEOUTS).listBy(
        "inventedName",
        OrderDirection.ASC
      );
      expect(asc.length).toBeGreaterThanOrEqual(8);
      const ascNames = asc.map((p) => p.inventedName);
      expect(ascNames).toEqual([...ascNames].sort());

      const desc = await repo.override(HEAVY_TIMEOUTS).listBy(
        "inventedName",
        OrderDirection.DSC
      );
      const descNames = desc.map((p) => p.inventedName);
      expect(descNames).toEqual([...descNames].sort().reverse());

      const found = await repo.findBy("inventedName", `query-name-${runTag}-3`);
      expect(found.length).toBe(1);
      expect(found[0].productCode).toBe(ids[3]);

      const foundOne = await repo.findOneBy("inventedName", `query-name-${runTag}-4`);
      expect(foundOne.productCode).toBe(ids[4]);

      const page = await repo.override(HEAVY_TIMEOUTS).paginateBy(
        "inventedName",
        OrderDirection.ASC,
        { offset: 1, limit: 3 }
      );
      expect(FabricClientRepository.name).toBeDefined();
      expect(page).toBeDefined();
      expect(Array.isArray(page.data)).toBe(true);
      expect(page.data.length).toBe(3);
      expect(page.current).toBe(1);
      expect(typeof page.bookmark).toBe("string");
    });

    it("supports where filters, select and paginator navigation", async () => {
      const repo = repoFor(adapter, OtherProduct);

      const filtered = await repo
        .override(HEAVY_TIMEOUTS)
        .select()
        .where(Condition.attribute<OtherProduct>("inventedName").eq(`query-name-${runTag}-5`))
        .execute();
      expect(filtered.length).toBe(1);
      expect(filtered[0].productCode).toBe(ids[5]);

      const ordered = await repo
        .select()
        .where(
          Condition.attribute<OtherProduct>("nameMedicinalProduct").eq(
            `query-med-${runTag}-1`
          )
        )
        .orderBy("inventedName", OrderDirection.ASC)
        .execute();
      expect(ordered.length).toBeGreaterThanOrEqual(4);
      expect(ordered.every((o) => o.nameMedicinalProduct === `query-med-${runTag}-1`)).toBe(
        true
      );
      expect(ordered.length).toBeGreaterThanOrEqual(4);

      const paginator = await repo
        .override(HEAVY_TIMEOUTS)
        .select()
        .orderBy("inventedName", OrderDirection.ASC)
        .paginate(3);
      expect(paginator).toBeInstanceOf(Paginator);
      const page1 = await paginator.page(1);
      expect(Array.isArray(page1)).toBe(true);
      expect(page1.length).toBe(3);
      expect(paginator.current).toBe(1);
      const page2 = await paginator.next();
      expect(page2.length).toBe(3);
      expect(paginator.current).toBe(2);
      const back = await paginator.previous();
      expect(back.length).toBe(3);
      expect(paginator.current).toBe(1);
      expect(page2[0].productCode).not.toBe(page1[0].productCode);
    });

    it("supports exists, existsOf and existsNotOf", async () => {
      const repo = repoFor(adapter, OtherProduct);
      const exists = await repo.existsOf("inventedName");
      expect(exists).toBe(true);
      const notExists = await repo.existsNotOf("inventedName");
      expect(notExists).toBe(false);
      const list = await repo.listByExists("internalMaterialCode");
      expect(list.length).toBeGreaterThanOrEqual(4);
    });

    it("supports raw statements through repository.statement", async () => {
      const repo = repoFor(adapter, OtherProduct);
      const found = await repo.override(HEAVY_TIMEOUTS).statement(
        "findBy",
        "inventedName",
        `query-name-${runTag}-6`
      );
      expect(Array.isArray(found)).toBe(true);
      expect(found.length).toBe(1);
      expect(found[0].productCode).toBe(ids[6]);

    });

    it("supports aggregates on indexed fields (OtherProductShared)", async () => {
      const repo = repoFor(adapter, OtherProductShared);
      const aggTag = uniqueId("agg").replace(/[^a-zA-Z0-9]/g, "");
      const created = await repo.override(HEAVY_TIMEOUTS).createAll(
        Array.from({ length: 4 }, (_, i) => {
          const code = generateGtin();
          return new OtherProductShared({
            productCode: code,
            inventedName: `agg-name-${aggTag}-${i}`,
            nameMedicinalProduct: `agg-med-${aggTag}-${i % 2}`,
          });
        })
      );
      const codes = created.map((c) => c.productCode);

      const count = await repo.override(HEAVY_TIMEOUTS).countOf();
      expect(count).toBeGreaterThanOrEqual(4);

      const foundByDefaultQuery = await repo
        .override(HEAVY_TIMEOUTS)
        .find(`agg-name-${aggTag}-1`, OrderDirection.ASC);
      expect(foundByDefaultQuery.some((p) => p.productCode === codes[1])).toBe(
        true
      );

      const defaultPage = await repo.override(HEAVY_TIMEOUTS).page(
        "agg-name",
        OrderDirection.ASC,
        { offset: 1, limit: 2 }
      );
      expect(Array.isArray(defaultPage.data)).toBe(true);
      expect(defaultPage.data.length).toBe(2);

      const distinct = await repo
        .override(HEAVY_TIMEOUTS)
        .distinctOf("nameMedicinalProduct");
      expect(distinct).toEqual(
        expect.arrayContaining([
          `agg-med-${aggTag}-0`,
          `agg-med-${aggTag}-1`,
        ])
      );

      const maxCounter = await repo
        .override(HEAVY_TIMEOUTS)
        .maxOf("counter");
      expect(Number(maxCounter)).toBeGreaterThanOrEqual(1);
      const minCounter = await repo
        .override(HEAVY_TIMEOUTS)
        .minOf("counter");
      expect(Number(minCounter)).toBeGreaterThanOrEqual(1);
      const avgCounter = await repo
        .override(HEAVY_TIMEOUTS)
        .avgOf("counter");
      expect(Number(avgCounter)).toBeGreaterThanOrEqual(1);
      const sumCounter = await repo
        .override(HEAVY_TIMEOUTS)
        .sumOf("counter");
      expect(Number(sumCounter)).toBeGreaterThanOrEqual(4);

      const grouped = await repo
        .override(HEAVY_TIMEOUTS)
        .groupOf("nameMedicinalProduct");
      expect(Object.keys(grouped)).toEqual(
        expect.arrayContaining([
          `agg-med-${aggTag}-0`,
          `agg-med-${aggTag}-1`,
        ])
      );

      await repo.override(HEAVY_TIMEOUTS).deleteAll(codes);
    });
  });

  describe("Observers and observables", () => {
    it("notifies registered observers on create/update/delete", async () => {
      const repo = repoFor(adapter, Address);
      const refresh = jest.fn().mockResolvedValue(undefined);
      const observer = { refresh };
      adapter.observe(observer);
      for (let i = 0; i < 60; i++) {
        if ((adapter as any).dispatch?.initialized) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      try {
        const created = await repo.override(HEAVY_TIMEOUTS).create(
          new Address({
            city: "ObserverCity",
            street: "Observer Street",
            number: 42,
          })
        );
        await new Promise((r) => setTimeout(r, 300));
        expect(refresh).toHaveBeenCalled();
        const createCalls = refresh.mock.calls.length;
        const calls = refresh.mock.calls;
        expect(
          calls.some((c) => JSON.stringify(c).includes(String(created.id)) || c[2] === created.id)
        ).toBe(true);

        const updated = await repo.update(
          new Address({ ...created, city: "ObserverCity2" })
        );
        for (let i = 0; i < 60; i++) {
          if (refresh.mock.calls.length > createCalls) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        expect(refresh.mock.calls.length).toBeGreaterThan(createCalls);

        const updateCalls = refresh.mock.calls.length;
        await repo.delete(updated.id);
        for (let i = 0; i < 60; i++) {
          if (refresh.mock.calls.length > updateCalls) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        expect(refresh.mock.calls.length).toBeGreaterThan(updateCalls);
      } finally {
        adapter.unObserve(observer);
      }
    });
  });

  describe("Timeout overrides, healthcheck and migrations", () => {
    it("honours repository timeout overrides on a real transaction", async () => {
      const repo = repoFor(adapter, Address);
      const fast = await repo
        .override({ evaluateTimeout: 30, endorseTimeout: 60, submitTimeout: 30, commitTimeout: 120 })
        .create(
          new Address({
            city: "TimeoutCity",
            street: "Timeout Street",
            number: 7,
          })
        );
      expect(fast.id).toBeDefined();
      await repo.delete(fast.id);
    });

    it("reports healthcheck through the contract", async () => {
      const repo = repoFor(adapter, Address);
      const ctx = await adapter.context(OperationKeys.READ, {}, Address);
      const result = await repo.healthcheck(ctx);
      expect(result).toBeDefined();
      expect(typeof result).toBe("object");
      expect(Object.keys(result).length).toBeGreaterThan(0);
    });

    it("runs the registered migration and rejects unknown references", async () => {
      const ctx = await adapter.context(
        OperationKeys.UPDATE,
        {},
        OtherProduct
      );
      await expect(
        adapter.migrate("for-fabric-e2e-1.0.0", ctx)
      ).resolves.toBeDefined();

      await expect(
        adapter.migrate("does-not-exist-9.9.9", ctx)
      ).rejects.toThrow(MigrationError);
    });
  });
});
