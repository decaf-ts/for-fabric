import {
  LoggerFactory,
  Logging,
  LogLevel,
  LogMeta,
  LogRecord,
  MiniLogger,
  NumericLogLevels,
  StringLike,
  compileLogPattern,
} from "@decaf-ts/logging";
import { LoggingConfig } from "@decaf-ts/logging";
import { Context as Ctx } from "fabric-contract-api";
import { InternalError } from "@decaf-ts/db-decorators";
import {
  enrichContractLoggingConfig,
  ensureContractLogFieldRegistration,
} from "../contract/logging-context";

ensureContractLogFieldRegistration();

/**
 * @description Logger implementation for Fabric chaincode contracts
 * @summary Adapts the standard logging interface to work with Fabric's chaincode context. Severity entries route to the matching chaincode-context sink method, while action entries are always written through `sink.info` so the action identifier survives the default message-only pattern.
 *
 * @param {string} context - The logging context name
 * @param {Partial<LoggingConfig> | undefined} conf - Optional logging configuration
 * @param {Ctx} ctx - The Fabric chaincode context
 *
 * @class ContractLogger
 * @extends {MiniLogger}
 * @example
 * ```typescript
 * // In a Fabric chaincode contract
 * import { ContractLogger } from '@decaf-ts/for-fabric';
 *
 * export class MyContract extends Contract {
 *   @Transaction()
 *   async myFunction(ctx: Context): Promise<void> {
 *     const logger = new ContractLogger('MyContract', { level: 'info' }, ctx);
 *
 *     logger.info('Processing transaction');
 *     logger.debug('Transaction details:', { ... });
 *
 *     // Do something
 *
 *     logger.info('Transaction complete');
 *   }
 * }
 * ```
 */
export class ContractLogger extends MiniLogger {
  protected sink!: {
    verbose: (msg: string) => void;
    info: (msg: string) => void;
    debug: (msg: string) => void;
    error: (msg: string) => void;
    trace: (msg: string) => void;
    warn: (msg: string) => void;
    silly: (msg: string) => void;
  };

  constructor(
    context: string,
    conf: Partial<LoggingConfig> | undefined,
    ctx?: Ctx
  ) {
    const normalizedConfig = enrichContractLoggingConfig(conf, ctx);
    super(context, normalizedConfig);

    if (!ctx) {
      this.sink = {
        info: (msg: string) => console.log(msg),
        verbose: (msg: string) => console.log(msg),
        debug: (msg: string) => console.debug(msg),
        error: (msg: string) => console.error(msg),
        trace: (msg: string) => console.trace(msg),
        warn: (msg: string) => console.warn(msg),
        silly: (msg: string) => console.debug(msg),
      };
    } else {
      this.sink = ctx.logging.getLogger(context) as unknown as typeof this.sink;
      ctx.logging.setLevel(
        normalizedConfig?.level || Logging.getConfig().level
      );
    }
  }

  /**
   * @description Logs a message at the specified level
   * @summary Overrides the base log method to enforce the configured threshold, normalize the call into a {@link LogRecord} and delegate to {@link ContractLogger.emit}. The optional `meta` is forwarded into `buildRecord` so structured metadata reaches the chaincode-context sink.
   * @param {LogLevel} level - The log level
   * @param {StringLike | Error} msg - The message to log
   * @param {Error} [error] - Optional error whose stack trace should be included
   * @param {LogMeta} [meta] - Optional structured metadata forwarded to `buildRecord`
   * @return {void}
   */
  protected override log(
    level: LogLevel,
    msg: StringLike | Error,
    error?: Error,
    meta?: LogMeta
  ) {
    if (
      NumericLogLevels[this.config("level") as LogLevel] <
      NumericLogLevels[level]
    )
      return;

    this.emit(this.buildRecord(level, msg, error, meta));
  }

