import {
  LoggerFactory,
  Logging,
  Logger,
  LogLevel,
  LogMeta,
  LogRecord,
  MiniLogger,
  NumericLogLevels,
  StringLike,
} from "@decaf-ts/logging";
import { LoggingConfig } from "@decaf-ts/logging";
import { InternalError } from "@decaf-ts/db-decorators";

/**
 * @description Logger implementation tailored for Hyperledger Fabric clients.
 * @summary Adapts the decaf-ts MiniLogger to route messages through a per-context Fabric logger, honoring configured log levels and formatting. Severity entries are rendered once and dispatched to the matching inner-logger method, while action entries are always forwarded through the inner logger's action channel regardless of level.
 * @param {string} context - The logging context name used to scope the logger instance.
 * @param {Partial<LoggingConfig> | undefined} conf - Optional logging configuration to override defaults for this context.
 * @class FabricLogger
 * @example
 * ```typescript
 * // In a Fabric client/service
 * const logger = new FabricLogger('MyFabricService', { level: 'info' });
 * logger.info('Processing transaction');
 * logger.debug('Transaction details', { txId: '123' });
 * logger.error('Something went wrong');
 * ```
 * @mermaid
 * sequenceDiagram
 *   autonumber
 *   participant C as Caller
 *   participant FL as FabricLogger
 *   participant ML as MiniLogger (delegate)
 *   C->>FL: log(level, msg, stack?, meta?)
 *   FL->>FL: buildRecord(level, msg, stack, meta)
 *   FL->>FL: emit(record)
 *   alt record is an action
 *     FL->>ML: action(action, actionCode?, meta)
 *   else severity record
 *     FL->>FL: renderRecord(record)
 *     FL->>ML: matching severity method(formatted)
 *   end
 */
export class FabricLogger extends MiniLogger {
  /**
   * @description The underlying Fabric logger instance
   */
  protected logger: Logger;

  constructor(context: string, conf: Partial<LoggingConfig> | undefined) {
    super(context, conf);
    this.logger = new MiniLogger(context, conf);
  }

  /**
   * @description Logs a message at the specified level.
   * @summary Overrides the base MiniLogger.log to enforce the configured threshold, then normalizes the call into a {@link LogRecord} and delegates to {@link FabricLogger.emit}. The optional `meta` is forwarded into `buildRecord`, so structured metadata reaches the inner Fabric logger with the entry.
   * @param {LogLevel} level - The log level to use for this message.
   * @param {StringLike | Error} msg - The message or error to log.
   * @param {Error} [stack] - Optional error whose stack trace should be included.
   * @param {LogMeta} [meta] - Optional structured metadata forwarded to `buildRecord`.
   * @return {void}
   * @mermaid
   * sequenceDiagram
   *   autonumber
   *   participant C as Caller
   *   participant FL as FabricLogger
   *   C->>FL: log(level, msg, stack?, meta?)
   *   FL->>FL: check configured level
   *   alt below threshold
   *     FL-->>C: return
   *   else above threshold
   *     FL->>FL: buildRecord(level, msg, stack, meta)
   *     FL->>FL: emit(record)
   *   end
   */
  protected override log(
    level: LogLevel,
    msg: StringLike | Error,
    stack?: Error,
    meta?: LogMeta
  ) {
    if (
      NumericLogLevels[this.config("level") as LogLevel] <
      NumericLogLevels[level]
    )
      return;

    this.emit(this.buildRecord(level, msg, stack, meta));
  }

  /**
   * @description Emits a normalized {@link LogRecord} to the underlying Fabric logger.
   * @summary The single extension point for output in this adapter. Action records (those carrying an `action`) are forwarded through the inner logger's `action()` channel regardless of level, preserving the action name, optional code and meta. Severity records are rendered once with `renderRecord` and then dispatched to the matching inner-logger severity method, so formatting is not duplicated.
   * @param {LogRecord} record - The normalized record to emit.
   * @return {void}
   * @throws {InternalError} When a severity record carries a level that is not recognized.
   * @mermaid
   * sequenceDiagram
   *   autonumber
   *   participant FL as FabricLogger
   *   participant ML as MiniLogger (delegate)
   *   FL->>FL: emit(record)
   *   alt record.action is defined
   *     FL->>ML: action(action, actionCode?, meta)
   *   else severity record
   *     FL->>FL: renderRecord(record)
   *     FL->>ML: severity method(formatted)
   *     ML-->>FL: void
   *   end
   */
  protected override emit(record: LogRecord): void {
    if (record.action !== undefined) {
      if (record.actionCode !== undefined) {
        this.logger.action(record.action, record.actionCode, record.meta);
      } else {
        this.logger.action(record.action, record.meta);
      }
      return;
    }

    const formatted = this.renderRecord(record);
    let method: (msg: string) => void;
    switch (record.level) {
      case LogLevel.benchmark:
        method = this.logger.benchmark;
        break;
      case LogLevel.fatal:
        method = this.logger.fatal;
        break;
      case LogLevel.critical:
        method = this.logger.critical;
        break;
      case LogLevel.error:
        method = this.logger.error;
        break;
      case LogLevel.warn:
        method = this.logger.warn;
        break;
      case LogLevel.info:
        method = this.logger.info;
        break;
      case LogLevel.verbose:
        method = this.logger.verbose;
        break;
      case LogLevel.debug:
        method = this.logger.debug;
        break;
      case LogLevel.trace:
        method = this.logger.trace;
        break;
      case LogLevel.silly:
        method = this.logger.silly;
        break;
      default:
        throw new InternalError("Invalid log level");
    }
    method.call(this.logger, formatted);
  }
}

/**
 * @description Factory function for creating FabricLogger instances.
 * @summary Produces a new FabricLogger bound to the provided context name and configuration.
 * @param {string} object - The logging context name.
 * @param {Partial<LoggingConfig> | undefined} config - Optional logging configuration.
 * @return {FabricLogger} A new FabricLogger instance.
 * @function factory
 * @memberOf module:for-fabric.client
 */
const factory: LoggerFactory = (
  object?: string,
  config?: Partial<LoggingConfig> | undefined
) => {
  return new FabricLogger(object || "MISSING", config || {});
};

// Set the factory as the default logger factory
Logging.setFactory(factory);
