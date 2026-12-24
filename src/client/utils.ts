import { stringFormat } from "@decaf-ts/decorator-validation";
import { isBrowser, Logger, MiniLogger } from "@decaf-ts/logging";
import { Identity, Signer, signers } from "@hyperledger/fabric-gateway";
import { CryptoSetting, ICryptoSuite, User } from "fabric-common";
import { HSMOptions } from "../shared/types";
import { normalizeImport } from "@decaf-ts/core";
import crypto, { X509Certificate } from "crypto";
import { X509Certificate as X509Cert } from "@peculiar/x509";

/**
 * @description Core utilities for interacting with files, crypto identities, and Fabric SDK helpers
 * @summary Provides static helper methods to read credentials and keys from disk or raw content, construct Fabric gateway Identities and Signers, and perform common filesystem operations used by the Fabric client tooling.
 * @class CoreUtils
 * @example
 * // Read an identity and signer from directories
 * const identity = await CoreUtils.getIdentity('Org1MSP', '/msp/signcerts');
 * const signer = await CoreUtils.getSigner('/msp/keystore');
 * // Build a CA user
 * const user = await CoreUtils.getCAUser('appUser', pemKey, pemCert, 'Org1MSP');
 */
export class CoreUtils {
  private static logger: Logger = new MiniLogger(CoreUtils.name);

  private static cryptoSuite: ICryptoSuite;

  private constructor() {}

  /**
   * @description Resolve file content from a path or return provided raw content
   * @summary If the input is a Uint8Array or PEM content, returns it as-is; otherwise uses a provided async fileReader to load the content from disk.
   * @param {string|Uint8Array} contentOrPath - Either a raw content buffer/string or a filesystem path
   * @param {function(string): Promise<string|Uint8Array|Buffer>} fileReader - Async function to read file content when a path is provided
   * @return {Promise<string|Uint8Array|Buffer>} The content to be used downstream
   */
  private static async contentOfLoadFile(
    contentOrPath: string | Uint8Array,
    fileReader: (path: string) => Promise<string | Uint8Array | Buffer>
  ) {
    if (contentOrPath instanceof Uint8Array) return contentOrPath;
    if (
      contentOrPath.match(
        /-----BEGIN (CERTIFICATE|KEY|PRIVATE KEY)-----.+?-----END \1-----$/gms
      )
    )
      return contentOrPath;
    return await fileReader(contentOrPath);
  }

  /**
   * @description Read file content from a path or return provided Buffer
   * @summary Convenience wrapper that loads a file using fs.promises when a path string is provided; otherwise returns the given Buffer directly.
   * @param {string|Buffer} contentOrPath - Path to a file on disk or an already-loaded Buffer
   * @return {Promise<string|Uint8Array|Buffer>} The file content as a Buffer/string depending on reader
   */
  static async readFile(contentOrPath: string | Buffer) {
    if (typeof contentOrPath !== "string") return contentOrPath;

    const fileReader = async (path: string) => {
      const { promises } = await normalizeImport(import("fs"));
      return await promises.readFile(path);
    };

    return await fileReader(contentOrPath);
  }

  /**
   * @description Create a Fabric CA User object with enrollment
   * @summary Constructs a fabric-common User, sets a crypto suite, imports the provided private key, and sets enrollment with certificate and MSP ID.
   * @param {string} userName - The user name for the CA user
   * @param {string} privateKey - PEM-encoded private key
   * @param {string} certificate - PEM-encoded X.509 certificate
   * @param {string} mspId - Membership Service Provider identifier
   * @return {Promise<User>} The enrolled Fabric User instance
   */
  static async getCAUser(
    userName: string,
    privateKey: string | undefined,
    certificate: string,
    mspId: string,
    options?: { hsm?: HSMOptions }
  ): Promise<User> {
    this.logger.debug(
      stringFormat(
        "Creating CA {0} user {1} with certificate {2}",
        mspId,
        userName,
        certificate
      )
    );
    const user = new User(userName);
    const config = options?.hsm
      ? {
          software: false,
          lib: options.hsm.library,
          slot: options.hsm.slot,
          label: options.hsm.tokenLabel,
          pin: String(options.hsm.pin),
        }
      : undefined;
    const cryptoSuite = this.getCryptoSuite(config);

    user.setCryptoSuite(cryptoSuite);
    const enrollmentKey = options?.hsm
      ? await this.getHSMEnrollmentKey(cryptoSuite, certificate, options.hsm)
      : this.getSoftwareEnrollmentKey(cryptoSuite, privateKey);
    await user.setEnrollment(enrollmentKey, certificate, mspId);
    return user;
  }

