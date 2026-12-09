import i18n from '../i18n/i18n';
import {ExportPayload, Member, asRecord} from '../utils';
import {ImportUserError} from './importError';
import {openZipFile, zipText} from './zipReader';
import type {ZipReader} from './zipReader';
import type {ZipManifest} from './formats';

interface BundleMemberMedia {
  avatar_media_path?: string;
  banner_media_path?: string;
}

export type BundleMember = Omit<Member, 'avatar' | 'banner'> & BundleMemberMedia;

export interface OpenedZipBundle {
  zip: ZipReader;
  data: ExportPayload;
  avatarEntries: Map<string, string>;
  bannerEntries: Map<string, string>;
}

const normalizeZipEntryPath = (value: string): string => value.replace(/\\/g, '/').replace(/^\.?\//, '');

export const findZipEntryName = (names: readonly string[], targetPath: string): string | undefined => {
  const target = normalizeZipEntryPath(targetPath);
  if (!target) return undefined;
  return names.find(name => normalizeZipEntryPath(name) === target)
    || names.find(name => normalizeZipEntryPath(name).endsWith(`/${target}`));
};

const parseZipJson = async (zip: ZipReader, targetPath: string): Promise<unknown> => {
  const name = findZipEntryName(zip.names, targetPath);
  if (!name) return null;
  return JSON.parse((await zipText(zip, name)) || 'null');
};

export const isPluralStarBundleData = (data: unknown, manifest?: ZipManifest | null): data is ExportPayload => {
  const rec = asRecord(data);
  if (!rec) return false;
  const metaApp = asRecord(rec._meta)?.app;
  const manifestApp = manifest?.app;
  return metaApp === 'Plural Star'
    || metaApp === 'Plural Space'
    || manifestApp === 'Plural Star'
    || manifestApp === 'Plural Space';
};

const parseZipManifest = async (zip: ZipReader): Promise<ZipManifest | null> => {
  const raw = asRecord(await parseZipJson(zip, 'manifest.json'));
  if (!raw) return null;
  const manifest: ZipManifest = {};
  if (typeof raw.app === 'string') manifest.app = raw.app;
  if (typeof raw.format_version === 'string') manifest.format_version = raw.format_version;
  if (typeof raw.system_name === 'string') manifest.system_name = raw.system_name;
  if (typeof raw.export_date === 'string') manifest.export_date = raw.export_date;
  if (typeof raw.exportJson === 'string') manifest.exportJson = raw.exportJson;
  return manifest;
};

export const readZipBundle = async (
  ...zipPaths: (string | undefined)[]
): Promise<{zip: ZipReader; data: unknown; manifest: ZipManifest | null}> => {
  const zip = await openZipFile(...zipPaths);
  const manifest = await parseZipManifest(zip);
  const data = await parseZipJson(zip, 'data.json');
  return {zip, data, manifest};
};

const bundledMediaEntries = (
  zip: ZipReader,
  members: BundleMember[],
  field: 'avatar_media_path' | 'banner_media_path',
): Map<string, string> => {
  const out = new Map<string, string>();
  members.forEach(member => {
    const memberId = String(member?.id || '');
    const mediaPath = String(member?.[field] || '');
    if (!memberId || !mediaPath) return;
    const name = findZipEntryName(zip.names, mediaPath);
    if (name) out.set(memberId, name);
  });
  return out;
};

export const importZipBundle = async (zipPath: string): Promise<OpenedZipBundle> => {
  const {zip, data, manifest} = await readZipBundle(zipPath);
  if (!isPluralStarBundleData(data, manifest)) {
    throw new ImportUserError(i18n.t('share.bundleNotRecognized'));
  }
  const rawMembers: BundleMember[] = Array.isArray(data.members) ? data.members : [];
  const members: Member[] = rawMembers.map(({avatar_media_path: _avatar, banner_media_path: _banner, ...rest}) => rest);
  return {
    zip,
    data: {...data, members},
    avatarEntries: bundledMediaEntries(zip, rawMembers, 'avatar_media_path'),
    bannerEntries: bundledMediaEntries(zip, rawMembers, 'banner_media_path'),
  };
};
