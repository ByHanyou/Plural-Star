import type {TextScale} from './model/types';

export const TEXT_SCALE_OPTIONS: {labelKey: string; value: TextScale}[] = [
  {labelKey: 'modal.textScaleNormal', value: 1.0},
  {labelKey: 'modal.textScaleLarge', value: 1.25},
  {labelKey: 'modal.textScaleExtraLarge', value: 1.5},
];

export const CREDITS: {name: string; roleKey: string; url: string}[] = [
  {name: 'sparklecatdev', roleKey: 'hub.creditIos', url: 'https://github.com/sparklecatdev'},
];

export const DISCORD_URL = 'https://discord.gg/ayEVpKEXCr';
export const SUPPORT_URL = 'https://www.buymeacoffee.com/PluralStar';

export const SUPPORT_LINKS: {labelKey: string; url: string}[] = [
  {labelKey: 'hub.supportOriginalDev', url: SUPPORT_URL},
  {labelKey: 'hub.supportNewDev', url: 'https://donate.sparklecat.dev'},
];
