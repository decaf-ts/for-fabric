import { it } from "@decaf-ts/for-testing";
import fs from "fs";
import path from "path";
import { Context, UnsupportedError } from "@decaf-ts/core";
import {
  ConflictError,
  NotFoundError,
  OperationKeys,
  ValidationError,
} from "@decaf-ts/db-decorators";
import { LogLevel, Logging } from "@decaf-ts/logging";
import {
  FabricEnrollmentService,
  FabricIdentityService,
  RegistrationRequestBuilder,
  CA_ROLE,
} from "../../src/client/services";
import { CryptoUtils } from "../../src/client/crypto";
import {
  contentOfLoadFile,
  readFile,
  getFirstDirFileName,
  getFirstDirFileNameContent,
  getIdentity,
  getSigner,
  extractPrivateKey,
} from "../../src/client/fabric-fs";
import { HSMSignerFactoryCustom } from "../../src/client/fabric-hsm";
import { MissingPKCSS11Lib } from "../../src/shared/errors";
import { FabricLogger } from "../../src/client/logging";
import { FabricClientAdapter } from "../../src/client";
import { FabricERC20ClientRepository } from "../../src/client/erc20";
import { ERC20Token } from "../../src/contracts/erc20/models";
import { Identity } from "../../src/shared/model/Identity";
import { ClientSerializer } from "../../src/shared/ClientSerializer";
import {
  DeterministicSerializer,
  sortKeysOnlyRecursive,
} from "../../src/shared/DeterministicSerializer";
import { SimpleDeterministicSerializer } from "../../src/shared/SimpleDeterministicSerializer";
import {
  generateFabricEventName,
  parseEventName,
} from "../../src/shared/events";
import { canonicalMspId, mspIdMatches } from "../../src/shared/msp";
import { add, sub, safeParseInt } from "../../src/shared/math";
import { Address } from "../../src/contract/Address";
import { generateGtin } from "../../src/contract/models/gtin";
import { ensureLocalPortForwards } from "../docker-host";
import {
  caConfigFor,
  createOrgAdapter,
  ensureOrgCrypto,
  HEAVY_TIMEOUTS,
  peerConfigFor,
  repoFor,
  uniqueId,
} from "./fabric.helpers";

jest.setTimeout(300000);

const dataDir = ensureOrgCrypto("orga");

beforeAll(async () => {
  await ensureLocalPortForwards([7010, 7210, 7110, 7040, 7240, 7140]);
});
const certDir = path.join(dataDir, "admin/ca/msp/signcerts");
const keyDir = path.join(dataDir, "admin/ca/msp/keystore");

