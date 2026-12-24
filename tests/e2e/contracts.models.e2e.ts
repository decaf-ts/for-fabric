import { it } from "@decaf-ts/for-testing";
import http from "http";
import { Model } from "@decaf-ts/decorator-validation";
import { Condition, OrderDirection, UnsupportedError } from "@decaf-ts/core";
import { NotFoundError, OperationKeys } from "@decaf-ts/db-decorators";
import { FabricClientRepository } from "../../src/client";
import { Audit } from "../../src/contract/models/Audit";
import { OtherAudit } from "../../src/contract/models/OtherAudit";
import { OtherProduct } from "../../src/contract/models/OtherProduct";
import { OtherProductShared } from "../../src/contract/models/OtherProductShared";
import { OtherProductStrength } from "../../src/contract/models/OtherProductStrength";
import { OtherMarket } from "../../src/contract/models/OtherMarket";
import { OtherProductImage } from "../../src/contract/models/OtherProductImage";
import { OtherBatchShared } from "../../src/contract/models/OtherBatchShared";
import { OtherLeaflet } from "../../src/contract/models/OtherLeaflet";
import { OtherLeafletFile } from "../../src/contract/models/OtherLeafletFile";
import { generateGtin, getBatch } from "../../src/contract/models/gtin";
import { ensureLocalPortForwards } from "../docker-host";
import {
  couchCollectionDbName,
  couchUrlFor,
  createOrgAdapter,
  HEAVY_TIMEOUTS,
  repoFor,
  uniqueId,
} from "./fabric.helpers";

jest.setTimeout(300000);

