import { execSync } from "child_process";
import fs from "fs";
import path from "path";
import { Constructor } from "@decaf-ts/decoration";
import { Model } from "@decaf-ts/decorator-validation";
import { Adapter } from "@decaf-ts/core";
import { CAConfig, PeerConfig, FabricClientAdapter, FabricClientRepository } from "../../src/client";
import { ensureLocalPortForwards } from "../docker-host";

export const PROJECT_ROOT = path.resolve(__dirname, "../..");

export type OrgName = "orga" | "orgb" | "orgc";

type OrgMeta = {
  peerPort: number;
  caPort: number;
  couchPort: number;
  mspId: string;
  caName: string;
  dataDir: string;
  tlsFile: string;
};

const ORGS: Record<OrgName, OrgMeta> = {
  orga: {
    peerPort: 7050,
    caPort: 7010,
    couchPort: 7040,
    mspId: "OrgaMSP",
    caName: "orga-ca",
    dataDir: path.join(PROJECT_ROOT, "docker/docker-data"),
    tlsFile: "tls-ca-cert.pem",
  },
  orgb: {
    peerPort: 7250,
    caPort: 7210,
    couchPort: 7240,
    mspId: "OrgbMSP",
    caName: "orgb-ca",
    dataDir: path.join(PROJECT_ROOT, "docker/docker-data/orgb"),
    tlsFile: "tls-chain.pem",
  },
  orgc: {
    peerPort: 7150,
    caPort: 7110,
    couchPort: 7140,
    mspId: "OrgcMSP",
    caName: "orgc-ca",
    dataDir: path.join(PROJECT_ROOT, "docker/docker-data/orgc"),
    tlsFile: "tls-chain.pem",
  },
};

const preparedCrypto = new Set<OrgName>();

function buildTlsChain(dataDir: string) {
  const tlsMspDir = path.join(dataDir, "admin/tls/msp");
  const chain = ["tlsintermediatecerts", "tlscacerts"]
    .flatMap((dir) =>
      fs
        .readdirSync(path.join(tlsMspDir, dir))
        .map((file) => fs.readFileSync(path.join(tlsMspDir, dir, file)))
    )
    .join("\n");
  fs.writeFileSync(path.join(dataDir, "tls-chain.pem"), chain);
}

export function ensureOrgCrypto(org: OrgName): string {
  const meta = ORGS[org];
  if (preparedCrypto.has(org)) return meta.dataDir;

  if (org === "orga") {
    if (!fs.existsSync(path.join(meta.dataDir, "tls-ca-cert.pem"))) {
      fs.mkdirSync(meta.dataDir, { recursive: true });
      execSync(`docker cp orga-ca:/etc/hyperledger/client/. ${meta.dataDir}`, {
        stdio: "ignore",
      });
      const tlsMspDir = path.join(meta.dataDir, "admin/tls/msp");
      const chain = ["tlsintermediatecerts", "tlscacerts"]
        .flatMap((dir) =>
          fs
            .readdirSync(path.join(tlsMspDir, dir))
            .map((file) => fs.readFileSync(path.join(tlsMspDir, dir, file)))
        )
        .join("\n");
      fs.writeFileSync(path.join(meta.dataDir, "tls-ca-cert.pem"), chain);
    }
    preparedCrypto.add(org);
    return meta.dataDir;
  }

  fs.rmSync(meta.dataDir, { recursive: true, force: true });
  fs.mkdirSync(meta.dataDir, { recursive: true });
  execSync(`docker cp ${org}-ca:/etc/hyperledger/client/. ${meta.dataDir}`, {
    stdio: "ignore",
  });
  buildTlsChain(meta.dataDir);
  preparedCrypto.add(org);
  return meta.dataDir;
}

