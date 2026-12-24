import { it } from "@decaf-ts/for-testing";
import http from "http";
import { Condition, OrderDirection } from "@decaf-ts/core";
import { NotFoundError } from "@decaf-ts/db-decorators";
import {
  SegregatedPrivateDocument,
  SegregatedSharedDocument,
} from "../../src/contract/models/SegregatedDocument";
import { OtherProduct } from "../../src/contract/models/OtherProduct";
import { OtherProductShared } from "../../src/contract/models/OtherProductShared";
import { OtherLeaflet } from "../../src/contract/models/OtherLeaflet";
import { OtherLeafletFile } from "../../src/contract/models/OtherLeafletFile";
import { OtherAudit } from "../../src/contract/models/OtherAudit";
import { OtherBatchShared } from "../../src/contract/models/OtherBatchShared";
import { generateGtin, getBatch } from "../../src/contract/models/gtin";
import {
  AuthorizationError,
  FabricClientAdapter,
  FabricClientRepository,
} from "../../src/client";
import { ensureLocalPortForwards } from "../docker-host";
import {
  couchCollectionDbName,
  createOrgAdapter,
  HEAVY_TIMEOUTS,
  repoFor,
  uniqueId,
  waitForCondition,
} from "./fabric.helpers";

jest.setTimeout(360000);

const COUCH_PORTS = { orga: 7040, orgb: 7240, orgc: 7140 } as const;