  /**
   * @description Emits a normalized {@link LogRecord} to the chaincode-context sink.
   * @summary The single extension point for output in this adapter. Action records are rendered through {@link ContractLogger.renderActionRecord} and written to `sink.info`, preserving the action identifier even under a message-only pattern. Severity records are rendered once with `renderRecord` and dispatched to the matching sink method (`benchmark`/`verbose`, `fatal`/`critical`/`error`, `warn`, `info`, `debug`, `trace`, `silly`).
   * @param {LogRecord} record - The normalized record to emit.
   * @return {void}
   * @throws {InternalError} When a severity record carries a level that is not recognized.
   * @mermaid
   * sequenceDiagram
   *   autonumber
   *   participant CL as ContractLogger
   *   participant SK as chaincode sink
   *   CL->>CL: emit(record)
   *   alt record.action is defined
   *     CL->>CL: renderActionRecord(record)
   *     CL->>SK: info(rendered)
   *   else severity record
   *     CL->>CL: renderRecord(record)
   *     CL->>SK: matching severity method(formatted)
   *     SK-->>CL: void
   *   end
   */
  protected override emit(record: LogRecord): void {
    if (record.action !== undefined) {
      this.sink.info(this.renderActionRecord(record));
      return;
    }

    const formatted = this.renderRecord(record);
    let method: (msg: string) => void;
    switch (record.level) {
      case LogLevel.benchmark:
      case LogLevel.verbose:
        method = this.sink.verbose;
        break;
      case LogLevel.fatal:
      case LogLevel.critical:
      case LogLevel.error:
        method = this.sink.error;
        break;
      case LogLevel.warn:
        method = this.sink.warn;
        break;
      case LogLevel.info:
        method = this.sink.info;
        break;
      case LogLevel.debug:
        method = this.sink.debug;
        break;
      case LogLevel.trace:
        method = this.sink.trace;
        break;
      case LogLevel.silly:
        method = this.sink.silly;
        break;
      default:
        throw new InternalError("Invalid log level");
    }
    method.call(this.sink, formatted);
  }

  /**
   * @description Renders an action record while guaranteeing its action identifier is visible.
   * @summary Renders the record with `renderRecord`, then checks the active pattern's tokens via `compileLogPattern(...).keys`. When the pattern already includes a `{level}` or `{action}` token, the rendered line is returned unchanged because the action label is already present. Otherwise, under a message-only pattern, the label (`action`, or `action - code` when an `actionCode` is set) is prefixed so the action name survives rendering.
   * @param {LogRecord} record - The action record to render.
   * @return {string} The rendered action line, with the action label prefixed when the pattern lacks a level/action token.
   */
  private renderActionRecord(record: LogRecord): string {
    const formatted = this.renderRecord(record);
    const configuredPattern = this.config("pattern");
    const pattern = configuredPattern.length
      ? configuredPattern
      : record.config.pattern || "";
    const keys = compileLogPattern(pattern).keys;
    if (keys.includes("level") || keys.includes("action")) return formatted;

    const label =
      record.actionCode !== undefined
        ? `${record.action} - ${record.actionCode}`
        : record.action;
    return formatted ? `${label} ${formatted}` : (label as string);
  }
}

/**
 * @description Factory function for creating ContractLogger instances
 * @summary Creates a new ContractLogger with the given context, config, and Fabric context
 * @param {string} object - The logging context name
 * @param {Partial<LoggingConfig> | undefined} config - Optional logging configuration
 * @param {Ctx} ctx - The Fabric chaincode context
 * @return {ContractLogger} A new ContractLogger instance
 * @function factory
 * @memberOf module:for-fabric.contracts
 */
const factory: LoggerFactory = (
  object?: string,
  config?: Partial<LoggingConfig>,
  ctx?: Ctx
) => {
  return new ContractLogger(
    object || ContractLogger.name,
    config || {},
    ctx as Ctx
  );
};

// Set the factory as the default logger factory
Logging.setFactory(factory);
