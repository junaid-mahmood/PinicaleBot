import inquirer from 'inquirer';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { writeAuditLog } from '../logger/index.js';

export type DueDiligenceResult = {
  pass: boolean;
  timestamp: string;
  operator: string;
  answers: Record<string, string>;
};

const DD_PATH = path.resolve('data/dd-status.json');

export const getLastDueDiligence = (): DueDiligenceResult | undefined => {
  if (!existsSync(DD_PATH)) return undefined;
  return JSON.parse(readFileSync(DD_PATH, 'utf-8')) as DueDiligenceResult;
};

export const runDueDiligenceChecklist = async (): Promise<DueDiligenceResult> => {
  const answers = await inquirer.prompt([
    {
      type: 'input',
      name: 'operator',
      message: '[?] Operator name (for audit log):',
      default: 'operator'
    },
    {
      type: 'confirm',
      name: 'consent',
      message: '[!] Acknowledge: You understand you are trading with REAL FUNDS at your own risk?',
      default: false
    }
  ]);

  const pass = answers.consent === true;

  const result: DueDiligenceResult = {
    pass,
    timestamp: new Date().toISOString(),
    operator: answers.operator,
    answers: { consent: answers.consent ? 'true' : 'false' }
  };

  writeFileSync(DD_PATH, JSON.stringify(result, null, 2));
  writeAuditLog({ type: 'dd-check', actor: answers.operator ?? 'unknown', detail: result });
  return result;
};