function couchDocs(
  org: keyof typeof COUCH_PORTS,
  db: string
): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port: COUCH_PORTS[org],
        path: `/${encodeURIComponent(couchCollectionDbName(db))}/_all_docs`,
        method: "GET",
        headers: {
          Authorization: `Basic ${Buffer.from("admin:adminpw").toString("base64")}`,
          "Content-Type": "application/json",
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const body = Buffer.concat(chunks).toString();
          if (res.statusCode === 404) {
            resolve([]);
            return;
          }
          if ((res.statusCode || 0) >= 400) {
            reject(
              new Error(
                `CouchDB ${org}/${db} responded ${res.statusCode}: ${body}`
              )
            );
            return;
          }
          try {
            const json = JSON.parse(body);
            resolve(
              (json.rows || [])
                .map((r: any) => r.id as string)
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

describe("for-fabric E2E: data segregation and mirroring across orga/orgb/orgc", () => {
  let orgaAdapter: FabricClientAdapter;
  let orgbAdapter: FabricClientAdapter;
  let orgcAdapter: FabricClientAdapter;

  const repoOn = <M>(
    adapter: FabricClientAdapter,
    clazz: any
  ): FabricClientRepository<M> => repoFor(adapter, clazz);

  beforeAll(async () => {
    await ensureLocalPortForwards([7040, 7240, 7140]);
    orgaAdapter = await createOrgAdapter("orga");
    orgbAdapter = await createOrgAdapter("orgb");
    orgcAdapter = await createOrgAdapter("orgc");
  });

  afterAll(async () => {
    await orgcAdapter?.shutdown?.();
    await orgbAdapter?.shutdown?.();
    await orgaAdapter?.shutdown?.();
  });

  describe("Public data mirror flow (OtherProduct)", () => {
    const productCode = generateGtin();

    it("orgb writes, orga reads from mirror and orgc reads public state", async () => {
      const orgbRepo = repoOn<OtherProduct>(orgbAdapter, OtherProduct);
      const created = await orgbRepo.override(HEAVY_TIMEOUTS).create(
        new OtherProduct({
          productCode,
          inventedName: "Mirror Public",
          nameMedicinalProduct: "Mirror Public 100",
          internalMaterialCode: "MIR-1",
          productRecall: true,
        })
      );
      expect(created.productCode).toBe(productCode);

      const orgaRead = await waitForCondition(
        () => repoOn<OtherProduct>(orgaAdapter, OtherProduct).read(productCode),
        (read) => read.inventedName === "Mirror Public",
        { label: "orga mirror to receive orgb create" }
      );
      expect(orgaRead.productCode).toBe(productCode);
      expect(orgaRead.inventedName).toBe("Mirror Public");
      expect(orgaRead.internalMaterialCode).toBe("MIR-1");
      expect(orgaRead.productRecall).toBe(true);

      const orgcRead = await repoOn<OtherProduct>(
        orgcAdapter,
        OtherProduct
      ).read(productCode);
      expect(orgcRead.productCode).toBe(productCode);
      expect(orgcRead.inventedName).toBe("Mirror Public");
    });

    it("rejects orga writes, updates and deletes with AuthorizationError", async () => {
      const orgaRepo = repoOn<OtherProduct>(orgaAdapter, OtherProduct);
      await expect(
        orgaRepo.override(HEAVY_TIMEOUTS).create(
          new OtherProduct({
            productCode: generateGtin(),
            inventedName: "Should Fail",
            nameMedicinalProduct: "Should Fail",
          })
        )
      ).rejects.toThrow(AuthorizationError);

      const orgaRead = await orgaRepo.read(productCode);
      await expect(
        orgaRepo
          .override(HEAVY_TIMEOUTS)
          .update(new OtherProduct({ ...orgaRead, inventedName: "Hacked" }))
      ).rejects.toThrow(AuthorizationError);

      await expect(
        orgaRepo.override(HEAVY_TIMEOUTS).delete(productCode)
      ).rejects.toThrow(AuthorizationError);
    });

    it("reflects orgb updates in the orga mirror read", async () => {
      const orgbRepo = repoOn<OtherProduct>(orgbAdapter, OtherProduct);
      const read = await orgbRepo.read(productCode);
      await orgbRepo.override(HEAVY_TIMEOUTS).update(
        new OtherProduct({ ...read, inventedName: "Mirror Public Updated" })
      );
      const orgaRead = await waitForCondition(
        () => repoOn<OtherProduct>(orgaAdapter, OtherProduct).read(productCode),
        (read) => read.inventedName === "Mirror Public Updated",
        { label: "orga mirror to reflect orgb update" }
      );
      expect(orgaRead.inventedName).toBe("Mirror Public Updated");
    });

    it("supports bulk create and mirror query reads", async () => {
      const orgbRepo = repoOn<OtherProduct>(orgbAdapter, OtherProduct);
      const bulkIds = Array.from({ length: 3 }, () => generateGtin());
      await orgbRepo.override(HEAVY_TIMEOUTS).createAll(
        bulkIds.map((code, i) => {
          return new OtherProduct({
            productCode: code,
            inventedName: `Mirror Bulk ${i}`,
            nameMedicinalProduct: `Mirror Bulk Med ${i}`,
          });
        })
      );

      const orgaRepo = repoOn<OtherProduct>(orgaAdapter, OtherProduct);
      for (const code of bulkIds) {
        const read = await waitForCondition(
          () => orgaRepo.read(code),
          (record) => record.productCode === code,
          { label: `orga mirror to receive bulk record ${code}` }
        );
        expect(read.productCode).toBe(code);
      }

      const listed = await orgaRepo
        .override(HEAVY_TIMEOUTS)
        .listBy("inventedName", OrderDirection.ASC);
      expect(Array.isArray(listed)).toBe(true);
      const listedCodes = listed.map((l) => l.productCode);
      for (const code of bulkIds) {
        expect(listedCodes).toContain(code);
      }

      // cleanup
      await orgbRepo.override(HEAVY_TIMEOUTS).deleteAll(bulkIds);
    });

    it("orgb delete removes the public record and the orga mirror copy", async () => {
      const orgbRepo = repoOn<OtherProduct>(orgbAdapter, OtherProduct);
      await orgbRepo.override(HEAVY_TIMEOUTS).delete(productCode);

      await expect(
        repoOn<OtherProduct>(orgbAdapter, OtherProduct).read(productCode)
      ).rejects.toThrow(NotFoundError);
      await expect(
        repoOn<OtherProduct>(orgaAdapter, OtherProduct).read(productCode)
      ).rejects.toThrow(NotFoundError);
      await expect(
        repoOn<OtherProduct>(orgcAdapter, OtherProduct).read(productCode)
      ).rejects.toThrow(NotFoundError);

      // No stale mirror document remains on the mirror organization peer
      const mirrorDocs = await couchDocs("orga", "mirror-collection");
      expect(mirrorDocs.some((id) => id.includes(productCode))).toBe(false);
    });
  });

  describe("Fully shared data mirror flow (OtherProductShared)", () => {
    const orgbProductCode = generateGtin();
    const orgcProductCode = generateGtin();

    it("orgb writes shared product: owner reads, orga reads mirror, third org cannot read", async () => {
      const orgbRepo = repoOn<OtherProductShared>(
        orgbAdapter,
        OtherProductShared
      );
      const created = await orgbRepo.override(HEAVY_TIMEOUTS).create(
        new OtherProductShared({
          productCode: orgbProductCode,
          inventedName: "Mirror Shared",
          nameMedicinalProduct: "Mirror Shared 200",
          internalMaterialCode: "MSH-1",
          strengths: [
            {
              productCode: orgbProductCode,
              strength: "200mg",
              substance: "Aspirin",
            },
          ],
          markets: [
            {
              productCode: orgbProductCode,
              marketId: "PT",
              nationalCode: "PT",
              mahName: "MAH PT",
            },
          ],
        })
      );
      expect(created.productCode).toBe(orgbProductCode);

      const orgbRead = await orgbRepo.read(orgbProductCode);
      expect(orgbRead.inventedName).toBe("Mirror Shared");
      expect(orgbRead.ownedBy).toBe("OrgbMSP");

      // Orga is mirror reader: routed to mirror-collection
      const orgaRead = await waitForCondition(
        () =>
          repoOn<OtherProductShared>(orgaAdapter, OtherProductShared).read(
            orgbProductCode
          ),
        (read) => read.inventedName === "Mirror Shared",
        { label: "orga mirror to receive orgb shared create" }
      );
      expect(orgaRead.productCode).toBe(orgbProductCode);
      expect(orgaRead.inventedName).toBe("Mirror Shared");

      // Third org (orgc) is neither owner nor mirror: cannot read shared data
      await expect(
        repoOn<OtherProductShared>(orgcAdapter, OtherProductShared).read(
          orgbProductCode
        )
      ).rejects.toThrow(NotFoundError);

      // Collection policy proof: orgb shared collection holds the doc;
      // orgc's own collection does not.
      const orgbSharedDocs = await couchDocs(
        "orgb",
        "decaf-namespaceOrgbMSP"
      );
      expect(orgbSharedDocs.some((id) => id.includes(orgbProductCode))).toBe(
        true
      );
      const orgcSharedDocs = await couchDocs(
        "orgc",
        "decaf-namespaceOrgcMSP"
      );
      expect(orgcSharedDocs.some((id) => id.includes(orgbProductCode))).toBe(
        false
      );
    });

    it("rejects orga writes to shared mirrored models", async () => {
      const orgaRepo = repoOn<OtherProductShared>(
        orgaAdapter,
        OtherProductShared
      );
      await expect(
        orgaRepo.override(HEAVY_TIMEOUTS).create(
          new OtherProductShared({
            productCode: generateGtin(),
            inventedName: "Orga Write",
            nameMedicinalProduct: "Orga Write",
          })
        )
      ).rejects.toThrow(AuthorizationError);
    });

    it("orgc writes its own shared product and orga reads it through the mirror", async () => {
      const orgcRepo = repoOn<OtherProductShared>(
        orgcAdapter,
        OtherProductShared
      );
      const created = await orgcRepo.override(HEAVY_TIMEOUTS).create(
        new OtherProductShared({
          productCode: orgcProductCode,
          inventedName: "Orgc Shared",
          nameMedicinalProduct: "Orgc Shared 300",
        })
      );
      expect(created.productCode).toBe(orgcProductCode);
      expect(created.ownedBy).toBe("OrgcMSP");

      const orgaRead = await waitForCondition(
        () =>
          repoOn<OtherProductShared>(orgaAdapter, OtherProductShared).read(
            orgcProductCode
          ),
        (read) => read.inventedName === "Orgc Shared",
        { label: "orga mirror to receive orgc shared create" }
      );
      expect(orgaRead.productCode).toBe(orgcProductCode);
      expect(orgaRead.inventedName).toBe("Orgc Shared");

      // orgb (non-owner, non-mirror) cannot read orgc's shared data
      await expect(
        repoOn<OtherProductShared>(orgbAdapter, OtherProductShared).read(
          orgcProductCode
        )
      ).rejects.toThrow(NotFoundError);
    });

    it("orgb update to mirrored shared product is visible to orga and history mirror is created", async () => {
      const orgbRepo = repoOn<OtherProductShared>(
        orgbAdapter,
        OtherProductShared
      );
      const read = await orgbRepo.read(orgbProductCode);
      const updated = await orgbRepo.override(HEAVY_TIMEOUTS).update(
        new OtherProductShared({ ...read, inventedName: "Mirror Shared Upd" })
      );
      expect(updated.version).toBe(2);

      const orgaRead = await waitForCondition(
        () =>
          repoOn<OtherProductShared>(orgaAdapter, OtherProductShared).read(
            orgbProductCode
          ),
        (read) => read.inventedName === "Mirror Shared Upd",
        { label: "orga mirror to reflect orgb shared update" }
      );
      expect(orgaRead.inventedName).toBe("Mirror Shared Upd");

      // History mirror on orga peer receives the history copy
      const historyIds = await waitForCondition(
        () => couchDocs("orga", "ptp-history-mirror"),
        (ids) =>
          ids.some(
            (id) =>
              id.includes(orgbProductCode) &&
              id.includes("other_product_shared")
          ),
        { label: "orga history mirror to receive orgb update" }
      );
      expect(
        historyIds.some(
          (id) =>
            id.includes(orgbProductCode) &&
            id.includes("other_product_shared")
        )
      ).toBe(true);
    });

    it("orgb delete removes shared product and mirror copy for orga", async () => {
      const orgbRepo = repoOn<OtherProductShared>(
        orgbAdapter,
        OtherProductShared
      );
      await orgbRepo.override(HEAVY_TIMEOUTS).delete(orgbProductCode);
      await expect(orgbRepo.read(orgbProductCode)).rejects.toThrow(
        NotFoundError
      );
      await expect(
        repoOn<OtherProductShared>(orgaAdapter, OtherProductShared).read(
          orgbProductCode
        )
      ).rejects.toThrow(NotFoundError);

      const mirrorDocs = await waitForCondition(
        () => couchDocs("orga", "mirror-collection"),
        (ids) => !ids.some((id) => id.includes(orgbProductCode)),
        { label: "orga mirror copy of deleted shared product to be removed" }
      );
      expect(mirrorDocs.some((id) => id.includes(orgbProductCode))).toBe(false);

      // cleanup orgc product
      await repoOn<OtherProductShared>(orgcAdapter, OtherProductShared)
        .override(HEAVY_TIMEOUTS)
        .delete(orgcProductCode);
    });
  });

  describe("Private segregated data (SegregatedPrivateDocument)", () => {
    const docId = uniqueId("seg-priv");

    it("owner full lifecycle; other organizations cannot read private fields", async () => {
      const orgbRepo = repoOn<SegregatedPrivateDocument>(
        orgbAdapter,
        SegregatedPrivateDocument
      );
      const created = await orgbRepo.override(HEAVY_TIMEOUTS).create(
        new SegregatedPrivateDocument({
          id: docId,
          title: "Private Document",
          privateNoteA: "private-a",
          privateNoteB: "private-b",
        })
      );
      expect(created.id).toBe(docId);
      expect(created.privateNoteA).toBe("private-a");
      expect(created.privateNoteB).toBe("private-b");

      const updated = await orgbRepo.override(HEAVY_TIMEOUTS).update(
        new SegregatedPrivateDocument({
          ...created,
          title: "Private Document Updated",
          privateNoteA: "private-a-2",
          privateNoteB: "private-b-2",
        })
      );
      expect(updated.privateNoteA).toBe("private-a-2");

      const read = await orgbRepo.read(docId);
      expect(read.title).toBe("Private Document Updated");
      expect(read.privateNoteA).toBe("private-a-2");
      expect(read.privateNoteB).toBe("private-b-2");

      // Private data lives in the owner's private collections only
      const orgbA = await couchDocs(
        "orgb",
        "segregatedPrivateCollectionAOrgbMSP"
      );
      const orgbB = await couchDocs(
        "orgb",
        "segregatedPrivateCollectionBOrgbMSP"
      );
      expect(orgbA.some((id) => id.includes(docId))).toBe(true);
      expect(orgbB.some((id) => id.includes(docId))).toBe(true);

      // Another org cannot read private fields
      let orgcRead: any;
      try {
        orgcRead = await repoOn<SegregatedPrivateDocument>(
          orgcAdapter,
          SegregatedPrivateDocument
        ).read(docId);
      } catch {
        orgcRead = undefined;
      }
      if (orgcRead) {
        expect(orgcRead.privateNoteA).toBeUndefined();
        expect(orgcRead.privateNoteB).toBeUndefined();
      }

      // Main org (orga) is not a private collection member: no private fields
      let orgaRead: any;
      try {
        orgaRead = await repoOn<SegregatedPrivateDocument>(
          orgaAdapter,
          SegregatedPrivateDocument
        ).read(docId);
      } catch {
        orgaRead = undefined;
      }
      if (orgaRead) {
        expect(orgaRead.privateNoteA).toBeUndefined();
        expect(orgaRead.privateNoteB).toBeUndefined();
      }

      // Private collection is not replicated onto orgc's peer
      const orgcA = await couchDocs(
        "orgc",
        "segregatedPrivateCollectionAOrgbMSP"
      );
      expect(orgcA).toEqual([]);

      await orgbRepo.override(HEAVY_TIMEOUTS).delete(docId);
      await expect(orgbRepo.read(docId)).rejects.toThrow(NotFoundError);
    });
  });

  describe("Shared segregated data (SegregatedSharedDocument)", () => {
    const docId = uniqueId("seg-shared");

    it("owner writes shared fields; main org reads; third org cannot read shared fields", async () => {
      const orgbRepo = repoOn<SegregatedSharedDocument>(
        orgbAdapter,
        SegregatedSharedDocument
      );
      const created = await orgbRepo.override(HEAVY_TIMEOUTS).create(
        new SegregatedSharedDocument({
          id: docId,
          name: "Shared Case",
          sharedNoteA: "shared-a",
          sharedNoteB: "shared-b",
        })
      );
      expect(created.id).toBe(docId);
      expect(created.sharedNoteA).toBe("shared-a");
      expect(created.sharedNoteB).toBe("shared-b");

      const ownerRead = await orgbRepo.read(docId);
      expect(ownerRead.sharedNoteA).toBe("shared-a");
      expect(ownerRead.sharedNoteB).toBe("shared-b");

      // Shared collections live on owner peer and include main org in policy
      const orgbA = await couchDocs(
        "orgb",
        "segregatedSharedCollectionAOrgbMSP"
      );
      const orgbB = await couchDocs(
        "orgb",
        "segregatedSharedCollectionBOrgbMSP"
      );
      expect(orgbA.some((id) => id.includes(docId))).toBe(true);
      expect(orgbB.some((id) => id.includes(docId))).toBe(true);

      // Third org cannot access shared fields
      let orgcRead: any;
      try {
        orgcRead = await repoOn<SegregatedSharedDocument>(
          orgcAdapter,
          SegregatedSharedDocument
        ).read(docId);
      } catch {
        orgcRead = undefined;
      }
      if (orgcRead) {
        expect(orgcRead.sharedNoteA).toBeUndefined();
        expect(orgcRead.sharedNoteB).toBeUndefined();
      }
      const orgcA = await couchDocs(
        "orgc",
        "segregatedSharedCollectionAOrgcMSP"
      );
      expect(orgcA.some((id) => id.includes(docId))).toBe(false);

      // Main org (orga) is a member of the shared collection policy
      const mainRead = await repoOn<SegregatedSharedDocument>(
        orgaAdapter,
        SegregatedSharedDocument
      ).read(docId);
      expect(mainRead.sharedNoteA).toBe("shared-a");
      expect(mainRead.sharedNoteB).toBe("shared-b");

      const updated = await orgbRepo.override(HEAVY_TIMEOUTS).update(
        new SegregatedSharedDocument({
          ...ownerRead,
          name: "Shared Case Updated",
          sharedNoteA: "shared-a-2",
          sharedNoteB: "shared-b-2",
        })
      );
      expect(updated.sharedNoteA).toBe("shared-a-2");

      await orgbRepo.override(HEAVY_TIMEOUTS).delete(docId);
      await expect(orgbRepo.read(docId)).rejects.toThrow(NotFoundError);
    });
  });

  describe("Other mirror flows: Leaflet, OtherAudit, OtherBatchShared", () => {
    it("Leaflet: orgb writes shared+mirrored leaflet, orga reads mirror, orgc cannot, orga write rejected", async () => {
      const leafletRepoOrgB = repoOn<OtherLeaflet>(
        orgbAdapter,
        OtherLeaflet
      );
      const productCode = generateGtin();
      const batchNumber = `B-${getBatch()}`;
      const leafletType = "leaflet";
      const lang = "en";
      const epiMarket = "EU";
      const id = `${productCode}:${batchNumber}:${leafletType}:${lang}:${epiMarket}`;

      const created = await leafletRepoOrgB.override(HEAVY_TIMEOUTS).create(
        new OtherLeaflet({
          id,
          productCode,
          batchNumber,
          leafletType,
          lang,
          epiMarket,
          xmlFileContent: new OtherLeafletFile({
            leafletId: id,
            fileName: `${productCode}-xml.xml`,
            fileContent: "<xml/>",
          }),
          otherFilesContent: [],
        })
      );
      expect(created.id).toBe(id);

      const orgaRead = await repoOn<OtherLeaflet>(
        orgaAdapter,
        OtherLeaflet
      ).read(id);
      expect(orgaRead.productCode).toBe(productCode);

      await expect(
        repoOn<OtherLeaflet>(orgcAdapter, OtherLeaflet).read(id)
      ).rejects.toThrow(NotFoundError);

      const orgaReadForUpdate = await repoOn<OtherLeaflet>(
        orgaAdapter,
        OtherLeaflet
      ).read(id);
      await expect(
        repoOn<OtherLeaflet>(orgaAdapter, OtherLeaflet)
          .override(HEAVY_TIMEOUTS)
          .update(new OtherLeaflet({ ...orgaReadForUpdate, lang: "pt" }))
      ).rejects.toThrow(AuthorizationError);

      await leafletRepoOrgB.override(HEAVY_TIMEOUTS).delete(id);
      await expect(
        repoOn<OtherLeaflet>(orgaAdapter, OtherLeaflet).read(id)
      ).rejects.toThrow(NotFoundError);
    });

    it("OtherAudit: orgb generated audit is readable by orga through mirroring", async () => {
      const orgbShared = repoOn<OtherProductShared>(
        orgbAdapter,
        OtherProductShared
      );
      const productCode = generateGtin();
      await orgbShared.override(HEAVY_TIMEOUTS).create(
        new OtherProductShared({
          productCode,
          inventedName: "Audit Mirror",
          nameMedicinalProduct: "Audit Mirror Med",
        })
      );

      const orgbAudits = await repoOn<OtherAudit>(
        orgbAdapter,
        OtherAudit
      )
        .override(HEAVY_TIMEOUTS)
        .select()
        .where(Condition.attribute<OtherAudit>("model").eq("other_product_shared"))
        .execute();
      const matching = orgbAudits.find(
        (a) =>
          a.recordId === productCode ||
          JSON.stringify(a.diffs || {}).includes(productCode)
      );
      expect(matching).toBeDefined();

      const orgaAudit = await repoOn<OtherAudit>(
        orgaAdapter,
        OtherAudit
      ).read(matching!.id);
      expect(orgaAudit.id).toBe(matching!.id);
      expect(orgaAudit.model).toBe("other_product_shared");

      await orgbShared.override(HEAVY_TIMEOUTS).delete(productCode);
    });

    it("OtherBatchShared mirror flow: orgb writes, orga reads mirror, orgc cannot, DELETE blocked", async () => {
      const orgbRepo = repoOn<OtherBatchShared>(
        orgbAdapter,
        OtherBatchShared
      );
      const productCode = generateGtin();
      const batchNumber = getBatch();
      const id = `${productCode}:${batchNumber}`;
      const created = await orgbRepo.override(HEAVY_TIMEOUTS).create(
        new OtherBatchShared({
          productCode,
          batchNumber,
          expiryDate: new Date("2031-01-01T00:00:00.000Z"),
        })
      );
      expect(created.id).toBe(id);

      const orgaRead = await repoOn<OtherBatchShared>(
        orgaAdapter,
        OtherBatchShared
      ).read(id);
      expect(orgaRead.id).toBe(id);

      await expect(
        repoOn<OtherBatchShared>(orgcAdapter, OtherBatchShared).read(id)
      ).rejects.toThrow(NotFoundError);

      await expect(
        orgbRepo.override(HEAVY_TIMEOUTS).delete(id)
      ).rejects.toThrow();
    });
  });
});
