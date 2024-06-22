import { Strategy } from './baseStrategy.js';
import { createDefaultMomentumStrategy, SimpleMomentumStrategy } from './templates/simpleMomentum.js';

export type StrategyFactory = () => Strategy;

const registry = new Map<string, StrategyFactory>();

registry.set('simple-momentum', () => createDefaultMomentumStrategy());

export const listStrategies = (): Strategy[] => Array.from(registry.values()).map((factory) => factory());

export const buildStrategy = (name: string): Strategy => {
  const factory = registry.get(name);
  if (!factory) {
    throw new Error(`Strategy ${name} is not registered`);
  }
  return factory();
};

export const registerCustomStrategy = (strategy: Strategy): void => {
  registry.set(strategy.id, () => strategy);
};

export type StrategyTemplateMetadata = {
  id: string;
  description: string;
  supportsLiveTrading: boolean;
};

export const listStrategyTemplates = (): StrategyTemplateMetadata[] =>
  listStrategies().map((strategy) => ({
    id: strategy.id,
    description: strategy.description,
    supportsLiveTrading: strategy.supportsLiveTrading
  }));

export const isStrategyLiveSafe = (strategy: Strategy): boolean => strategy.supportsLiveTrading;

export const createStrategyFromConfig = (config: {
  id: string;
  type: 'simple-momentum';
  params: ConstructorParameters<typeof SimpleMomentumStrategy>[0];
}): Strategy => {
  if (config.type === 'simple-momentum') {
    return new SimpleMomentumStrategy(config.params);
  }
  throw new Error(`Unsupported strategy type ${config.type}`);
};
