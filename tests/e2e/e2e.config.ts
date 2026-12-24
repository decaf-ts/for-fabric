import { Adapter, Context } from "@decaf-ts/core";
import { Constructor } from "@decaf-ts/decoration";
import { ModelConstructor } from "@decaf-ts/decorator-validation";
import { Contextual } from "@decaf-ts/db-decorators";
import { Logger, Logging, style } from "@decaf-ts/logging";
import { FabricClientAdapter } from "../../src/client/index";
import { FabricFlavour } from "../../src/shared/index";
import { ensureDefaultFabricPortForwards } from "../docker-host";

export type DecafE2eConfig<A extends Adapter<any, any, any, any>> = {
  flavour: string;
  adapterClazz: Constructor<A>;
  adapterFactory: (...args: any[]) => Promise<A>;
  logger: Logger;
  ctxFactoryMock: jest.SpyInstance;
  ctxEvaluator?: (c: Context<any>) => boolean | Promise<boolean>;
};
const logger = Logging.for("e2e");
const contextFactory = Context.args.bind(Context);
const ctxMock = jest
  .spyOn(Context, "args")
  .mockImplementation(
    async (
      operation: string,
      model: ModelConstructor<any>,
      args: any[],
      contextual?: Contextual<Context<any>>,
      overrides?: Partial<any>,
      ...argz: any[]
    ) => {
      logger
        .for(style("db-decorators context factor").yellow.bold)
        .info(
          `operation: ${operation}, ${model ? `name ${model.name}, ` : ""}args: ${JSON.stringify(args)}, contextual: ${contextual.toString()}, overrides: ${JSON.stringify(overrides)} and argz: ${JSON.stringify(argz)}`
        );
      const ctx = await contextFactory(
        operation,
        model,
        args,
        contextual,
        overrides,
        ...argz
      );
      if (E2eConfig.ctxEvaluator && !(await E2eConfig.ctxEvaluator(ctx)))
        throw new Error(
          `Context failed evaluation for operation: ${operation}, ${model ? `name ${model.name}, ` : ""}args: ${JSON.stringify(args, undefined, 2)}, contextual: ${contextual.toString()}, overrides: ${JSON.stringify(overrides, undefined, 2)}`
        );
      return ctx;
    }
  );

export function defaultPeerConfig() {
  return {
    cryptoPath: "./docker/docker-data",
    keyCertOrDirectoryPath: "./docker/docker-data/admin/ca/msp/keystore",
    certCertOrDirectoryPath: "./docker/docker-data/admin/ca/msp/signcerts",
    tlsCert: "./docker/docker-data/tls-ca-cert.pem",
    peerEndpoint: `localhost:${process.env.FABRIC_PEER_PORT || 7050}`,
    peerHostAlias: "localhost",
    chaincodeName: process.env.FABRIC_CHAINCODE_NAME || "simple-chaincode",
    ca: process.env.FABRIC_CA_NAME || "orga-ca",
    mspId: process.env.FABRIC_MSP_ID || "OrgaMSP",
    channel: process.env.FABRIC_CHANNEL || "simple-channel",
    evaluateTimeout: 5,
    endorseTimeout: 15,
    submitTimeout: 5,
    commitTimeout: 60,
  };
}

export const E2eConfig: DecafE2eConfig<FabricClientAdapter> = {
  flavour: FabricFlavour,
  adapterClazz: FabricClientAdapter,
  logger: logger,
  adapterFactory: async (conf?: any, ...initArgs: any[]) => {
    await ensureDefaultFabricPortForwards();
    const adapter = new E2eConfig.adapterClazz(conf || defaultPeerConfig());
    await adapter.initialize(...initArgs);
    Adapter.setCurrent(adapter.alias);
    return adapter;
  },
  ctxFactoryMock: ctxMock,
};

(E2eConfig.adapterClazz as any).decoration();
Adapter.setCurrent(E2eConfig.flavour);
