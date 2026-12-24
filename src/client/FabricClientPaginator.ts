import {
  MaybeContextualArg,
  Paginator,
  PagingError,
  PreparedStatement,
  SerializedPage,
  UnsupportedError,
} from "@decaf-ts/core";
import { Model } from "@decaf-ts/decorator-validation";
import { Constructor } from "@decaf-ts/decoration";
import { FabricClientAdapter } from "./FabricClientAdapter";
import { MangoQuery } from "@decaf-ts/for-couchdb";

/**
 * @description Paginator for Fabric client queries
 * @summary Wraps prepared Fabric queries with cursor-based pagination, caching Fabric bookmarks per page so forward paging, serialization replay and `previous()` navigation can reuse them.
 * @template M - The model type being paginated
 * @param {FabricClientAdapter} adapter - The Fabric client adapter executing queries
 * @param {MangoQuery | PreparedStatement<any>} query - The Mango query or prepared statement to paginate
 * @param {number} size - The page size
 * @param {Constructor<M>} clazz - The model constructor
 * @class FabricClientPaginator
 * @extends {Paginator<M, M[], MangoQuery>}
 * @example
 * ```typescript
 * const paginator = new FabricClientPaginator(adapter, statement, 25, User);
 * const first = await paginator.page(1);
 * const second = await paginator.page(2);
 * const back = await paginator.previous();
 * ```
 */
export class FabricClientPaginator<M extends Model> extends Paginator<
  M,
  M[],
  MangoQuery
> {
  /**
   * @description The most recent Fabric bookmark returned by the adapter
   */
  bookmark?: string;

  private readonly pageBookmarks: Map<number, string> = new Map();

  /**
   * @description Creates a new FabricClientPaginator instance
   * @param {FabricClientAdapter} adapter - The Fabric client adapter executing queries
   * @param {MangoQuery | PreparedStatement<any>} query - The Mango query or prepared statement to paginate
   * @param {number} size - The page size
   * @param {Constructor<M>} clazz - The model constructor
   */
  constructor(
    adapter: FabricClientAdapter,
    query: MangoQuery | PreparedStatement<any>,
    size: number,
    clazz: Constructor<M>
  ) {
    super(adapter, query, size, clazz);
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  protected prepare(rawStatement: MangoQuery): MangoQuery {
    throw new UnsupportedError(
      `Raw query access must be implemented by a subclass. only prepared statements are natively available`
    );
  }

  /**
   * @description Retrieves a page of results
   * @summary Delegates to the base paginator; only prepared statements are natively supported.
   * @param {number} [page=1] - The 1-based page number to retrieve
   * @param {...MaybeContextualArg<any>} args - Additional contextual arguments
   * @return {Promise<M[]>} The models on the requested page
   */
  override page(
    page: number = 1,
    ...args: MaybeContextualArg<any>
  ): Promise<M[]> {
    return super.page(page, ...args); // this will fail for non-prepared statements
  }

  /**
   * @description Applies a serialized page state
   * @summary Deserializes the provided page (or accepts an already deserialized page), caches its bookmark for the following page so serialized pagination can continue, then delegates to the base `apply`.
   * @param {string | SerializedPage<M>} serialization - Serialized page state or deserialized page object
   * @return {M[]} The models contained in the applied page
   */
  override apply(serialization: string | SerializedPage<M>): M[] {
    const serialized =
      typeof serialization === "string"
        ? Paginator.deserialize<M>(serialization)
        : serialization;
    if (
      serialized &&
      typeof serialized.current === "number" &&
      typeof serialized.bookmark === "string" &&
      serialized.bookmark.length > 0
    ) {
      this.pageBookmarks.set(serialized.current + 1, serialized.bookmark);
    }
    return super.apply(serialized);
  }

  /**
   * @description Moves to the previous page
   * @summary Returns to page 1 (clearing the bookmark) when there is no earlier page; otherwise pages with the bookmark cached for that target page.
   * @param {...MaybeContextualArg<any>} args - Additional contextual arguments
   * @return {Promise<M[]>} The models on the previous page
   * @throws {PagingError} When the target page's Fabric bookmark has not been cached (random page access requires paging forward from page 1)
   */
  override async previous(...args: MaybeContextualArg<any>): Promise<M[]> {
    const target = this.current - 1;
    if (target <= 1) {
      this._bookmark = undefined;
      return this.page(target, ...args);
    }
    const bookmark = this.pageBookmarks.get(target);
    if (!bookmark) {
      throw new PagingError(
        "Random page access requires a cached Fabric bookmark. Start at page 1 and page forward."
      );
    }
    return this.page(target, bookmark, ...args);
  }

  static override isSerializedPage(obj: SerializedPage<any> | any) {
    return obj && typeof obj === "object" && Array.isArray(obj.data);
  }
}
