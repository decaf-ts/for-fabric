import { it } from "@decaf-ts/for-testing";
import fs from "fs";
import os from "os";
import path from "path";
import { execSync } from "child_process";
import { Model, ModelArg, model, required } from "@decaf-ts/decorator-validation";
import { uses } from "@decaf-ts/decoration";
import {
  BaseModel,
  defaultQueryAttr,
  index,
  OrderDirection,
  pk,
  table,
  view,
} from "@decaf-ts/core";
import { count } from "@decaf-ts/for-couchdb";
import { Logging } from "@decaf-ts/logging";
import {
  extractCollections,
  writeCollectionDesignDocs,
  writeCollections,
  privateCollectionFor,
  sharedCollectionFor,
} from "../../src/client/collections";
import {
  generateModelDesignDocs,
  generateModelIndexes,
  readModelFolders,
  writeDesignDocs,
  writeIndexes,
} from "../../src/client/indexes";
import { FabricFlavour } from "../../src/shared/constants";
import { OtherProduct } from "../../src/contract/models/OtherProduct";
import { OtherProductShared } from "../../src/contract/models/OtherProductShared";
import { OtherBatchShared } from "../../src/contract/models/OtherBatchShared";
import { OtherLeaflet } from "../../src/contract/models/OtherLeaflet";
import { OtherAudit } from "../../src/contract/models/OtherAudit";
import { History } from "../../src/contract/models/History";
import {
  SegregatedPrivateDocument,
  SegregatedSharedDocument,
} from "../../src/contract/models/SegregatedDocument";
import { generateGtin } from "../../src/contract/models/gtin";
import {
  createOrgAdapter,
  HEAVY_TIMEOUTS,
  PROJECT_ROOT,
  repoFor,
} from "./fabric.helpers";

jest.setTimeout(180000);

const logger = Logging.for("e2e-collections");

@uses(FabricFlavour)
@table("e2e_view_aggregate_model")
@model()
class E2EViewAggregateModel extends BaseModel {
  @pk({ type: String })
  id!: string;

  @required()
  @view({ name: "by_status", ddoc: "e2e_view_ddoc" })
  @count({ name: "count_status", ddoc: "e2e_agg_ddoc" })
  status!: string;

  @required()
  @index([OrderDirection.ASC, OrderDirection.DSC])
  value!: number;

  constructor(arg?: ModelArg<E2EViewAggregateModel>) {
    super(arg);
  }
}

@uses(FabricFlavour)
@table("e2e_default_query_model")
@model()
class E2EDefaultQueryModel extends BaseModel {
  @pk({ type: String })
  code!: string;

  @defaultQueryAttr()
  @index([OrderDirection.ASC, OrderDirection.DSC])
  name!: string;

  constructor(arg?: ModelArg<E2EDefaultQueryModel>) {
    super(arg);
  }
}