  static getCryptoSuite(options?: CryptoSetting): ICryptoSuite {
    if (!options) return User.newCryptoSuite();
    if (CoreUtils.cryptoSuite) return CoreUtils.cryptoSuite;

    CoreUtils.cryptoSuite = User.newCryptoSuite(options);
    return CoreUtils.cryptoSuite;
  }

  private static getSoftwareEnrollmentKey(
    cryptoSuite: any,
    privateKey?: string
  ) {
    if (!privateKey) {
      throw new Error(
        "Private key must be provided when HSM configuration is not supplied"
      );
    }
    return cryptoSuite.createKeyFromRaw(privateKey);
  }

  private static async getHSMEnrollmentKey(
    cryptoSuite: any,
    certificate: string,
    hsm: HSMOptions
  ) {
    const ski =
      hsm.keyIdHex && hsm.keyIdHex.trim().length > 0
        ? Buffer.from(hsm.keyIdHex, "hex")
        : await this.getCertificateSKI(certificate);
    const key = await cryptoSuite.getKey(ski);
    if (!key || (typeof key.isPrivate === "function" && !key.isPrivate())) {
      throw new Error("Unable to resolve private key from HSM");
    }
    return key;
  }

  static async getCertificateSKI(certificate: string): Promise<Buffer> {
    const x509 = new X509Certificate(certificate);
    const jwk = x509.publicKey.export({ format: "jwk" });
    const prefix = Buffer.from([0x04]);
    const x = Buffer.from(jwk.x || "", "base64url");
    const y = Buffer.from(jwk.y || "", "base64url");
    return crypto
      .createHash("sha256")
      .update(Buffer.concat([prefix, x, y]))
      .digest();
  }

  /**
   * @description Build a Fabric Gateway Identity from an MSP ID and certificate
   * @summary Reads a certificate from a directory path or accepts raw content and returns an Identity object suitable for the Fabric Gateway.
   * @param {string} mspId - Membership Service Provider ID
   * @param {string} certDirectoryPath - Path to a directory containing the certificate file, or PEM content
   * @return {Promise<Identity>} The identity containing mspId and certificate credentials
   */
  static async getIdentity(
    mspId: string,
    certDirectoryPath: string
  ): Promise<Identity> {
    const identityFileReader = async (path: string) => {
      const { promises } = await normalizeImport(import("fs"));
      const certPath = await this.getFirstDirFileName(path);
      const credentials = await promises.readFile(certPath);
      return credentials;
    };

    const credentials: Uint8Array = (await this.contentOfLoadFile(
      certDirectoryPath,
      identityFileReader
    )) as Uint8Array;

    return { mspId, credentials };
  }

  static async getFirstDirFileName(dirPath: string): Promise<string> {
    const { promises } = await normalizeImport(import("fs"));
    const { join } = await normalizeImport(import("path"));
    const files = await promises.readdir(dirPath);
    return join(dirPath, files[0]);
  }

  static async getFirstDirFileNameContent(dirPath: string): Promise<string> {
    const { promises } = await normalizeImport(import("fs"));
    const { join } = await normalizeImport(import("path"));
    const files = await promises.readdir(dirPath);
    return (await promises.readFile(join(dirPath, files[0]))).toString();
  }

  static async getFileContent(filePath: string): Promise<string> {
    const { promises } = await normalizeImport(import("fs"));
    return (await promises.readFile(filePath)).toString();
  }