describe("for-fabric E2E: Fabric client services against real CAs", () => {
  describe("FabricEnrollmentService", () => {
    let service: FabricEnrollmentService;
    let createdId: string;

    beforeAll(() => {
      service = new FabricEnrollmentService(caConfigFor("orgb"));
    });

    it("lists identities from the CA", async () => {
      const identities = await service.getIdentities();
      expect(Array.isArray(identities)).toBe(true);
      expect(identities.length).toBeGreaterThan(0);
    });

    it("lists affiliations from the CA", async () => {
      const affiliations = await service.getAffiliations();
      expect(affiliations).toBeDefined();
      expect(typeof affiliations).toBe("object");
      expect((affiliations as any).affiliations).toBeDefined();
      expect((affiliations as any).caname).toBeDefined();
    });

    it("lists certificates from the CA", async () => {
      const certs = await service.getCertificates();
      expect(Array.isArray(certs)).toBe(true);
      expect(certs.length).toBeGreaterThan(0);
    });

    it("registers, reads, enrolls and revokes a real identity", async () => {
      const userName = uniqueId("enroll");
      const registration = await service.register(
        { userName, password: "P@ssw0rd1" },
        false,
        "",
        "client"
      );
      expect(typeof registration).toBe("string");

      const caIdentity = await service.read(userName);
      expect(caIdentity).toBeDefined();
      expect((caIdentity as any).id).toBe(userName);

      const enrolled = await service.enroll(userName, registration);
      expect(enrolled).toBeInstanceOf(Identity);
      expect(enrolled.credentials?.certificate).toContain("BEGIN CERTIFICATE");
      expect(enrolled.credentials?.privateKey).toBeDefined();
      createdId = userName;

      // duplicate registration rejects with ConflictError
      await expect(
        service.register({ userName, password: "P@ssw0rd1" }, false, "", "client")
      ).rejects.toThrow(ConflictError);

      // unknown identity read rejects with NotFoundError
      await expect(service.read(`missing-${uniqueId("id")}`)).rejects.toThrow(
        NotFoundError
      );

      const revoked = await service.revoke(userName);
      expect(revoked).toBeDefined();
      expect((revoked as any).success).toBe(true);
    });

    it("registerAndEnroll returns usable credentials", async () => {
      const userName = uniqueId("regenroll");
      const identity = await service.registerAndEnroll(
        { userName, password: "P@ssw0rd1" },
        false,
        "",
        "client"
      );
      expect(identity).toBeInstanceOf(Identity);
      expect(identity.id).toBeDefined();
      expect(identity.credentials?.certificate).toContain("BEGIN CERTIFICATE");
      await service.revoke(userName);
    });
  });

  describe("FabricIdentityService", () => {
    let service: FabricIdentityService;
    let ctx: Context<any>;

    beforeAll(async () => {
      service = new FabricIdentityService();
      await service.boot(caConfigFor("orgb"));
      const adapter = await createOrgAdapter("orgb");
      ctx = await adapter.context(OperationKeys.READ, {}, Address);
      await adapter.shutdown();
    });

    it("lists identities", async () => {
      const identities = await service.getIdentities(ctx);
      expect(Array.isArray(identities)).toBe(true);
      expect(identities.length).toBeGreaterThan(0);
    });

    it("lists certificates", async () => {
      const certs = await service.getCertificates();
      expect(Array.isArray(certs)).toBe(true);
      expect(certs.length).toBeGreaterThan(0);
    });

    it("lists affiliations", async () => {
      const affiliations = await service.getAffiliations(ctx);
      expect(affiliations).toBeDefined();
      expect(typeof affiliations).toBe("object");
      expect((affiliations as any).affiliations).toBeDefined();
      expect((affiliations as any).caname).toBeDefined();
    });

    it("registers, reads, enrolls, updates and revokes an identity", async () => {
      const userName = uniqueId("idsvc");
      const secret = await service.register(
        { userName, password: "P@ssw0rd1" },
        false,
        "",
        CA_ROLE.CLIENT
      );
      expect(typeof secret).toBe("string");

      const registered = await service.read(userName);
      expect((registered as any).id).toBe(userName);

      const enrolled = await service.enroll(userName, secret);
      expect(enrolled.credentials?.certificate).toContain("BEGIN CERTIFICATE");

      // registerAndEnroll path
      const userName2 = uniqueId("idsvc2");
      const enrolled2 = await service.registerAndEnroll(
        { userName: userName2, password: "P@ssw0rd1" },
        false,
        "",
        CA_ROLE.CLIENT
      );
      expect(enrolled2.id).toBeDefined();

      // updateIdentity: add an attribute and renew credentials
      const updated = await service.updateIdentity(
        userName2,
        {
          certificate: enrolled2.credentials!.certificate!,
          privateKey: Buffer.from(enrolled2.credentials!.privateKey!).toString(
            "utf8"
          ),
        },
        { attrs: [{ name: "roles", value: "client", ecert: true }] } as any
      );
      expect(updated.credentials?.certificate).toBeDefined();

      // revoke path
      const revoked = await service.revoke(userName);
      expect((revoked as any).success).toBe(true);
      await service.revoke(userName2);
    });
  });

  describe("RegistrationRequestBuilder", () => {
    it("RegistrationRequestBuilder builds a valid registration request", () => {
      const builder = new RegistrationRequestBuilder()
        .setEnrollmentID("builder-user")
        .setEnrollmentSecret("secret")
        .setRole(CA_ROLE.CLIENT)
        .setAffiliation("orgb")
        .setMaxEnrollments(2)
        .setAttrs([])
        .addAttr({ name: "roles", value: "client", ecert: true });
      expect(builder.enrollmentID).toBe("builder-user");
      expect(builder.role).toBe(CA_ROLE.CLIENT);
      expect(builder.maxEnrollments).toBe(2);
      expect(builder.attrs).toHaveLength(1);

      const request = builder.build();
      expect(request).toMatchObject({
        enrollmentID: "builder-user",
        enrollmentSecret: "secret",
        role: CA_ROLE.CLIENT,
        affiliation: "orgb",
        maxEnrollments: 2,
      });
      expect(request.attrs).toEqual([
        { name: "roles", value: "client", ecert: true },
      ]);

      // Missing required fields are still rejected.
      expect(() => new RegistrationRequestBuilder().build()).toThrow(
        ValidationError
      );

      const plain = new RegistrationRequestBuilder()
        .setEnrollmentID("builder-plain")
        .setEnrollmentSecret("secret")
        .setRole(CA_ROLE.CLIENT)
        .setAffiliation("orgb");
      const plainRequest = plain.build();
      expect(plainRequest).toMatchObject({
        enrollmentID: "builder-plain",
        enrollmentSecret: "secret",
        role: CA_ROLE.CLIENT,
        affiliation: "orgb",
      });
      expect(plainRequest.attrs).toBeUndefined();
      expect(plainRequest.maxEnrollments).toBeUndefined();
    });
  });
});