describe("for-fabric E2E: collections and index generation", () => {
  it("reads and dedupes all model constructors from lib/cjs/contract/models", async () => {
    const models = await readModelFolders(
      path.join(PROJECT_ROOT, "lib/cjs/contract/models")
    );
    const names = models.map((m) => m.name);
    expect(new Set(models).size).toBe(models.length);
    for (const expected of [
      "OtherProduct",
      "OtherProductShared",
      "OtherBatchShared",
      "Leaflet",
      "OtherLeafletFile",
      "OtherMarket",
      "OtherProductImage",
      "OtherProductStrength",
      "OtherAudit",
      "Audit",
      "Product",
      "ProductStrength",
      "Batch",
      "Market",
      "History",
      "SegregatedPrivateDocument",
      "SegregatedSharedDocument",
    ]) {
      expect(names).toContain(expected);
    }
  });

  it("extracts shared + mirror collections for OtherProductShared", async () => {
    const { privates, shared } = await extractCollections(
      OtherProductShared,
      ["OrgbMSP", "OrgaMSP"],
      { sharedCols: { requiredPeerCount: 1, maxPeerCount: 2 } },
      true
    );

    expect(shared).toHaveLength(1);
    expect(shared[0].name).toBe("decaf-namespaceOrgbMSP");
    expect(shared[0].policy).toBe("OR('OrgbMSP.member','OrgaMSP.member')");
    expect(shared[0].requiredPeerCount).toBe(1);
    expect(shared[0].maxPeerCount).toBe(2);
    expect(shared[0].memberOnlyRead).toBe(true);
    expect(shared[0].memberOnlyWrite).toBe(true);
    expect(shared[0].endorsementPolicy?.signaturePolicy).toBe(
      "AND('OrgbMSP.peer','OrgaMSP.peer')"
    );

    const mirror = privates.find((c) => c.name === "mirror-collection");
    expect(mirror).toBeDefined();
    expect(mirror!.policy).toBe("OR('OrgaMSP.member')");
    expect(mirror!.endorsementPolicy?.signaturePolicy).toBe("OR('OrgaMSP.peer')");
  });

  it("extracts owner-only private collections for SegregatedPrivateDocument", async () => {
    const { privates, shared } = await extractCollections(
      SegregatedPrivateDocument,
      ["OrgbMSP", "OrgaMSP"],
      {},
      false
    );
    expect(shared).toHaveLength(0);
    const names = privates.map((c) => c.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "segregatedPrivateCollectionAOrgbMSP",
        "segregatedPrivateCollectionBOrgbMSP",
      ])
    );
    for (const privateCol of privates) {
      expect(privateCol.policy).toBe("OR('OrgbMSP.member')");
      expect(privateCol.endorsementPolicy?.signaturePolicy).toBe(
        "OR('OrgbMSP.peer')"
      );
      expect(privateCol.memberOnlyRead).toBe(true);
      expect(privateCol.memberOnlyWrite).toBe(false);
    }
  });

  it("extracts owner+main shared collections for SegregatedSharedDocument", async () => {
    const { shared } = await extractCollections(
      SegregatedSharedDocument,
      ["OrgbMSP", "OrgaMSP"],
      {},
      false
    );
    const names = shared.map((c) => c.name);
    expect(names).toEqual([
      "segregatedSharedCollectionAOrgbMSP",
      "segregatedSharedCollectionBOrgbMSP",
    ]);
    for (const col of shared) {
      expect(col.policy).toBe("OR('OrgbMSP.member','OrgaMSP.member')");
      expect(col.endorsementPolicy?.signaturePolicy).toBe(
        "AND('OrgbMSP.peer','OrgaMSP.peer')"
      );
    }
  });

  it("supports ownerOverride when extracting collections", async () => {
    const { shared, privates } = await extractCollections(
      SegregatedSharedDocument,
      ["OrgbMSP", "OrgaMSP"],
      {},
      false,
      "OrgbMSP"
    );
    // Owner override swaps the policy owner to the main MSP while keeping the
    // collection name suffix tied to the original msp ordering.
    for (const col of shared) {
      expect(col.policy).toContain("OrgaMSP.member");
    }
    expect(privates).toBeDefined();
  });

  it("extracts mirror collections for History, OtherAudit, OtherProduct, OtherLeaflet, OtherBatchShared", async () => {
    const history = await extractCollections(
      History,
      ["OrgbMSP", "OrgaMSP"],
      {},
      true
    );
    expect(
      [...history.privates, ...history.shared].some(
        (c) => c.name === "ptp-history-mirror"
      )
    ).toBe(true);
    expect(history.shared[0].name).toBe("ptp-historyOrgbMSP");

    for (const model of [
      OtherProduct,
      OtherAudit,
      OtherLeaflet,
      OtherBatchShared,
    ]) {
      const cols = await extractCollections(
        model,
        ["OrgbMSP", "OrgaMSP"],
        {},
        true
      );
      expect(
        cols.privates.some((c) => c.name === "mirror-collection")
      ).toBe(true);
    }
  });

  it("builds policy helper definitions", () => {
    const priv = privateCollectionFor("OrgbMSP", "colA", 0, 0, 0, true, false);
    expect(priv.policy).toBe("OR('OrgbMSP.member')");
    const shared = sharedCollectionFor(
      ["OrgbMSP", "OrgaMSP"],
      "colB",
      1,
      2
    );
    expect(shared.policy).toBe("OR('OrgbMSP.member','OrgaMSP.member')");
    expect(shared.requiredPeerCount).toBe(1);
    expect(shared.maxPeerCount).toBe(2);
  });

  it("generates model indexes with pk tie-breakers and design docs for views/aggregates", () => {
    const indexes = generateModelIndexes(OtherProductShared, logger);
    expect(indexes.length).toBeGreaterThan(0);
    const inventedAsc = indexes.find(
      (i: any) =>
        i.name.includes("other_product_shared") &&
        i.name.includes("inventedName") &&
        i.name.includes("defaultQuery") &&
        i.name.includes("asc")
    );
    expect(inventedAsc).toBeDefined();
    const fields = (inventedAsc as any).index.fields;
    expect(fields).toEqual(
      expect.arrayContaining([{ inventedName: "asc" }])
    );
    expect(fields[fields.length - 1]).toEqual(
      expect.objectContaining({ productCode: expect.any(String) })
    );

    const viewIndexes = generateModelIndexes(E2EViewAggregateModel, logger);
    expect(
      viewIndexes.some((i) => i.name === "e2e_view_aggregate_model_id_asc_index")
    ).toBe(true);

    const designDocs = generateModelDesignDocs(E2EViewAggregateModel);
    expect(designDocs.length).toBeGreaterThan(0);
    expect(
      designDocs.every(
        (doc) => typeof doc._id === "string" && doc._id.startsWith("_design/")
      )
    ).toBe(true);

    const defaultQueryIndexes = generateModelIndexes(
      E2EDefaultQueryModel,
      logger
    );
    expect(defaultQueryIndexes.length).toBeGreaterThan(0);
    expect(
      defaultQueryIndexes.some((i) => i.name.includes("defaultQuery"))
    ).toBe(true);
  });

  it("writes META-INF collections_config, indexes and design docs for deployment", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "fabric-e2e-meta-"));
    try {
      const { privates, shared } = await extractCollections(
        OtherProductShared,
        ["OrgbMSP", "OrgaMSP"],
        {},
        true
      );
      writeCollections([...privates, ...shared], tmpDir);
      const configPath = path.join(
        tmpDir,
        "META-INF",
        "collections_config.json"
      );
      expect(fs.existsSync(configPath)).toBe(true);
      const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
      expect(parsed.some((c: any) => c.name === "mirror-collection")).toBe(true);
      expect(parsed.some((c: any) => c.name === "decaf-namespaceOrgbMSP")).toBe(
        true
      );

      const indexes = generateModelIndexes(OtherProductShared, logger);
      writeIndexes(indexes, tmpDir);
      const indexDir = path.join(
        tmpDir,
        "META-INF",
        "statedb",
        "couchdb",
        "indexes"
      );
      expect(fs.existsSync(indexDir)).toBe(true);
      expect(fs.readdirSync(indexDir).length).toBe(indexes.length);

      writeIndexes(indexes, tmpDir, "decaf-namespaceOrgbMSP");
      const collectionIndexDir = path.join(
        tmpDir,
        "META-INF",
        "statedb",
        "couchdb",
        "collections",
        "decaf-namespaceOrgbMSP",
        "indexes"
      );
      expect(fs.readdirSync(collectionIndexDir).length).toBe(indexes.length);

      const designDocs = generateModelDesignDocs(E2EViewAggregateModel);
      writeCollectionDesignDocs(
        designDocs,
        tmpDir,
        "decaf-namespaceOrgbMSP"
      );
      const designDir = path.join(
        tmpDir,
        "META-INF",
        "statedb",
        "couchdb",
        "collections",
        "decaf-namespaceOrgbMSP",
        "design_docs"
      );
      expect(fs.readdirSync(designDir).length).toBeGreaterThan(0);

      const rootDesignDir = path.join(
        tmpDir,
        "META-INF",
        "statedb",
        "couchdb",
        "design_docs"
      );
      writeDesignDocs(designDocs, tmpDir);
      expect(fs.existsSync(rootDesignDir)).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("deployment produced collections_config and index META-INF for orgb", () => {
    const base = path.join(
      PROJECT_ROOT,
      "deployment/tests/infrastructure/storage/orgb/contracts/simple-chaincode/META-INF"
    );
    const configPath = path.join(base, "collections_config.json");
    expect(fs.existsSync(configPath)).toBe(true);
    const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
    const names = config.map((c: any) => c.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "mirror-collection",
        "decaf-namespaceOrgbMSP",
        "segregatedPrivateCollectionAOrgbMSP",
        "segregatedSharedCollectionAOrgbMSP",
        "ptp-historyOrgbMSP",
        "ptp-history-mirror",
      ])
    );
    const mirror = config.find((c: any) => c.name === "mirror-collection");
    expect(mirror.policy).toBe("OR('OrgaMSP.member')");
    const shared = config.find(
      (c: any) => c.name === "decaf-namespaceOrgbMSP"
    );
    expect(shared.policy).toBe("OR('OrgbMSP.member','OrgaMSP.member')");

    const indexesDir = path.join(base, "statedb", "couchdb", "indexes");
    expect(fs.existsSync(indexesDir)).toBe(true);
    const indexFiles = fs.readdirSync(indexesDir);
    expect(indexFiles.length).toBeGreaterThan(0);

    const collectionsDir = path.join(base, "statedb", "couchdb", "collections");
    const collectionDirs = fs.readdirSync(collectionsDir);
    expect(collectionDirs).toEqual(
      expect.arrayContaining([
        "decaf-namespaceOrgbMSP",
        "mirror-collection",
        "segregatedPrivateCollectionAOrgbMSP",
        "segregatedSharedCollectionAOrgbMSP",
      ])
    );
    const productIndexes = fs.readdirSync(
      path.join(collectionsDir, "decaf-namespaceOrgbMSP", "indexes")
    );
    expect(
      productIndexes.some((f) => f.includes("inventedName"))
    ).toBe(true);
  });

  it("runs the CLI extract-indexes and extract-collections scripts into a temp outDir", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "fabric-e2e-cli-"));
    try {
      const bin = path.join(PROJECT_ROOT, "node_modules/.bin/decaf");
      execSync(
        `${bin} fabric extract-indexes --folder ./lib/cjs/contract/models --outDir ${JSON.stringify(
          tmpDir
        )}`,
        { cwd: PROJECT_ROOT, stdio: "pipe", timeout: 120000 }
      );
      execSync(
        `${bin} fabric extract-collections --folder ./lib/cjs/contract/models --outDir ${JSON.stringify(
          tmpDir
        )} --mspIds '["OrgbMSP"]' --mainMspId OrgaMSP`,
        { cwd: PROJECT_ROOT, stdio: "pipe", timeout: 120000 }
      );
      const indexesDir = path.join(tmpDir, "META-INF/statedb/couchdb/indexes");
      expect(fs.existsSync(indexesDir)).toBe(true);
      expect(fs.readdirSync(indexesDir).length).toBeGreaterThan(0);
      const collectionsConfig = path.join(
        tmpDir,
        "META-INF/collections_config.json"
      );
      expect(fs.existsSync(collectionsConfig)).toBe(true);
      const cfg = JSON.parse(fs.readFileSync(collectionsConfig, "utf8"));
      expect(cfg.some((c: any) => c.name === "mirror-collection")).toBe(true);
      expect(cfg.some((c: any) => c.name === "decaf-namespaceOrgbMSP")).toBe(
        true
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("queries generated index fields against live CouchDB state", async () => {
    const adapter = await createOrgAdapter("orgb");
    try {
      const repo = repoFor(adapter, OtherProductShared);
      const codes = Array.from({ length: 4 }, () => generateGtin()).sort();
      const created = await repo.override(HEAVY_TIMEOUTS).createAll(
        codes.map((code, i) =>
          new OtherProductShared({
            productCode: code,
            inventedName: `indexed-name-${i}`,
            nameMedicinalProduct: `indexed-med-${i % 2}`,
          })
        )
      );
      expect(created).toHaveLength(4);

      const asc = await repo
        .override(HEAVY_TIMEOUTS)
        .listBy("productCode", OrderDirection.ASC);
      const ascCodes = asc.map((p) => p.productCode);
      expect(ascCodes).toEqual([...ascCodes].sort());

      const page = await repo
        .override(HEAVY_TIMEOUTS)
        .paginateBy("productCode", OrderDirection.ASC, {
          offset: 1,
          limit: 2,
        });
      expect(page.data).toHaveLength(2);
      expect(page.data.map((p) => p.productCode)).toEqual(
        ascCodes.slice(0, 2)
      );

      const count = await repo.override(HEAVY_TIMEOUTS).countOf();
      expect(count).toBeGreaterThanOrEqual(4);

      const grouped = await repo
        .override(HEAVY_TIMEOUTS)
        .groupOf("nameMedicinalProduct");
      expect(Object.keys(grouped)).toEqual(
        expect.arrayContaining(["indexed-med-0", "indexed-med-1"])
      );

      await repo.override(HEAVY_TIMEOUTS).deleteAll(codes);
    } finally {
      await adapter.shutdown();
    }
  });
});
