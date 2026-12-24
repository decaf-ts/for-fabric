import type { ModelArg } from "@decaf-ts/decorator-validation";
import { Model, model } from "@decaf-ts/decorator-validation";
import { column, pk, table } from "@decaf-ts/core";
import { FabricFlavour } from "../../shared/constants";
import { uses } from "@decaf-ts/decoration";

/**
 * @description Fabric user model
 * @summary Minimal identified user record with a generated numeric primary key and name. Exported from the contract models folder so it is included in index and collection extraction.
 * @class User
 * @extends {Model}
 */
@uses(FabricFlavour)
@table()
@model()
export class User extends Model {
  @pk({ type: Number, generated: true })
  id!: number;

  @column()
  name!: string;

  constructor(args?: ModelArg<User>) {
    super(args);
  }
}