describe("for-fabric E2E: impersonation via repository.for(credentials)", () => {
  let adapter: FabricClientAdapter;

  beforeAll(async () => {
    adapter = await createOrgAdapter("orgb");
  });

  afterAll(async () => {
    await adapter?.shutdown?.();
  });

  it("uses enrolled user credentials for repository operations", async () => {
    const enrollment = new FabricEnrollmentService(caConfigFor("orgb"));
    const userName = uniqueId("impersonate");
    const identity = await enrollment.registerAndEnroll(
      { userName, password: "P@ssw0rd1" },
      false,
      "",
      "client"
    );

    const repo = repoFor(adapter, Address);
    const adminCreated = await repo.override(HEAVY_TIMEOUTS).create(
      new Address({
        city: "AdminCity",
        street: "Admin Street",
        number: 1,
      })
    );
    expect(adminCreated.createdBy).toBeDefined();

    const userRepo = repo
      .override(HEAVY_TIMEOUTS)
      .for({
        keyCertOrDirectoryPath: Buffer.from(identity.credentials!.privateKey!),
        certCertOrDirectoryPath: Buffer.from(identity.credentials!.certificate!),
      } as any);

    const userCreated = await userRepo.create(
      new Address({
        city: "UserCity",
        street: "User Street",
        number: 2,
      })
    );
    expect(userCreated).toBeInstanceOf(Address);
    expect(userCreated.createdBy).toBeDefined();
    expect(userCreated.createdBy).not.toEqual(adminCreated.createdBy);

    const read = await userRepo.read(userCreated.id);
    expect(read.street).toBe("User Street");

    await userRepo.delete(userCreated.id);
    await userRepo.override(HEAVY_TIMEOUTS).delete(adminCreated.id);
    await enrollment.revoke(userName);

    // invalid credentials surface an error
    const invalidRepo = repo.for({
      keyCertOrDirectoryPath: "/nonexistent/keystore",
      certCertOrDirectoryPath: "/nonexistent/signcerts",
    } as any);
    await expect(invalidRepo.read(adminCreated.id)).rejects.toThrow();
  });
});

describe("for-fabric E2E: ERC20 contract via FabricERC20ClientRepository", () => {
  let erc20Adapter: FabricClientAdapter;
  let repo: FabricERC20ClientRepository<FabricClientAdapter>;

  beforeAll(async () => {
    erc20Adapter = await createOrgAdapter("orgb", {
      contractName: "ERC20Contract",
    });
    repo = new FabricERC20ClientRepository(erc20Adapter);
  });

  afterAll(async () => {
    await erc20Adapter?.shutdown?.();
  });

  it("initializes once, then exposes token metadata and full ERC20 flow", async () => {
    const token = new ERC20Token({
      name: "E2E Token",
      symbol: "E2E",
      decimals: 2,
    });

    let initialized = false;
    try {
      await repo.checkInitialized();
      initialized = true;
    } catch (e: any) {
      if (!String(e?.message || e).includes("NotInitializedError")) throw e;
    }

    if (!initialized) {
      await repo.initialize(token);
      await expect(repo.initialize(token)).rejects.toThrow();
    }

    expect(await repo.tokenName()).toBe("E2E Token");
    expect(await repo.symbol()).toBe("E2E");
    expect(await repo.decimals()).toBe(2);

    const accountId = await repo.clientAccountID();
    expect(typeof accountId).toBe("string");
    expect(accountId.length).toBeGreaterThan(0);

    const startBalance = await repo.balanceOf(accountId);
    await repo.mint(1000);
    expect(await repo.clientAccountBalance()).toBe(startBalance + 1000);
    expect(await repo.totalSupply()).toBeGreaterThanOrEqual(1000);

    await repo.burn(100);
    expect(await repo.clientAccountBalance()).toBe(startBalance + 900);

    const beneficiary = uniqueId("erc20-beneficiary");
    expect(await repo.transfer(beneficiary, 50)).toBe(true);
    expect(await repo.balanceOf(beneficiary)).toBe(50);
    expect(await repo.clientAccountBalance()).toBe(startBalance + 850);

    expect(await repo.approve(accountId, 25)).toBe(true);
    expect(await repo.allowance(accountId, accountId)).toBe(25);

    const other = uniqueId("erc20-other");
    expect(await repo.transferFrom(accountId, other, 10)).toBe(true);
    expect(await repo.balanceOf(other)).toBe(10);
    expect(await repo.allowance(accountId, accountId)).toBe(15);
  });
});

