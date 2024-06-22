import { readFileSync } from 'node:fs';
import path from 'node:path';
import { HistoricalBar } from './engine.js';

export const loadHistoricalData = (filePath: string): HistoricalBar[] => {
  if (!filePath) {
    throw new Error('Historical data file path is required');
  }
  const resolved = path.resolve(filePath);
  const raw = readFileSync(resolved, 'utf-8');
  return JSON.parse(raw) as HistoricalBar[];
};
