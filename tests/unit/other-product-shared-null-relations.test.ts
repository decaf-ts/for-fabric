import { it } from "@decaf-ts/for-testing";
import "reflect-metadata";
import { installFabricShared } from "../../src/shared/extensions";
installFabricShared();

import { OperationKeys, NotFoundError } from "@decaf-ts/db-decorators";
import { Repository } from "@decaf-ts/core";
import { FabricContractAdapter } from "../../src/contracts/ContractAdapter";
import { FabricContractRepository } from "../../src/contracts/FabricContractRepository";
import { OtherProductShared } from "../../src/contract/trackedModels/OtherProductShared";
import { OtherProductImage } from "../../src/contract/trackedModels/OtherProductImage";
import { OtherProductStrength } from "../../src/contract/trackedModels/OtherProductStrength";
import { getStubMock, getIdentityMock } from "./ContextMock";
import { DeterministicSerializer } from "../../src/shared/DeterministicSerializer";
import { SimpleDeterministicSerializer } from "../../src/shared/SimpleDeterministicSerializer";

/**
 * Null/undefined semantics for `OtherProductShared` relations (unit tests,
 * contract side with a mock stub):
 *
 * - `imageData` (oneToOne): `null` clears the relation, `undefined` keeps it.
 * - `strengths` (oneToMany): `null` behaves like `[]`, `undefined` keeps the
 *   links, an array of pks replaces them.
 */

jest.setTimeout(60000);

const productCode = "01458106364554";

function makeContext(
  adapter: FabricContractAdapter,
  operation: OperationKeys,
  stub: ReturnType<typeof getStubMock>,
  identity: ReturnType<typeof getIdentityMock>
) {
  return adapter.context(
    operation,
    { allowMirroring: true, stub: stub as any, identity: identity as any },
    OtherProductShared
  );
}