describe("for-fabric E2E: client utilities, crypto, fs, HSM, logging, serializers", () => {
  const certPem = fs.readFileSync(
    path.join(certDir, fs.readdirSync(certDir)[0]),
    "utf8"
  );
  const keyPem = fs.readFileSync(
    path.join(keyDir, fs.readdirSync(keyDir)[0]),
    "utf8"
  );

  it("CryptoUtils sign/verify/encryptPin and id extraction with real materials", async () => {
    const fabricId = CryptoUtils.fabricIdFromCertificate(certPem);
    expect(fabricId.startsWith("x509::")).toBe(true);

    const encoded = CryptoUtils.encode(fabricId);
    expect(CryptoUtils.decode(encoded)).toBe(fabricId);
    expect(CryptoUtils.stringToArrayBuffer("abc").byteLength).toBe(3);

    const data = Buffer.from("for-fabric-e2e");
    const signature = await CryptoUtils.sign(keyPem, data);
    expect(signature).toMatch(/^[0-9a-f]+$/);
    await expect(CryptoUtils.verify(certPem, signature, data)).resolves.toBe(
      true
    );
    await expect(
      CryptoUtils.verify(certPem, signature, Buffer.from("other"))
    ).resolves.toBe(false);

    const master = await CryptoUtils.getMaster();
    const derived = await CryptoUtils.getDerivationKey("e2e-salt", master.key);
    const encrypted = await CryptoUtils.encryptPin("4321", derived);
    const decrypted = await CryptoUtils.decryptPin(encrypted, derived);
    expect(decrypted).toBe("4321");

    const privateKey = await CryptoUtils.extractPrivateKey(keyPem);
    expect((privateKey as CryptoKey).type).toBe("private");

    await expect(CryptoUtils.encrypt(certPem, "payload")).rejects.toThrow();
    await expect(CryptoUtils.decrypt(keyPem, "deadbeef")).rejects.toThrow();
  });

  it("fabric-fs helpers work against real crypto materials", async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    expect(await contentOfLoadFile(bytes, jest.fn())).toBe(bytes);
    expect(await contentOfLoadFile(certPem, jest.fn())).toBe(certPem);
    const buf = await readFile(path.join(certDir, fs.readdirSync(certDir)[0]));
    expect(Buffer.from(buf as any).toString()).toContain("BEGIN CERTIFICATE");

    const first = await getFirstDirFileName(certDir);
    expect(path.dirname(first)).toBe(certDir);
    const firstContent = await getFirstDirFileNameContent(certDir);
    expect(firstContent).toContain("BEGIN CERTIFICATE");

    const identity = await getIdentity("OrgbMSP", certDir);
    expect(identity.mspId).toBe("OrgbMSP");
    expect(Buffer.from(identity.credentials as any).toString()).toContain(
      "BEGIN CERTIFICATE"
    );

    const signer = await getSigner(keyDir);
    expect(typeof signer).toBe("function");

    const extracted = await extractPrivateKey(Buffer.from(keyPem));
    expect((extracted as CryptoKey).type).toBe("private");
  });

  it("HSM error paths surface MissingPKCSS11Lib and UnsupportedError", async () => {
    expect(() => new HSMSignerFactoryCustom("/nonexistent/pkcs11.so")).toThrow(
      MissingPKCSS11Lib
    );

    const hsmAdapter = await createOrgAdapter("orgb", {
      hsm: {
        library: "/nonexistent/pkcs11.so",
        pin: "1234",
        tokenLabel: "e2e",
        slot: 0,
      },
    } as any);
    const repo = repoFor(hsmAdapter, Address);
    await expect(
      repo.read(1, await hsmAdapter.context(OperationKeys.READ, {}, Address))
    ).rejects.toThrow(UnsupportedError);
    await hsmAdapter.shutdown();
  });

  it("FabricLogger routes every severity and action through its inner logger", () => {
    const logger = new FabricLogger("e2e-logger", { level: LogLevel.silly });
    const inner = (logger as any).logger;
    const methods = [
      "benchmark",
      "fatal",
      "critical",
      "error",
      "warn",
      "info",
      "verbose",
      "debug",
      "trace",
      "silly",
    ];
    const spies = methods.map((m) =>
      jest.spyOn(inner, m).mockImplementation(() => undefined as any)
    );
    spies.forEach((spy) => spy.mockClear());

    logger.info("hello");
    logger.debug("debug");
    logger.error("error");
    logger.warn("warn");
    logger.verbose("verbose");
    logger.trace("trace");
    logger.silly("silly");
    logger.critical("critical");
    logger.fatal("fatal");
    logger.benchmark("benchmark");
    expect(spies.some((spy) => spy.mock.calls.length > 0)).toBe(true);

    const actionSpy = jest
      .spyOn(inner, "action")
      .mockImplementation(() => undefined as any);
    (logger as any).emit({
      action: "myAction",
      actionCode: "AC-1",
      meta: { a: 1 },
    });
    (logger as any).emit({ action: "noCode" });
    expect(actionSpy).toHaveBeenCalled();

    expect(
      () => (logger as any).emit({ level: "not-a-level" })
    ).toThrow();
  });

  it("serializers and shared helpers behave deterministically", () => {
    const serializer = new ClientSerializer<Identity>();
    const identity = new Identity({
      id: "id-1",
      mspId: "OrgbMSP",
      credentials: {
        id: "cred-1",
        certificate: "cert",
        rootCertificate: "root",
        privateKey: "key",
      } as any,
    });
    const serialized = serializer.serialize(identity);
    expect(serialized).toContain("Identity");
    const restored = serializer.deserialize(serialized);
    expect(restored).toBeInstanceOf(Identity);
    expect(restored.id).toBe("id-1");
    expect(() => serializer.serialize({ a: 1 } as any)).toThrow();
    expect(() => serializer.deserialize("{}")).toThrow();

    const det = new DeterministicSerializer<any>();
    jest.spyOn(det as any, "preSerialize").mockReturnValue({
      z: 1,
      a: { c: 3, b: 2 },
    });
    expect(det.serialize({})).toBe('{"a":{"b":2,"c":3},"z":1}');
    expect(sortKeysOnlyRecursive({ b: 1, a: 2 })).toEqual({ a: 2, b: 1 });

    const simple = new SimpleDeterministicSerializer<any>();
    jest.spyOn(simple as any, "preSerialize").mockReturnValue({ b: 2, a: 1 });
    expect(simple.serialize({})).toBe('{"a":1,"b":2}');

    expect(generateFabricEventName("table", "create", "OrgbMSP")).toBe(
      "table_create_OrgbMSP"
    );
    expect(parseEventName("table_create_OrgbMSP")).toEqual({
      table: "table",
      event: "create",
      owner: "OrgbMSP",
    });
    expect(parseEventName("single").table).toBeUndefined();

    expect(mspIdMatches("OrgaMSP", "orga")).toBe(true);
    expect(mspIdMatches("OrgbMSP", "orga")).toBe(false);
    expect(canonicalMspId("orgb", ["OrgaMSP", "OrgbMSP"])).toBe("OrgbMSP");
    expect(canonicalMspId("OrgzMSP")).toBe("OrgzMSP");

    expect(add(2, 3)).toBe(5);
    expect(sub(5, 3)).toBe(2);
    expect(safeParseInt("42")).toBe(42);
    expect(() => safeParseInt("not-a-number")).toThrow();
  });
});
