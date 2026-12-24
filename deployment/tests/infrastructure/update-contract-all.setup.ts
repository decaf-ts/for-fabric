import dotenv from "dotenv";
import fs from "fs";
import path from "path";
import { execSync } from "child_process";
import { convertToMS, generateMspId } from "../utils";
import {
  DeploymentOrchestrator,
  DeploymentStage,
  OrchestratorFactory,
} from "../../src/deployment";
import {
  FabricPeerLifecycleChaincodeCommandBuilder,
  PeerLifecycleChaincodeCommands,
} from "@decaf-ts/fabric-weaver";
import { Logger, Logging } from "@decaf-ts/logging";

jest.setTimeout(convertToMS(60));

const logger: Logger = Logging.for("Update Contract All Orgs");
const orchestrator: DeploymentOrchestrator = OrchestratorFactory.getOrchestrator();

const ENV_FILES = [".env.pla", ".env.onboard.orgb", ".env.onboard.orgc"];
const ADMIN_MSP_ENV = "CORE_PEER_MSPCONFIGPATH=/etc/hyperledger/fabric/admin/ca/msp";

type OrgDefinition = {
  envFile: string;
  orgName: string;
  mspId: string;
  peer0Port: string;
  ordererAddress: string;
  ordererPort: string;
  composePath: string;
  approveCaFile: string;
  contract: {
    name: string;
    port: string;
    image: string;
    version: string;
    maxRecvMsgSize: string;
    maxSendMsgSize: string;
  };
};

