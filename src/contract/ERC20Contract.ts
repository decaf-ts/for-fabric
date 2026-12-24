import { Info } from "fabric-contract-api";
import { FabricERC20Contract } from "../contracts/erc20/erc20contract";

/**
 * @description Deployable ERC20 token contract
 * @summary Concrete Fabric chaincode contract that extends {@link FabricERC20Contract} with a fixed contract name and metadata so it can be bundled and deployed by the Fabric chaincode.
 * @class ERC20Contract
 * @extends {FabricERC20Contract}
 */
@Info({
  title: "ERC20Contract",
  description: "Contract managing an ERC20 token",
})
export class ERC20Contract extends FabricERC20Contract {
  constructor() {
    super(ERC20Contract.name);
  }
}