export function peerConfigFor(org: OrgName, overrides: Partial<PeerConfig> = {}): PeerConfig {
  const meta = ORGS[org];
  const dataDir = ensureOrgCrypto(org);
  return {
    cryptoPath: dataDir,
    keyCertOrDirectoryPath: path.join(dataDir, "admin/ca/msp/keystore"),
    certCertOrDirectoryPath: path.join(dataDir, "admin/ca/msp/signcerts"),
    tlsCert: path.join(dataDir, meta.tlsFile),
    peerEndpoint: `localhost:${meta.peerPort}`,
    peerHostAlias: "localhost",
    chaincodeName: process.env.FABRIC_CHAINCODE_NAME || "simple-chaincode",
    ca: meta.caName,
    mspId: meta.mspId,
    channel: process.env.FABRIC_CHANNEL || "simple-channel",
    evaluateTimeout: 60,
    endorseTimeout: 120,
    submitTimeout: 60,
    commitTimeout: 300,
    ...overrides,
  };
}

export function caConfigFor(org: OrgName): CAConfig {
  const meta = ORGS[org];
  const dataDir = ensureOrgCrypto(org);
  return {
    url: `https://localhost:${meta.caPort}`,
    tls: {
      trustedRoots: [path.join(dataDir, meta.tlsFile)],
      verify: true,
    },
    caName: meta.caName,
    caCert: path.join(dataDir, "client/msp/signcerts"),
    caKey: path.join(dataDir, "client/msp/keystore"),
  };
}

export function couchUrlFor(org: OrgName): string {
  return `http://localhost:${ORGS[org].couchPort}`;
}

/**
 * Resolves the CouchDB database name Fabric uses for a private/shared
 * collection on a channel. Fabric escapes uppercase characters in the
 * collection name as `$<lowercase>` and prefixes the database with
 * `<channel>_<chaincode>$$p`.
 */
export function couchCollectionDbName(
  collection: string,
  channel: string = process.env.FABRIC_CHANNEL || "simple-channel",
  chaincode: string = process.env.FABRIC_CHAINCODE_NAME || "simple-chaincode"
): string {
  const encoded = collection.replace(/[A-Z]/g, (char) => `$${char.toLowerCase()}`);
  return `${channel}_${chaincode}$$p${encoded}`;
}

let adapterSeq = 0;

export async function createOrgAdapter(
  org: OrgName,
  overrides: Partial<PeerConfig> = {}
): Promise<FabricClientAdapter> {
  const meta = ORGS[org];
  await ensureLocalPortForwards([meta.peerPort, meta.caPort, meta.couchPort]);
  const adapter = new FabricClientAdapter(
    peerConfigFor(org, overrides),
    `e2e-${org}-${++adapterSeq}`
  );
  await adapter.initialize();
  Adapter.setCurrent(adapter.alias);
  return adapter;
}

export function repoFor<M extends Model>(
  adapter: FabricClientAdapter,
  clazz: Constructor<M>
): FabricClientRepository<M> {
  return new FabricClientRepository(adapter, clazz, true);
}

let idSeq = 0;
export function uniqueId(prefix: string): string {
  idSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${idSeq.toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;
}

export async function waitForCondition<T>(
  probe: () => Promise<T> | T,
  predicate: (value: T) => boolean,
  options: { timeoutMs?: number; intervalMs?: number; label?: string } = {}
): Promise<T> {
  const { timeoutMs = 20000, intervalMs = 250, label = "condition" } = options;
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  let lastValue: T | undefined;
  for (;;) {
    try {
      const value = await probe();
      lastValue = value;
      if (predicate(value)) return value;
    } catch (e) {
      lastError = e;
    }
    if (Date.now() >= deadline) {
      const detail = lastError
        ? `last error: ${String((lastError as any)?.message || lastError)}`
        : `last value: ${JSON.stringify(lastValue)}`;
      throw new Error(`Timed out waiting for ${label} (${detail})`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

export const HEAVY_TIMEOUTS = {
  evaluateTimeout: 90,
  endorseTimeout: 180,
  submitTimeout: 90,
  commitTimeout: 360,
};