function loadOrg(envFile: string): OrgDefinition {
  const parsed = dotenv.parse(
    fs.readFileSync(path.join(__dirname, "../environment", envFile), "utf8")
  );
  const isPla = envFile === ".env.pla";
  const orgName = parsed.ORG_NAME;
  return {
    envFile,
    orgName,
    mspId: generateMspId(orgName.toLowerCase()),
    peer0Port: parsed.PEER0__PORT,
    ordererAddress: isPla
      ? `${orgName}-orderer-0`
      : parsed.PLA__ORDERER_ADDRESS,
    ordererPort: isPla ? parsed.ORDERER0__PORT : parsed.PLA__ORDERER_PORT,
    composePath: path.join(
      __dirname,
      isPla
        ? "../../docker/pla-docker-compose.yaml"
        : "../../docker/org-docker-compose.yaml"
    ),
    approveCaFile: isPla
      ? "/etc/hyperledger/shared/tls-cert.pem"
      : "/etc/hyperledger/fabric/orderer-tls.pem",
    contract: {
      name: parsed.CONTRACT__NAME,
      port: parsed.CONTRACT__PORT,
      image: parsed.CONTRACT__IMAGE,
      version: parsed.CONTRACT__VERSION,
      maxRecvMsgSize: parsed.CONTRACT__MAX_RECV_MSG_SIZE,
      maxSendMsgSize: parsed.CONTRACT__MAX_SEND_MSG_SIZE,
    },
  };
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractPackageIds(output: string, contractName: string): string[] {
  const regex = new RegExp(`${contractName}_ccaas:[a-f0-9]+`, "g");
  return output.match(regex) || [];
}

async function queryInstalled(
  peer: string,
  contractName: string
): Promise<string[]> {
  const builder = new FabricPeerLifecycleChaincodeCommandBuilder();
  const command = builder
    .setCommand(PeerLifecycleChaincodeCommands.QUERYINSTALLED)
    .build();
  const res = await orchestrator.exec(peer, command, [ADMIN_MSP_ENV]);
  return extractPackageIds(res.toString(), contractName);
}

describe("Update Contract All Orgs", () => {
  it("rebuilds and updates the deployed contract across all live orgs", async () => {
    const allOrgs = ENV_FILES.map(loadOrg);
    const liveOrgs: OrgDefinition[] = [];
    for (const org of allOrgs) {
      if (await orchestrator.isContainerRunning(`${org.orgName}-peer-0`)) {
        liveOrgs.push(org);
      }
    }
    if (!liveOrgs.length) {
      throw new Error(
        "No live org peer-0 container found. Boot infrastructure before running update:contract."
      );
    }

    const baseOrg = liveOrgs.find((org) => org.envFile === ".env.pla");
    if (!baseOrg) {
      throw new Error("The base orga (.env.pla) peer is not running.");
    }
    const contract = baseOrg.contract;
    const channel = dotenv.parse(
      fs.readFileSync(
        path.join(__dirname, "../environment/.env.pla"),
        "utf8"
      )
    ).CHANNEL__NAME;

    const committer = `${baseOrg.orgName}-peer-0`;
    const queryCommittedBuilder = new FabricPeerLifecycleChaincodeCommandBuilder();
    const queryCommitted = queryCommittedBuilder
      .setCommand(PeerLifecycleChaincodeCommands.QUERYCOMMITTED)
      .setChannelID(channel)
      .setContractName(contract.name)
      .setOutput("json")
      .build();
    const committedRaw = (
      await orchestrator.exec(committer, queryCommitted, [ADMIN_MSP_ENV])
    ).toString();
    const sequenceMatch = committedRaw.match(/"sequence"\s*:\s*(\d+)/);
    const currentSequence = sequenceMatch ? Number(sequenceMatch[1]) : 0;
    const nextSequence = currentSequence + 1;
    const hasCollections = /"collections"\s*:\s*\{/.test(committedRaw);

    logger.info(
      `Updating ${contract.name} from sequence ${currentSequence} to ${nextSequence} across [${liveOrgs.map((o) => o.orgName).join(", ")}], collections=${hasCollections}`
    );

    const repoRoot = path.resolve(__dirname, "../../..");
    const fabricCliFile = path.resolve(__dirname, "../../../lib/cjs/bin/cli.cjs");
    const workDir = path.join(__dirname, "tmp", "update-contract", contract.name);
    fs.rmSync(workDir, { recursive: true, force: true });
    fs.mkdirSync(workDir, { recursive: true });

    execSync(
      `node ${fabricCliFile} extract-indexes --folder ./lib/cjs/contract/models --outDir ${workDir}`,
      { cwd: repoRoot, stdio: "inherit" }
    );
    if (hasCollections) {
      const mspIds = JSON.stringify(liveOrgs.map((org) => org.mspId));
      execSync(
        `node ${fabricCliFile} extract-collections --folder ./lib/cjs/contract/models --outDir ${workDir} --mspIds '${mspIds}' --mainMspId ${baseOrg.mspId}`,
        { cwd: repoRoot, stdio: "inherit" }
      );
    }

    const metaInf = path.join(workDir, "META-INF");
    if (!fs.existsSync(metaInf)) {
      throw new Error(`Contract META-INF was not generated at ${metaInf}`);
    }

    const collectionsPath = `/etc/hyperledger/contract/${contract.name}/META-INF/collections_config.json`;
    const packageIds = new Map<string, string>();

    for (const org of liveOrgs) {
      const peer = `${org.orgName}-peer-0`;
      const basePath = path.join(workDir, "packages", org.orgName);
      fs.rmSync(basePath, { recursive: true, force: true });
      fs.mkdirSync(basePath, { recursive: true });
      fs.cpSync(metaInf, path.join(basePath, "META-INF"), {
        recursive: true,
        force: true,
      });

      const certPath = path.join(basePath, "tls-cert.pem");
      await orchestrator.copyToAndFromContainer(
        peer,
        "/etc/hyperledger/shared/tls-cert.pem",
        certPath,
        "from"
      );

      const connection = {
        address: `${org.orgName}-ccaas-${contract.name}:${org.contract.port}`,
        dial_timeout: "10s",
        tls_required: true,
        client_auth_required: false,
        root_cert: fs.readFileSync(certPath).toString(),
      };
      fs.writeFileSync(
        path.join(basePath, "connection.json"),
        JSON.stringify(connection, null, 2)
      );
      execSync(
        `cd ${basePath} && tar -czf code.tar.gz connection.json META-INF`
      );
      const metadata = {
        path: "",
        type: "ccaas",
        label: `${contract.name}_ccaas`,
      };
      fs.writeFileSync(
        path.join(basePath, "metadata.json"),
        JSON.stringify(metadata, null, 2)
      );
      execSync(
        `cd ${basePath} && tar -czf ${contract.name}_ccaas.tar.gz metadata.json code.tar.gz`
      );
      fs.rmSync(path.join(basePath, "code.tar.gz"));
      fs.rmSync(path.join(basePath, "metadata.json"));
      fs.rmSync(path.join(basePath, "connection.json"));
      fs.rmSync(path.join(basePath, "tls-cert.pem"));

      await orchestrator.exec(
        peer,
        `rm -rf /etc/hyperledger/contract/${contract.name} && mkdir -p /etc/hyperledger/contract/${contract.name}`,
        []
      );
      await orchestrator.copyToAndFromContainer(
        peer,
        path.join(basePath, "META-INF"),
        `/etc/hyperledger/contract/${contract.name}/META-INF`
      );
      await orchestrator.copyToAndFromContainer(
        peer,
        path.join(basePath, `${contract.name}_ccaas.tar.gz`),
        `/etc/hyperledger/contract/${contract.name}/${contract.name}_ccaas.tar.gz`
      );

      const oldIds = await queryInstalled(peer, contract.name);
      const installBuilder = new FabricPeerLifecycleChaincodeCommandBuilder();
      const installCommand = installBuilder
        .setCommand(PeerLifecycleChaincodeCommands.INSTALL)
        .setDestination(
          `/etc/hyperledger/contract/${contract.name}/${contract.name}_ccaas.tar.gz`
        )
        .build();
      await orchestrator.exec(peer, installCommand, [ADMIN_MSP_ENV]);
      const installedIds = await queryInstalled(peer, contract.name);
      const newId =
        installedIds.find((id) => !oldIds.includes(id)) ||
        installedIds[installedIds.length - 1];
      if (!newId) {
        throw new Error(`Unable to resolve installed package id for ${peer}`);
      }
      packageIds.set(org.orgName, newId);
      logger.info(`Installed ${org.orgName} package ${newId} on ${peer}`);

      const orgPeers = execSync('docker ps --format "{{.Names}}"', {
        encoding: "utf8",
      })
        .split("\n")
        .map((name) => name.trim())
        .filter(
          (name) =>
            name !== peer &&
            new RegExp(`^${org.orgName}-peer-\\d+$`).test(name)
        );
      for (const extraPeer of orgPeers) {
        await orchestrator.exec(extraPeer, installCommand, [ADMIN_MSP_ENV]);
        logger.info(`Installed ${org.orgName} package ${newId} on ${extraPeer}`);
      }

      const serviceEnv = Object.assign({}, process.env, {
        ORG_NAME: org.orgName,
        OPERATIONS_ADDRESS: "127.0.0.1:8010",
        LOG_LEVEL: "debug",
        IMAGE: org.contract.image,
        PACKAGE_ID: newId,
        CONTRACT_NAME: contract.name,
        PORT: org.contract.port,
        PLA_ORG_NAME: baseOrg.orgName,
        CHAINCODE_MAXRECVMSGSIZE: org.contract.maxRecvMsgSize,
        CHAINCODE_MAXSENDMSGSIZE: org.contract.maxSendMsgSize,
      });
      await orchestrator.serviceDown(
        org.orgName,
        DeploymentStage.CCAAS,
        org.composePath,
        { env: serviceEnv },
        false
      );
      await orchestrator.serviceUp(
        org.orgName,
        DeploymentStage.CCAAS,
        org.composePath,
        { env: serviceEnv }
      );

      const approveBuilder = new FabricPeerLifecycleChaincodeCommandBuilder();
      const approveCommand = approveBuilder
        .setCommand(PeerLifecycleChaincodeCommands.APPROVEFORMYORG)
        .setChannelID(channel)
        .setOrdererAddress(
          `${baseOrg.ordererAddress}:${baseOrg.ordererPort}`
        )
        .setPackageID(newId)
        .setVersion(org.contract.version || "1.0")
        .setSequence(nextSequence.toString())
        .enableTLS(true)
        .setTLSCAFile(org.approveCaFile)
        .setContractName(contract.name)
        .setCollectionsConfigPath(hasCollections ? collectionsPath : undefined)
        .build();
      await orchestrator.exec(peer, approveCommand, [ADMIN_MSP_ENV]);
      logger.info(`Approved sequence ${nextSequence} on ${org.orgName}`);
    }

    await sleep(2000);

    const peerAddresses: string[] = [];
    const peerTLSRoots: string[] = [];
    for (const org of liveOrgs) {
      const peer = `${org.orgName}-peer-0`;
      peerAddresses.push(`${peer}:${org.peer0Port}`);
      if (org.orgName === baseOrg.orgName) {
        peerTLSRoots.push("/etc/hyperledger/shared/tls-cert.pem");
        continue;
      }
      const root = `/etc/hyperledger/shared/${org.orgName}-tls.pem`;
      const exists = (
        await orchestrator.exec(
          committer,
          `test -f ${root} && echo yes || echo no`,
          []
        )
      )
        .toString()
        .trim();
      if (exists !== "yes") {
        const chain = execSync(
          `docker exec ${peer} sh -c "cat /etc/hyperledger/fabric/tls/msp/tlsintermediatecerts/*.pem /etc/hyperledger/fabric/tls/msp/tlscacerts/*.pem"`,
          { encoding: "utf8", maxBuffer: 1 << 20 }
        );
        const tmp = path.join(workDir, `${org.orgName}-tls.pem`);
        fs.writeFileSync(tmp, chain);
        await orchestrator.copyToAndFromContainer(committer, tmp, root);
      }
      peerTLSRoots.push(root);
    }

    const commitBuilder = new FabricPeerLifecycleChaincodeCommandBuilder();
    const commitCommand = commitBuilder
      .setCommand(PeerLifecycleChaincodeCommands.COMMIT)
      .setChannelID(channel)
      .setOrdererAddress(`${baseOrg.ordererAddress}:${baseOrg.ordererPort}`)
      .setVersion(contract.version || "1.0")
      .setSequence(nextSequence.toString())
      .enableTLS(true)
      .setTLSCAFile("/etc/hyperledger/shared/tls-cert.pem")
      .setContractName(contract.name)
      .setCollectionsConfigPath(hasCollections ? collectionsPath : undefined)
      .setPeerAddresses(peerAddresses)
      .setPeerTLSRoots(peerTLSRoots)
      .build() + " --waitForEventTimeout 180s";
    await orchestrator.exec(committer, commitCommand, [ADMIN_MSP_ENV]);
    logger.info(
      `Committed ${contract.name} sequence ${nextSequence} across [${liveOrgs.map((o) => o.orgName).join(", ")}]`
    );
    let synced = false;
    for (let attempt = 0; attempt < 30; attempt++) {
      let allSynced = true;
      for (const org of liveOrgs) {
        const peer = `${org.orgName}-peer-0`;
        try {
          const raw = (
            await orchestrator.exec(peer, queryCommitted, [ADMIN_MSP_ENV])
          ).toString();
          const match = raw.match(/"sequence"\s*:\s*(\d+)/);
          const seq = match ? Number(match[1]) : 0;
          if (seq !== nextSequence) allSynced = false;
        } catch {
          allSynced = false;
        }
      }
      if (allSynced) {
        synced = true;
        break;
      }
      await sleep(2000);
    }
    if (!synced) {
      throw new Error(
        `Peers did not report sequence ${nextSequence} after commit`
      );
    }
    await sleep(5000);
  });
});
