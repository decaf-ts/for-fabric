import { it } from "@decaf-ts/for-testing";
import { execSync } from "child_process";
import fs from "fs";
import path from "path";
import { Repository } from "@decaf-ts/core";
import { E2eConfig } from "./e2e.config";
import { OtherProduct } from "../../src/contract/trackedModels/OtherProduct";
import { generateGtin } from "../../src/contract/models/gtin";
import { ensureLocalPortForwards } from "../docker-host";

jest.setTimeout(120000);

describe("for-fabric infrastructure smoke (orgb -> deployed contract)", () => {
  let adapter: Awaited<ReturnType<typeof E2eConfig.adapterFactory>>;
  let repository: Repository<OtherProduct, any>;

  beforeAll(async () => {
    await ensureLocalPortForwards([7210, 7250]);

    const dataDir = path.resolve(__dirname, "../../docker/docker-data/orgb");
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.mkdirSync(dataDir, { recursive: true });
    execSync(`docker cp orgb-ca:/etc/hyperledger/client/. ${dataDir}`, {
      stdio: "inherit",
    });

    const tlsMspDir = path.join(dataDir, "admin/tls/msp");
    const chain = ["tlsintermediatecerts", "tlscacerts"]
      .flatMap((dir) =>
        fs
          .readdirSync(path.join(tlsMspDir, dir))
          .map((file) => fs.readFileSync(path.join(tlsMspDir, dir, file)))
      )
      .join("\n");
    const tlsChainFile = path.join(dataDir, "tls-chain.pem");
    fs.writeFileSync(tlsChainFile, chain);

    adapter = await E2eConfig.adapterFactory({
      cryptoPath: dataDir,
      keyCertOrDirectoryPath: path.join(dataDir, "admin/ca/msp/keystore"),
      certCertOrDirectoryPath: path.join(dataDir, "admin/ca/msp/signcerts"),
      tlsCert: tlsChainFile,
      peerEndpoint: "localhost:7250",
      peerHostAlias: "localhost",
      chaincodeName: "simple-chaincode",
      ca: "orgb-ca",
      mspId: "OrgbMSP",
      channel: "simple-channel",
    });
    repository = Repository.forModel(OtherProduct);
  });

  afterAll(async () => {
    await adapter?.shutdown?.();
  });

  it("creates and reads an OtherProduct on the deployed contract", async () => {
    const productCode = generateGtin();
    const created = await repository
      .override({
        endorseTimeout: 60,
        evaluateTimeout: 60,
        submitTimeout: 60,
        commitTimeout: 240,
      })
      .create(
        new OtherProduct({
          productCode,
          inventedName: "smoke test",
          nameMedicinalProduct: "smoke product",
          productRecall: false,
        })
      );

    expect(created).toBeDefined();
    expect(created.productCode).toEqual(productCode);

    const read = await repository.read(productCode);
    expect(read).toBeDefined();
    expect(read.productCode).toEqual(productCode);
  });
});