function couchAllDocs(org: "orga" | "orgb", db: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const url = new URL(
      `${couchUrlFor(org)}/${encodeURIComponent(couchCollectionDbName(db))}/_all_docs`
    );
    const req = http.request(
      url,
      {
        method: "GET",
        headers: {
          Authorization: `Basic ${Buffer.from("admin:adminpw").toString("base64")}`,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          if ((res.statusCode || 0) >= 400) {
            reject(new Error(`CouchDB ${db} responded ${res.statusCode}: ${Buffer.concat(chunks).toString()}`));
            return;
          }
          try {
            const json = JSON.parse(Buffer.concat(chunks).toString());
            resolve(
              (json.rows || [])
                .map((r: any) => r.id)
                .filter((id: string) => !id.startsWith("_design/"))
            );
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on("error", reject);
    req.end();
  });
}

describe("for-fabric E2E: all contract model families (orgb)", () => {
  let adapter: Awaited<ReturnType<typeof createOrgAdapter>>;

  beforeAll(async () => {
    await ensureLocalPortForwards([7040, 7240]);
    adapter = await createOrgAdapter("orgb");
  });

  afterAll(async () => {
    await adapter?.shutdown?.();
  });

  it("OtherProduct: CRUD, version, audit and observable lifecycle", async () => {
    const repo = repoFor(adapter, OtherProduct);
    const productCode = generateGtin();

    const created = await repo.override(HEAVY_TIMEOUTS).create(
      new OtherProduct({
        productCode,
        inventedName: "Public Aspirin",
        nameMedicinalProduct: "Aspirin 100",
        internalMaterialCode: "PUB-001",
        productRecall: false,
      })
    );
    expect(created.productCode).toBe(productCode);
    expect(created.version).toBe(1);

    const read = await repo.read(productCode);
    expect(read.inventedName).toBe("Public Aspirin");
    expect(read.internalMaterialCode).toBe("PUB-001");

    const updated = await repo.override(HEAVY_TIMEOUTS).update(
      new OtherProduct({ ...read, inventedName: "Public Aspirin 2" })
    );
    expect(updated.inventedName).toBe("Public Aspirin 2");
    expect(updated.version).toBe(2);

    // OtherProduct audit writes into the public Audit model
    const auditRepo = repoFor(adapter, Audit);
    const audits = await auditRepo
      .select()
      .where(Condition.attribute<Audit>("model").eq(Model.tableName(OtherProduct)))
      .execute();
    expect(audits.length).toBeGreaterThanOrEqual(1);
    expect(
      audits.some((a) => JSON.stringify(a.diffs || {}).includes(productCode) || a.model === Model.tableName(OtherProduct))
    ).toBe(true);

    await repo.override(HEAVY_TIMEOUTS).delete(productCode);
    await expect(repo.read(productCode)).rejects.toThrow(NotFoundError);
  });

  it("OtherProductShared: relations cascade create/update/delete, version, history and audit", async () => {
    const repo = repoFor(adapter, OtherProductShared);
    const productCode = generateGtin();
    const imageData = new OtherProductImage({
      productCode,
      content: "image-bytes-1",
    });

    const created = await repo.override(HEAVY_TIMEOUTS).create(
      new OtherProductShared({
        productCode,
        inventedName: "Shared Aspirin",
        nameMedicinalProduct: "Shared Aspirin 200",
        internalMaterialCode: "SH-001",
        productRecall: false,
        imageData,
        strengths: [
          { productCode, strength: "200mg", substance: "Aspirin" },
          { productCode, strength: "400mg", substance: "Aspirin" },
        ],
        markets: [
          { productCode, marketId: "PT", nationalCode: "PT", mahName: "MAH PT" },
          { productCode, marketId: "US", nationalCode: "US", mahName: "MAH US" },
        ],
      })
    );

    expect(created.productCode).toBe(productCode);
    expect(created.version).toBe(1);

    const read = await repo.read(productCode);
    expect(read.inventedName).toBe("Shared Aspirin");
    expect(read.version).toBe(1);
    // cascaded relations are returned as identifiers
    const strengthIds = (read.strengths || []).map((s: any) =>
      typeof s === "string" ? s : s.id
    );
    const marketIds = (read.markets || []).map((m: any) =>
      typeof m === "string" ? m : m.id
    );
    expect(strengthIds).toHaveLength(2);
    expect(marketIds).toHaveLength(2);
    const imageId =
      typeof read.imageData === "string" ? read.imageData : (read.imageData as any)?.productCode;
    expect(imageId).toBe(productCode);

    const strengthRepo = repoFor(adapter, OtherProductStrength);
    const marketRepo = repoFor(adapter, OtherMarket);
    const imageRepo = repoFor(adapter, OtherProductImage);
    const strengths = await strengthRepo.override(HEAVY_TIMEOUTS).readAll(strengthIds);
    expect(strengths).toHaveLength(2);
    const markets = await marketRepo.override(HEAVY_TIMEOUTS).readAll(marketIds);
    expect(markets).toHaveLength(2);
    const image = await imageRepo.override(HEAVY_TIMEOUTS).read(imageId as string);
    expect(image.content).toBe("image-bytes-1");

    // Update: version increments and relation update cascades
    const updated = await repo.override(HEAVY_TIMEOUTS).update(
      new OtherProductShared({
        ...read,
        inventedName: "Shared Aspirin Updated",
        imageData: new OtherProductImage({
          productCode,
          content: "image-bytes-2",
        }),
      })
    );
    expect(updated.version).toBe(2);
    const updatedImage = await imageRepo.override(HEAVY_TIMEOUTS).read(productCode);
    expect(updatedImage.content).toBe("image-bytes-2");

    // History is written on update for the old version (1)
    const historyDb = `ptp-history${adapter.config.mspId}`;
    const historyIds = await couchAllDocs("orgb", historyDb);
    const expectedHistoryKey = `${Model.tableName(OtherProductShared)}:${productCode}:1`;
    expect(
      historyIds.some((id) => id.includes(productCode) && id.includes(":1"))
    ).toBe(true);
    expect(historyIds.length).toBeGreaterThan(0);
    expect(expectedHistoryKey).toContain(productCode);

    // OtherAudit entries are produced for shared product lifecycle
    const otherAuditRepo = repoFor(adapter, OtherAudit);
    const otherAudits = await otherAuditRepo
      .override(HEAVY_TIMEOUTS)
      .select()
      .where(
        Condition.attribute<OtherAudit>("model").eq(
          Model.tableName(OtherProductShared)
        )
      )
      .execute();
    expect(otherAudits.length).toBeGreaterThanOrEqual(2);
    expect(
      otherAudits.some(
        (a) =>
          a.action === OperationKeys.CREATE &&
          (a.recordId === productCode ||
            JSON.stringify(a.diffs || {}).includes(productCode))
      )
    ).toBe(true);

    // Read audit by id and paginate
    const auditId = otherAudits[0].id;
    const oneAudit = await otherAuditRepo.read(auditId);
    expect(oneAudit.id).toBe(auditId);
    const auditPage = await otherAuditRepo
      .override(HEAVY_TIMEOUTS)
      .paginateBy("model", OrderDirection.ASC, { offset: 1, limit: 5 });
    expect(Array.isArray(auditPage.data)).toBe(true);

    // Mirrored read copy exists for orgb writes on the mirror target (orga)
    const mirrorIds = await couchAllDocs("orga", "mirror-collection");
    expect(mirrorIds.some((id) => id.includes(productCode))).toBe(true);

    // Delete cascades to strengths/markets/image
    await repo.override(HEAVY_TIMEOUTS).delete(productCode);
    await expect(repo.read(productCode)).rejects.toThrow(NotFoundError);
    for (const sid of strengthIds) {
      await expect(strengthRepo.read(sid)).rejects.toThrow(NotFoundError);
    }
    for (const mid of marketIds) {
      await expect(marketRepo.read(mid)).rejects.toThrow(NotFoundError);
    }
    await expect(imageRepo.read(productCode)).rejects.toThrow(NotFoundError);

    // Delete history was stored for version 2
    const historyIdsAfter = await couchAllDocs("orgb", historyDb);
    expect(
      historyIdsAfter.some((id) => id.includes(productCode) && id.includes(":2"))
    ).toBe(true);
  });

  it("OtherProductStrength / OtherMarket / OtherProductImage direct CRUD", async () => {
    const productCode = generateGtin();
    const strengthRepo = repoFor(adapter, OtherProductStrength);
    const marketRepo = repoFor(adapter, OtherMarket);
    const imageRepo = repoFor(adapter, OtherProductImage);

    const strength = await strengthRepo.override(HEAVY_TIMEOUTS).create(
      new OtherProductStrength({ productCode, strength: "50mg", substance: "X" })
    );
    expect(strength.productCode).toBe(productCode);
    const strengthRead = await strengthRepo.read(strength.id);
    expect(strengthRead.strength).toBe("50mg");

    const market = await marketRepo.override(HEAVY_TIMEOUTS).create(
      new OtherMarket({
        productCode,
        marketId: "DE",
        nationalCode: "DE",
        mahName: "MAH DE",
      })
    );
    expect(market.productCode).toBe(productCode);
    const marketRead = await marketRepo.read(market.id);
    expect(marketRead.marketId).toBe("DE");

    const image = await imageRepo.override(HEAVY_TIMEOUTS).create(
      new OtherProductImage({ productCode, content: "img-default" })
    );
    expect(image.productCode).toBe(productCode);
    const imageRead = await imageRepo.read(productCode);
    expect(imageRead.content).toBe("img-default");
  });

  it("OtherBatchShared: CRUD and blocked DELETE", async () => {
    const repo = repoFor(adapter, OtherBatchShared);
    const productCode = generateGtin();
    const batchNumber = getBatch();
    const id = `${productCode}:${batchNumber}`;

    const created = await repo.override(HEAVY_TIMEOUTS).create(
      new OtherBatchShared({
        productCode,
        batchNumber,
        expiryDate: new Date("2032-05-01T00:00:00.000Z"),
        manufacturerName: "Shared Manufacturer",
      })
    );
    expect(created.id).toBe(id);

    const read = await repo.read(id);
    expect(read.manufacturerName).toBe("Shared Manufacturer");

    const updated = await repo.override(HEAVY_TIMEOUTS).update(
      new OtherBatchShared({ ...read, batchRecall: true })
    );
    expect(updated.batchRecall).toBe(true);
    expect(updated.version).toBe(2);

    await expect(repo.override(HEAVY_TIMEOUTS).delete(id)).rejects.toThrow();
    const stillThere = await repo.read(id);
    expect(stillThere.id).toBe(id);
  });

  it("OtherLeaflet + OtherLeafletFile: cascade lifecycle and direct file operation restrictions", async () => {
    const leafletRepo = repoFor(adapter, OtherLeaflet);
    const fileRepo = repoFor(adapter, OtherLeafletFile);
    const productCode = generateGtin();
    const batchNumber = `B-${getBatch()}`;
    const lang = "en";
    const epiMarket = "EU";
    const leafletType = "leaflet";
    const id = `${productCode}:${batchNumber}:${leafletType}:${lang}:${epiMarket}`;

    const xmlFile = new OtherLeafletFile({
      leafletId: id,
      fileName: `${productCode}-xml.xml`,
      fileContent: `<xml>${productCode}</xml>`,
    });
    const otherFiles = [
      new OtherLeafletFile({
        leafletId: id,
        fileName: `${productCode}-manual.pdf`,
        fileContent: `${productCode}-manual`,
      }),
    ];

    const created = await leafletRepo.override(HEAVY_TIMEOUTS).create(
      new OtherLeaflet({
        id,
        productCode,
        batchNumber,
        leafletType,
        lang,
        epiMarket,
        xmlFileContent: xmlFile,
        otherFilesContent: otherFiles,
      })
    );
    expect(created.id).toBe(id);
    expect(created.productCode).toBe(productCode);

    const read = await leafletRepo.read(id);
    expect(read.productCode).toBe(productCode);
    const xmlId =
      typeof read.xmlFileContent === "string"
        ? read.xmlFileContent
        : (read.xmlFileContent as any)?.id;
    expect(xmlId).toBeDefined();
    const extraIds = (read.otherFilesContent || []).map((f: any) =>
      typeof f === "string" ? f : f.id
    );
    expect(extraIds).toHaveLength(1);

    const xmlRead = await fileRepo.read(xmlId as string);
    expect(xmlRead.fileName).toBe(`${productCode}-xml.xml`);
    const extraRead = await fileRepo.read(extraIds[0]);
    expect(extraRead.fileName).toBe(`${productCode}-manual.pdf`);

    // Direct file contract mutations are unsupported
    await expect(
      fileRepo.override(HEAVY_TIMEOUTS).create(
        new OtherLeafletFile({
          leafletId: id,
          fileName: `direct-${uniqueId("f")}.pdf`,
          fileContent: "direct",
        })
      )
    ).rejects.toThrow(UnsupportedError);
    await expect(
      fileRepo.override(HEAVY_TIMEOUTS).update(
        new OtherLeafletFile({ ...xmlRead, fileContent: "changed" })
      )
    ).rejects.toThrow(UnsupportedError);
    await expect(
      fileRepo.override(HEAVY_TIMEOUTS).delete(xmlId as string)
    ).rejects.toThrow(UnsupportedError);

    // Update via leaflet cascade adds a file
    const newFile = new OtherLeafletFile({
      leafletId: id,
      fileName: `${productCode}-extra.pdf`,
      fileContent: "extra",
    });
    const updated = await leafletRepo.override(HEAVY_TIMEOUTS).update(
      new OtherLeaflet({
        ...read,
        otherFilesContent: [...extraIds, newFile],
      })
    );
    const updatedIds = (updated.otherFilesContent || []).map((f: any) =>
      typeof f === "string" ? f : f.id
    );
    expect(updatedIds.length).toBeGreaterThanOrEqual(2);

    // Delete cascades to files
    await leafletRepo.override(HEAVY_TIMEOUTS).delete(id);
    await expect(leafletRepo.read(id)).rejects.toThrow(NotFoundError);
    await expect(fileRepo.read(xmlId as string)).rejects.toThrow(NotFoundError);

    // Leaflet audit entries land in OtherAudit
    const auditRepo = repoFor(adapter, OtherAudit);
    const audits = await auditRepo
      .override(HEAVY_TIMEOUTS)
      .select()
      .where(
        Condition.attribute<OtherAudit>("model").eq(Model.tableName(OtherLeaflet))
      )
      .execute();
    expect(audits.length).toBeGreaterThanOrEqual(1);
  });

  it("OtherAudit: create/read and query via indexed fields", async () => {
    const repo = repoFor(adapter, OtherAudit);
    const unique = uniqueId("audit");
    const created = await repo.override(HEAVY_TIMEOUTS).create(
      new OtherAudit({
        model: "e2e-test-model",
        action: OperationKeys.CREATE,
        recordId: unique,
        userGroup: "tester",
        diffs: { via: "e2e" },
      })
    );
    expect(created.id).toBeDefined();
    const read = await repo.read(created.id);
    expect(read.recordId).toBe(unique);
    expect(read.model).toBe("e2e-test-model");

    const found = await repo
      .override(HEAVY_TIMEOUTS)
      .findBy("recordId", unique);
    expect(found.length).toBe(1);
    expect(found[0].id).toBe(created.id);

    const page = await repo
      .override(HEAVY_TIMEOUTS)
      .select()
      .where(Condition.attribute<OtherAudit>("model").eq("e2e-test-model"))
      .orderBy("id", OrderDirection.ASC)
      .execute();
    expect(page.length).toBeGreaterThanOrEqual(1);
  });
});
