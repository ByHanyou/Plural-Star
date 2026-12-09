export const MAX_MOD_BYTES = 1048576;
export const MAX_MODS = 20;

export type ModErrorCode = 'tooBig' | 'notSparkle' | 'metadata' | 'syntax' | 'tooMany' | 'storage' | 'read';

export class ModError extends Error {
  readonly code: ModErrorCode;
  readonly detail: string;
  constructor(code: ModErrorCode, detail = '') {
    super(detail || code);
    this.code = code;
    this.detail = detail;
  }
}

export type SparkleMeta = {name: string; version: string; description: string};

const HEADER = '// sparkle ';
const VERSION = /^\d+\.\d+\.\d+$/;

export const readSparkleMeta = (source: string): SparkleMeta => {
  if (source.length > MAX_MOD_BYTES) throw new ModError('tooBig');
  if (!source.startsWith(HEADER)) throw new ModError('notSparkle');
  const end = source.indexOf('\n');
  if (end < 0) throw new ModError('metadata');
  let parsed: unknown;
  try {
    parsed = JSON.parse(source.slice(HEADER.length, end));
  } catch {
    throw new ModError('metadata');
  }
  const meta = parsed as {name?: unknown; version?: unknown; description?: unknown} | null;
  if (!meta || typeof meta !== 'object') throw new ModError('metadata');
  const {name, version, description} = meta;
  if (typeof name !== 'string' || !name.trim() || name.length > 80) throw new ModError('metadata');
  if (typeof version !== 'string' || !VERSION.test(version)) throw new ModError('metadata');
  if (description !== undefined && (typeof description !== 'string' || description.length > 500)) throw new ModError('metadata');
  return {name, version, description: typeof description === 'string' ? description : ''};
};

export const parseSparkle = (source: string): SparkleMeta => {
  const meta = readSparkleMeta(source);
  try {
    new Function('api', source);
  } catch (e) {
    throw new ModError('syntax', e instanceof Error ? e.message : String(e));
  }
  return meta;
};

const NUMBER_PROPS = new Set('width height minWidth minHeight maxWidth maxHeight top right bottom left margin marginTop marginRight marginBottom marginLeft padding paddingTop paddingRight paddingBottom paddingLeft gap rowGap columnGap borderWidth borderTopWidth borderRightWidth borderBottomWidth borderLeftWidth borderRadius borderTopLeftRadius borderTopRightRadius borderBottomLeftRadius borderBottomRightRadius fontSize lineHeight letterSpacing opacity flex flexGrow flexShrink flexBasis zIndex elevation'.split(' '));
const STRING_PROPS = new Set('color backgroundColor borderColor borderTopColor borderRightColor borderBottomColor borderLeftColor display position overflow alignItems alignSelf alignContent justifyContent flexDirection flexWrap textAlign textTransform textDecorationLine fontFamily fontStyle fontWeight resizeMode'.split(' '));
const PERCENT_PROPS = new Set('width height minWidth minHeight maxWidth maxHeight top right bottom left margin marginTop marginRight marginBottom marginLeft padding paddingTop paddingRight paddingBottom paddingLeft flexBasis'.split(' '));
const AUTO_PROPS = new Set('width height top right bottom left margin marginTop marginRight marginBottom marginLeft flexBasis'.split(' '));
const DECLARATION = /^\s*([a-z][a-z-]*)\s*:\s*([^:;]+?)\s*$/i;
const NUMBER_VALUE = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:px)?$/i;
const PERCENT_VALUE = /^-?(?:\d+(?:\.\d+)?|\.\d+)%$/;

export const sparkleCss = (input: string | TemplateStringsArray, ...values: unknown[]): Record<string, string | number> => {
  const source = typeof input === 'string'
    ? input
    : input.reduce((text: string, part: string, i: number) => text + part + (i < values.length ? String(values[i]) : ''), '');
  if (source.length > 65536 || /[{}]/.test(source)) throw new Error('CSS must contain declarations only.');
  const style: Record<string, string | number> = {};
  for (const declaration of source.replace(/\/\*[\s\S]*?\*\//g, '').split(';')) {
    if (!declaration.trim()) continue;
    const match = DECLARATION.exec(declaration);
    if (!match) throw new Error('Invalid CSS declaration.');
    const property = match[1].replace(/-([a-z])/g, (_: string, letter: string) => letter.toUpperCase());
    const value = match[2].trim();
    if (NUMBER_PROPS.has(property)) {
      if (NUMBER_VALUE.test(value)) style[property] = Number(value.replace(/px$/i, ''));
      else if (PERCENT_VALUE.test(value) && PERCENT_PROPS.has(property)) style[property] = value;
      else if (value === 'auto' && AUTO_PROPS.has(property)) style[property] = value;
      else throw new Error(`Unsupported CSS value for ${match[1]}: ${value}`);
    } else if (STRING_PROPS.has(property)) {
      style[property] = value;
    } else {
      throw new Error(`Unsupported CSS property: ${match[1]}`);
    }
  }
  return style;
};
