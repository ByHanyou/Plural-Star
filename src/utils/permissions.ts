import {Platform, PermissionsAndroid, AppState, type Permission} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {log} from './log';
import notifee from 'react-native-notify-kit';
import i18n from '../i18n/i18n';
import {useAppStore} from '../store/appStore';

const NOTIF_ASKED_KEY = 'ps.notifAsked';

const askAndroid = async (permission: Permission, titleKey: string, messageKey: string, label: string): Promise<void> => {
  try {
    const result = await PermissionsAndroid.request(permission, {
      title: i18n.t(titleKey),
      message: i18n.t(messageKey),
      buttonPositive: i18n.t('notification.allow'),
      buttonNegative: i18n.t('notification.notNow'),
    });
    if (result !== PermissionsAndroid.RESULTS.GRANTED) log.warn('permissions', `${label} denied:`, result);
  } catch (e) { log.error('permissions', `${label} request error:`, e); }
};

export const requestGPSPermission = async () => {
  if (Platform.OS !== 'android') return;
  await askAndroid(PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION, 'notification.locationPermTitle', 'notification.locationPermMsg', 'GPS permission');
};

export const requestFilesPermission = async () => {
  if (Platform.OS !== 'android' || Platform.Version >= 33) return;
  await askAndroid(PermissionsAndroid.PERMISSIONS.READ_EXTERNAL_STORAGE, 'notification.filePermTitle', 'notification.filePermMsg', 'File permission');
};

let pendingRequests = 0;
const idleWaiters: (() => void)[] = [];

const askAll = async (): Promise<void> => {
  try {
    if (!(await AsyncStorage.getItem(NOTIF_ASKED_KEY))) {
      await notifee.requestPermission();
      await AsyncStorage.setItem(NOTIF_ASKED_KEY, '1');
    }
  } catch (e) { log.error('permissions', 'notification permission error:', e); }
  if (Platform.OS !== 'android' || AppState.currentState !== 'active') return;
  if (useAppStore.getState().appSettings.gpsEnabled) await requestGPSPermission();
};

export const requestPermissions = async (): Promise<void> => {
  pendingRequests++;
  try {
    await askAll();
  } finally {
    pendingRequests--;
    if (!pendingRequests) idleWaiters.splice(0).forEach(resolve => resolve());
  }
};

export const permissionsIdle = (): Promise<void> => (pendingRequests ? new Promise(resolve => { idleWaiters.push(resolve); }) : Promise.resolve());
