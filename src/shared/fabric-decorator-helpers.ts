import { Adapter, Context } from "@decaf-ts/core";
import { FabricContractFlags } from "../contracts/types";
import type { MirrorMetadata } from "./fabric-mirror-decorators";

export function shouldAllowMirrorExecution(
  adapter: Adapter<any, any, any, any>,
  context: Context<FabricContractFlags>,
  data?: Pick<MirrorMetadata, "allow">
): boolean {
  if (data?.allow && !data.allow(adapter, context)) return false;
  return !!context.get("allowMirroring");
}
