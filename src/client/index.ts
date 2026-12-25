/**
 * @description Hyperledger Fabric Client Module for Decaf-ts
 * @summary This module provides client-side utilities and adapters to interact with Hyperledger Fabric networks using Decaf-ts. It exposes the Fabric client adapter, event dispatch utilities, and filesystem helpers for loading identities and keys.
 * @namespace client
 * @memberOf module:for-fabric
 * @example
 * // Create a client adapter and submit a transaction
 * // See also: {@link module:for-fabric~FabricClientAdapter} and {@link module:for-fabric~FabricClientDispatch}
 */

export * from "./collections";
export * from "./erc20";
export * from "./ids";
export * from "./indexes";
export * from "./services";
export * from "./constants";
export * from "./crypto";
export * from "./services";
export * from "./FabricClientDispatch";
export * from "./FabricClientContext";
export * from "./fabric-fs";
export * from "./FabricClientAdapter";
export * from "./FabricClientRepository";
export * from "../shared/types";
export * from "./utils";