  /**
   * @description Builds a Fabric Gateway signer from a private key
   * @summary Reads the first private key file from the directory (or accepts raw key content) and creates a Fabric Gateway signer. In Node it uses `crypto.createPrivateKey`; in browsers it extracts the key through SubtleCrypto/WebCrypto.
   * @param {string} keyDirectoryPath - Directory containing the private key file, or raw private key content
   * @return {Promise<Signer>} A Fabric Gateway private key signer
   */
  static async getSigner(keyDirectoryPath: string): Promise<Signer> {
    const signerFileReader = async (path: string) => {
      const { promises } = await normalizeImport(import("fs"));
      const keyPath = await this.getFirstDirFileName(path);
      return await promises.readFile(keyPath);
    };

    const privateKeyPem = (await this.contentOfLoadFile(
      keyDirectoryPath,
      signerFileReader
    )) as Buffer;
    let k: any;
    if (isBrowser()) {
      const privateKey = await this.extractPrivateKey(privateKeyPem);
      const keys = Object.getOwnPropertySymbols(privateKey);
      k = (privateKey as any)[keys[0]];
    } else {
      k = crypto.createPrivateKey(privateKeyPem);
    }
    // --

    return signers.newPrivateKeySigner(k as any);
  }

  private static async extractPrivateKey(pem: Buffer) {
    const libName = "crypto";
    let subtle: any;
    if (
      (globalThis as any).window &&
      ((globalThis as any).window as { Crypto: any }).Crypto
    ) {
      subtle = ((globalThis as any).Crypto as any).subtle;
    } else {
      const lib = (await normalizeImport(import(libName))) as any;
      subtle = lib.subtle || lib.webcrypto.subtle;
    }

    if (!subtle) throw new Error("Could not load SubtleCrypto module");

    function str2ab(str: string) {
      const buf = new ArrayBuffer(str.length);
      const bufView = new Uint8Array(buf);
      for (let i = 0, strLen = str.length; i < strLen; i++) {
        bufView[i] = str.charCodeAt(i);
      }
      return buf;
    }

    const str = pem
      .toString("utf8")
      .replace("-----BEGIN PRIVATE KEY-----", "")
      .replaceAll("\n", "")
      .replace("-----END PRIVATE KEY-----", "");
    const decoded = Buffer.from(str, "base64").toString("binary");
    const binaryDer = str2ab(decoded);
    const key = await subtle.importKey(
      "pkcs8",
      binaryDer,
      {
        name: "ECDSA",
        namedCurve: "P-256",
      },
      true,
      ["sign"]
    );

    return key;
  }
}

/**
 * Extracts the certificate Serial Number and the AKI (Authority Key Identifier)
 * in the format Fabric CA expects (plain hex, no colons).
 */
export function getAkiAndSerialFromCert(cert: string): {
  aki: string;
  serial: string;
} {
  const x509Certificate = new X509Cert(cert);

  // Find the AKI (Authority Key Identifier) extension by its OID: 2.5.29.35
  const akiExt = x509Certificate.extensions?.find(
    (e) => e.type === "2.5.29.35"
  );
  if (!akiExt) {
    throw new Error(
      "Authority Key Identifier (AKI) extension not found in certificate."
    );
  }

  // akiExt.value is the extension content in DER bytes. Convert it to a hex string.
  let aki = Buffer.from(new Uint8Array(akiExt.value))
    .toString("hex")
    .toUpperCase();

  /**
   * Common case:
   * The DER-encoded AKI extension often starts with:
   *   30 16 80 14 <20-byte keyIdentifier>
   * In hex, that's "30168014" + 40 hex chars (20 bytes).
   *
   * Fabric CA expects ONLY the 20-byte keyIdentifier (40 hex chars),
   * so we strip the "30168014" prefix when present.
   */
  if (aki.startsWith("30168014") && aki.length >= 8 + 40)
    aki = aki.slice(8, 8 + 40);

  return { aki, serial: x509Certificate.serialNumber };
}
