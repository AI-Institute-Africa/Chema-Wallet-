// OpsService: the admin portal's one entry point for P09. Like the other
// services it only sequences bus commands; nothing here bypasses the bus.
import { decideApproval, requestFlagChange, type Actor, type Command, type CoreServices } from '@chema/core';
import { amlDecide, amlQueue, amlSweep, UnconfiguredScreener, type AmlSweepResult, type SanctionsScreener } from './aml';
import { walletTimeline, verifyAuditChain } from './audit-explorer';
import {
  accessReviewSignoff,
  flagApply,
  ledgerAdjust,
  reconAssign,
  reconResolve,
  staffAssign,
  staffEnroll,
  staffSetDisabled,
  staffUnassign,
  supportClose,
  type OpsDeps,
} from './commands';
import {
  accessReview,
  adjustmentAccounts,
  approvalQueue,
  claimQueue,
  configView,
  failures,
  fraudQueue,
  holdRegister,
  mandateQueue,
  supportQueue,
} from './queues';
import { agentReport, familyReport, financeReport, managementReport, regulatorExport } from './reports';

export type OpsCore = Pick<CoreServices, 'bus' | 'flags' | 'staffAuth' | 'authorizer' | 'sessions' | 'db'>;

export interface OpsOptions {
  /** Sanctions/PEP screening provider (D01); default: none configured. */
  screener?: SanctionsScreener;
  /** Opens a contribution's sealed payer name for screening (ContributionService.payerName). */
  payerName?: (contributionId: string) => Promise<string | null>;
}

export class OpsService {
  readonly commands;
  readonly queues;
  readonly reports;
  readonly audit = { walletTimeline, verifyChain: verifyAuditChain };

  private readonly clock: () => Date;

  constructor(
    private readonly core: OpsCore,
    clock: () => Date = () => new Date(),
    private readonly options: OpsOptions = {},
  ) {
    this.clock = clock;
    const deps: OpsDeps = { flags: core.flags, staffAuth: core.staffAuth, clock };
    this.commands = {
      ledgerAdjust: ledgerAdjust(),
      reconAssign,
      reconResolve: reconResolve(deps),
      staffEnroll: staffEnroll(deps),
      staffSetDisabled: staffSetDisabled(deps),
      staffAssign,
      staffUnassign,
      flagRequest: requestFlagChange(core.flags),
      flagApply: flagApply(deps),
      supportClose: supportClose(deps),
      decide: decideApproval,
      accessReviewSignoff: accessReviewSignoff(deps),
      revokePersonSessions: core.sessions.revokePersonSessions,
      amlDecide: amlDecide(deps),
    };
    const qd = { flags: core.flags, authorizer: core.authorizer, clock };
    this.queues = {
      approvals: approvalQueue(qd),
      claims: claimQueue,
      fraud: fraudQueue,
      holds: holdRegister(qd),
      config: configView(qd),
      accessReview,
      failures,
      support: supportQueue,
      adjustmentAccounts,
      mandateChanges: mandateQueue,
      aml: amlQueue,
    };
    this.reports = {
      management: managementReport(clock),
      finance: financeReport(clock),
      agent: agentReport,
      family: familyReport,
      regulator: regulatorExport(clock),
    };
  }

  /** Worker: AML rules + (when on and configured) name screening. */
  amlSweep(): Promise<AmlSweepResult> {
    return amlSweep({
      db: this.core.db,
      bus: this.core.bus,
      flags: this.core.flags,
      clock: this.clock,
      screener: this.options.screener ?? new UnconfiguredScreener(),
      ...(this.options.payerName ? { payerName: this.options.payerName } : {}),
    });
  }

  run<I, O>(actor: Actor, cmd: Command<I, O>, input: I): Promise<O> {
    return this.core.bus.execute(cmd, input, { actor });
  }
}