describe("OtherProductShared relation null/undefined semantics", () => {
  let adapter: FabricContractAdapter;
  let repo: FabricContractRepository<OtherProductShared>;
  let stub: ReturnType<typeof getStubMock>;
  let identity: ReturnType<typeof getIdentityMock>;

  beforeEach(() => {
    adapter = new FabricContractAdapter(
      undefined as any,
      `other-product-null-${Math.random()}`
    );
    repo = new FabricContractRepository(adapter, OtherProductShared);
    stub = getStubMock();
    identity = getIdentityMock();
  });

  async function createWithRelations() {
    const ctx = await makeContext(adapter, OperationKeys.CREATE, stub, identity);
    const created = await repo.create(
      new OtherProductShared({
        productCode,
        inventedName: "invented",
        nameMedicinalProduct: "medicinal",
        imageData: new OtherProductImage({
          productCode,
          content: "base64-image",
        }) as any,
        strengths: [
          new OtherProductStrength({
            productCode,
            strength: "10mg",
          } as any),
        ],
        markets: [],
      } as any),
      ctx
    );
    stub.commit();
    return created;
  }

  async function readProduct() {
    const ctx = await makeContext(adapter, OperationKeys.READ, stub, identity);
    const read = await repo.read(productCode, ctx);
    stub.commit();
    return read;
  }

  async function updateProduct(extra: Record<string, any>) {
    const current = await readProduct();
    const ctx = await makeContext(adapter, OperationKeys.UPDATE, stub, identity);
    const updated = await repo.update(
      new OtherProductShared({
        productCode,
        inventedName: current.inventedName ?? "invented",
        nameMedicinalProduct: current.nameMedicinalProduct ?? "medicinal",
        ...extra,
      } as any),
      ctx
    );
    stub.commit();
    return updated;
  }

  function storedProductRecord(): Record<string, any> {
    for (const collection of Object.values(stub.privateState)) {
      for (const [key, value] of Object.entries(collection)) {
        if (key.startsWith("\x00other_product_shared\x00")) {
          return JSON.parse(Buffer.from(value as any).toString("utf8"));
        }
      }
    }
    throw new Error("Product record not found in the stub state");
  }

  it("links imageData and strengths on create", async () => {
    await createWithRelations();
    const read = await readProduct();
    expect(read.imageData).toBeDefined();
    expect((read.strengths ?? []).length).toBe(1);
  });

  it("clears imageData when updated with null", async () => {
    await createWithRelations();
    await updateProduct({ imageData: null });
    const read = await readProduct();
    expect(read.imageData ?? undefined).toBeUndefined();
    expect(storedProductRecord()).not.toHaveProperty("imageData");
    // The post-update read-back serializes the product: a cleared relation must
    // not reach the serializer at all.
    expect(
      new DeterministicSerializer<OtherProductShared>().serialize(read)
    ).not.toContain("imageData");

    const imageRepo = Repository.forModel(OtherProductImage, adapter.alias);
    await expect(
      imageRepo.read(productCode, await makeContext(
        adapter,
        OperationKeys.READ,
        stub,
        identity
      ))
    ).rejects.toThrow(NotFoundError);
  });

  it("keeps imageData when updated with undefined", async () => {
    await createWithRelations();
    const before = await readProduct();
    const imagePk = before.imageData;

    await updateProduct({ imageData: undefined });
    expect((await readProduct()).imageData).toBe(imagePk);
  });

  it("keeps imageData when the client payload omits the key", async () => {
    await createWithRelations();
    const before = await readProduct();

    // Mirrors the client path: the payload is serialized to JSON, so an
    // `undefined` relation is absent from the document the contract receives.
    const payload = JSON.parse(
      JSON.stringify({
        productCode,
        inventedName: before.inventedName,
        nameMedicinalProduct: before.nameMedicinalProduct,
        imageData: undefined,
      })
    );
    expect("imageData" in payload).toBe(false);

    const ctx = await makeContext(adapter, OperationKeys.UPDATE, stub, identity);
    await repo.update(new OtherProductShared(payload), ctx);
    stub.commit();

    expect((await readProduct()).imageData).toBeDefined();
  });

  it("clears strengths when updated with null (same as [])", async () => {
    await createWithRelations();
    await updateProduct({ strengths: null });
    expect((await readProduct()).strengths ?? []).toHaveLength(0);
    expect(storedProductRecord().strengths).toEqual([]);
  });

  it("keeps strengths when updated with undefined", async () => {
    await createWithRelations();
    await updateProduct({ strengths: undefined });
    expect(((await readProduct()).strengths ?? []).length).toBe(1);
  });

  it("replaces strengths with an array of pks", async () => {
    await createWithRelations();
    const ctx = await makeContext(adapter, OperationKeys.CREATE, stub, identity);
    const strengthRepo = Repository.forModel(OtherProductStrength, adapter.alias);
    await strengthRepo.create(
      new OtherProductStrength({
        productCode,
        strength: "20mg",
      } as any),
      ctx
    );
    stub.commit();

    const strengthCtx = await makeContext(
      adapter,
      OperationKeys.READ,
      stub,
      identity
    );
    const list = await strengthRepo.select().execute(strengthCtx);
    const firstPk = list[0][strengthRepo.pk];
    const secondPk = list[1][strengthRepo.pk];

    await updateProduct({ strengths: [secondPk] });
    const after = await readProduct();
    expect((after.strengths ?? []).length).toBe(1);
    expect(
      `${((after.strengths ?? [])[0] as any)[strengthRepo.pk]}`
    ).not.toBe(`${firstPk}`);
  });

  it("serializes a model whose relation is still null", async () => {
    await createWithRelations();
    const read = await readProduct();
    (read as any).imageData = null;

    for (const serializer of [
      new DeterministicSerializer<OtherProductShared>(),
      new SimpleDeterministicSerializer<OtherProductShared>(),
    ]) {
      expect(() => serializer.serialize(read)).not.toThrow();
      expect(serializer.serialize(read)).toContain('"imageData":null');
    }
  });
});
